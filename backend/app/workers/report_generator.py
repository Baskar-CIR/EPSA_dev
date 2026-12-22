"""
Report Generator Worker - claims leased report jobs and generates them.
Run: python -m app.workers.report_generator

Redis holds the queue and the lease (report_job_lease); Postgres records the outcome
(report_job_service). A job whose worker dies is picked up again by the reaper, a cancelled job
stops at the next heartbeat, and a worker asked to shut down hands its job back to the queue.
"""

import asyncio
import json
import logging
import os
import signal
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

# Ensure Firebase is initialized before any service uses it
import app.core.auth  # noqa: F401

from app.api.v1.endpoints.full_report_data import (
    FullReportRequest,
    _load_project_context,
    generate_report_events,
    selected_backend_sections,
)
from app.core.database import SessionLocal
from app.services import report_assembly
from app.services import report_job_lease as lease
from app.services import report_job_service as jobs
from app.services import report_job_status as js
from app.services.geoserver_service import set_geoserver_user_token
from app.services.job_queue_service import get_report_job_user_token, pop_report_job_notify_fingerprint
from app.services.project_types import project_types
from app.services.screenshot_capture_service import (
    capture_screenshots_for_report_async,
    capture_screenshots_streaming_async,
)
from app.services.report_request_builder import normalize_empty_strings_to_na
from app.services.storage_service import storage_service
from app.services.push_notification_service import send_report_ready_notification

logger = logging.getLogger(__name__)

WORKER_ID = lease.new_worker_id("report")
JOB_TIMEOUT_S = int(os.getenv("REPORT_JOB_TIMEOUT_SECONDS", "2400"))
SCREENSHOT_FINALIZE_TIMEOUT_S = int(os.getenv("REPORT_SCREENSHOT_FINALIZE_TIMEOUT_SECONDS", "600"))
REAP_EVERY_S = 30
# Production only: Postgres rows that Redis has no trace of (Redis was wiped or a push was lost).
DB_SWEEP = os.getenv("REPORT_DB_SWEEP", "0").lower() in ("1", "true", "yes")
DB_SWEEP_EVERY_S = 600
STALE_ACTIVE_HOURS = float(os.getenv("REPORT_JOB_STALE_HOURS", "3"))

# Extras whose failure does not make a report incomplete (the template text / no matrix stands in).
OPTIONAL_SECTIONS = {"ai_report_insights", "feasibility_matrix"}

_shutdown = threading.Event()


class _Stop(Exception):
    """Why a running job was interrupted: "cancel", "lost" or "shutdown"."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def _parse_sse_event(line: str) -> Optional[Dict[str, Any]]:
    """Parse SSE data line to JSON. Returns None if not a data line."""
    if line.startswith("data: "):
        try:
            return json.loads(line[6:].strip())
        except json.JSONDecodeError:
            return None
    return None


def _section_label(section: str) -> str:
    return (section or "").replace("_", " ").title()


def _outcome(results: Dict[str, Any], failed: List[str]) -> tuple:
    """Terminal status and message from what was generated and what failed."""
    if failed and not results:
        return js.FAILED, "No section of this report could be generated. You were not charged."
    if failed:
        names = ", ".join(_section_label(s) for s in failed)
        sections = "1 section" if len(failed) == 1 else f"{len(failed)} sections"
        return js.COMPLETED_WITH_WARNINGS, f"{sections} could not be generated: {names}."
    return js.COMPLETED, None


async def _process_report_job(job_id: str, state: Dict[str, Any]) -> None:
    """Generate one claimed report job end to end. Raises on failure."""
    db = SessionLocal()
    screenshot_task: Optional[asyncio.Task] = None
    screenshot_done_event: Optional[asyncio.Event] = None
    try:
        job = jobs.get_report(job_id)
        if not job or job.status not in js.ACTIVE:
            logger.info("Job %s is %s; dropping it", job_id, job.status if job else "missing")
            lease.finish(lease.REPORT, job_id, WORKER_ID)
            return

        project_id = job.project_id
        selected_sections = job.selected_sections or []
        project_type = job.project_type or "solar"
        attempt = state.get("attempts") or 1
        # This task's context (and the tasks and threads it starts) calls GeoServer as the user.
        set_geoserver_user_token(get_report_job_user_token(job_id))
        lease.set_state(lease.REPORT, job_id, stage=js.STAGE_FETCHING_DATA, failed_sections=[])
        jobs.mark_report(
            job_id, status=js.PROCESSING, error_message=None, progress_completed=0,
            progress_message="Loading project context..." if attempt <= 1
            else f"Resuming after an interruption (attempt {attempt})...",
        )

        # Load project context. Prefer the job's project type (what the UI sent)
        # over Firestore, so a BESS-only section list is not dropped as solar.
        geojson, state_code, county_name, proj_type, proj_components = await _load_project_context(
            project_id, with_components=True
        )
        if job.project_type:
            proj_type = str(job.project_type).lower()
        tech_types = project_types(proj_type, proj_components)

        request = FullReportRequest(
            project_id=project_id,
            selected_sections=selected_sections if selected_sections else None,
            force_refresh=False,
            request_id=str(job_id),
            user_id=job.user_id,
            organization_id=job.organization_id,
        )
        ai_usage: Dict[str, Any] = {}
        jobs.mark_report(job_id, progress_message="Generating report sections...",
                         progress_total=len(selected_sections) if selected_sections else 1)

        results: Dict[str, Any] = {}
        failed_sections: List[str] = []
        total_tasks = 0
        screenshot_ready_queue: asyncio.Queue = asyncio.Queue()
        screenshot_done_event = asyncio.Event()
        screenshot_task = asyncio.create_task(
            capture_screenshots_streaming_async(
                geojson=geojson,
                results=results,
                ready_queue=screenshot_ready_queue,
                done_event=screenshot_done_event,
                project_id=project_id,
                job_id=str(job_id),
                with_hurricanes=not selected_sections or "hurricanes" in selected_backend_sections(selected_sections),
                project_types=tech_types,
            )
        )

        async for event_str in generate_report_events(
            request, geojson, state_code, county_name, proj_type, db, current_user=None,
            project_components=proj_components,
        ):
            evt = _parse_sse_event(event_str)
            if not evt:
                continue

            evt_type = evt.get("type")
            # A cancel accepted before the first section was done: stop now rather than at the
            # next heartbeat, so at most one more section is generated.
            if evt_type in ("section_complete", "section_error") and lease.job_state(lease.REPORT, job_id)["cancel"]:
                raise _Stop("cancel")
            if evt_type == "section_complete":
                section = evt.get("section")
                data = evt.get("data")
                timing = evt.get("timing", {})
                if section and data is not None:
                    # Match stream format: frontend expects { data, timing } per section
                    results[section] = {"data": data, "timing": timing}
                    await screenshot_ready_queue.put(section)
                completed = evt.get("completed", 0)
                total_tasks = evt.get("total", 0)
                jobs.mark_report(job_id, progress_completed=completed,
                                 progress_message=f"Completed {completed}/{total_tasks}: {_section_label(section)}")

            elif evt_type == "section_error":
                section = evt.get("section")
                if section and section not in OPTIONAL_SECTIONS and section not in failed_sections:
                    failed_sections.append(section)
                    lease.set_state(lease.REPORT, job_id, failed_sections=failed_sections)
                    logger.warning("Job %s: section %s failed: %s", job_id, section, evt.get("error"))

            elif evt_type == "status":
                total_tasks = evt.get("total", 0)
                jobs.mark_report(job_id, progress_total=total_tasks or 1)

            elif evt_type == "completion_summary":
                # Final event - we have all results; keep the AI token usage for the manifest.
                ai_usage = ((evt.get("tasks") or {}).get("ai_report_insights") or {}).get("ai_usage") or {}

            elif evt_type == "error":
                raise RuntimeError(evt.get("message", "Unknown error"))

        # Finalize streaming screenshot capture. Never wait forever: the capture task returns
        # early (no token, no Playwright) without draining the queue, so do not join() it.
        lease.set_state(lease.REPORT, job_id, stage=js.STAGE_CAPTURING_MAPS)
        jobs.mark_report(job_id, progress_message="Finalizing map screenshots...")
        try:
            screenshot_done_event.set()
            screenshots = await asyncio.wait_for(screenshot_task, SCREENSHOT_FINALIZE_TIMEOUT_S)
        except Exception as ss_err:
            logger.warning(
                f"Streaming screenshot capture failed (fallback to batch capture): {ss_err}",
                exc_info=True,
            )
            try:
                screenshots = await asyncio.wait_for(
                    capture_screenshots_for_report_async(
                        geojson, results, project_id, str(job_id), project_types=tech_types
                    ),
                    SCREENSHOT_FINALIZE_TIMEOUT_S,
                )
            except Exception as fallback_err:
                logger.warning(
                    f"Fallback screenshot capture failed (continuing without): {fallback_err}"
                )
                screenshots = {}

        lease.set_state(lease.REPORT, job_id, stage=js.STAGE_FINALIZING)
        sections_data = normalize_empty_strings_to_na(results)

        # Upload per-section chunks + manifest (no monolithic report.json)
        for sec_id, sec_value in sections_data.items():
            sec_bytes = json.dumps(sec_value, default=str).encode("utf-8")
            await asyncio.to_thread(storage_service.upload_report_section, project_id, str(job_id), sec_id, sec_bytes)

        # What the export needs besides the sections, so it never calls out: the images the PDF
        # shows and the project's name and location.
        assets = await report_assembly.freeze_assets(project_id, str(job_id), sections_data)
        project = await report_assembly.project_details(project_id, county_name, state_code)

        status, message = _outcome(results, failed_sections)
        manifest = {
            "project_id": project_id,
            "project_type": project_type,
            "project_components": proj_components,
            "sections_available": list(sections_data.keys()),
            "sections_failed": failed_sections,
            "screenshots": screenshots,
            "assets": assets,
            "project": project,
            # Tokens (and cost, when priced in epsa_ai_model_pricing) of the Claude-written text.
            "ai_usage": ai_usage or None,
        }
        manifest_bytes = json.dumps(manifest, default=str).encode("utf-8")
        manifest_path = await asyncio.to_thread(
            storage_service.upload_report_manifest, project_id, str(job_id), manifest_bytes
        )
        logger.info(f"Job {job_id}: uploaded {len(sections_data)} section chunks + manifest")

        if not lease.owns(lease.REPORT, job_id, WORKER_ID):
            raise _Stop("lost")  # the reaper gave this job to another worker meanwhile

        # FCC + aviation are two stored keys but one UI section (matches stream counting).
        _aviation_bundle = "fcc" in results and "aviation_communication_compliance" in results
        done = len(results) - (1 if _aviation_bundle else 0)
        await jobs.end_report(
            job_id, status,
            message=message,
            report_json_path=manifest_path,
            screenshots_path=f"projects/{project_id}/reports/{job_id}/screenshots/",
            progress_completed=done,
            progress_total=total_tasks or done,
            progress_message="Report generated successfully" if status != js.FAILED else "Report failed",
        )
        lease.finish(lease.REPORT, job_id, WORKER_ID)
        logger.info(f"Job {job_id} {status}. Manifest at {manifest_path}")

        if status in js.VIEWABLE:
            _notify(job)
    finally:
        if screenshot_done_event:
            screenshot_done_event.set()
        if screenshot_task and not screenshot_task.done():
            screenshot_task.cancel()
            try:
                await screenshot_task
            except BaseException:
                pass
        db.close()


def _notify(job) -> None:
    """Push the report-ready notification. Its own failure never changes the job's status."""
    notify_db = SessionLocal()
    try:
        notify_fp = pop_report_job_notify_fingerprint(str(job.id))
        send_report_ready_notification(
            notify_db, str(job.user_id), str(job.id), str(job.project_id), notify_fcm_fingerprint=notify_fp,
        )
        logger.info(f"Report ready notification sent for job {job.id}")
    except Exception as exc:
        logger.warning("Report ready notification failed for job %s: %s", job.id, exc)
    finally:
        notify_db.close()


def _start_heartbeat(job_id: str, loop: asyncio.AbstractEventLoop, task: asyncio.Task, stop: dict) -> threading.Event:
    """Renew the lease from a thread, so a long blocking call on the event loop cannot let it lapse.

    When the user cancels, the lease is lost, or the worker is shutting down, it records why
    and cancels the job task.
    """
    done = threading.Event()

    def interrupt(reason: str) -> None:
        stop.setdefault("reason", reason)
        loop.call_soon_threadsafe(task.cancel)

    def beat() -> None:
        while not done.wait(lease.HEARTBEAT_SECONDS):
            if _shutdown.is_set():
                interrupt("shutdown")
                return
            result = lease.heartbeat(lease.REPORT, job_id, WORKER_ID)
            if result != "ok":
                interrupt(result)
                return

    threading.Thread(target=beat, name=f"heartbeat-{job_id}", daemon=True).start()
    return done


async def _run_job(job_id: str, state: Dict[str, Any]) -> None:
    """Run a claimed job under its heartbeat and time limit, and settle how it ended."""
    stop: Dict[str, str] = {}
    task = asyncio.create_task(_process_report_job(job_id, state))
    beating = _start_heartbeat(job_id, asyncio.get_running_loop(), task, stop)
    try:
        await asyncio.wait_for(asyncio.shield(task), JOB_TIMEOUT_S)
    except asyncio.TimeoutError:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        logger.error("Job %s exceeded %ss", job_id, JOB_TIMEOUT_S)
        await _fail(job_id, "job_timeout", "The report took too long to generate. You were not charged.")
    except asyncio.CancelledError:
        await asyncio.gather(task, return_exceptions=True)  # let the job clean up first
        await _interrupted(job_id, stop.get("reason", "shutdown"))
    except _Stop as exc:
        await _interrupted(job_id, exc.reason)
    except Exception as exc:
        if stop.get("reason"):
            await _interrupted(job_id, stop["reason"])
        else:
            logger.exception("Job %s failed: %s", job_id, exc)
            await _fail(job_id, "error", f"Report generation failed: {exc}. You were not charged.")
    finally:
        beating.set()


async def _fail(job_id: str, code: str, message: str) -> None:
    if lease.owns(lease.REPORT, job_id, WORKER_ID):
        await jobs.end_report(job_id, js.FAILED, error_code=code, message=message,
                              progress_message="Report failed")
        lease.finish(lease.REPORT, job_id, WORKER_ID)


async def _interrupted(job_id: str, reason: str) -> None:
    if reason == "cancel":
        await jobs.end_report(job_id, js.CANCELLED, error_code="cancelled",
                              message="Cancelled. You were not charged.", progress_message="Cancelled")
        lease.finish(lease.REPORT, job_id, WORKER_ID)
        logger.info("Job %s cancelled by the user", job_id)
    elif reason == "shutdown":
        if lease.release(lease.REPORT, job_id, WORKER_ID):
            jobs.mark_report(job_id, status=js.QUEUED, progress_message="Waiting for a worker (the previous one restarted)...")
            logger.info("Job %s handed back to the queue (worker shutting down)", job_id)
    else:  # lost: another worker owns it now; write nothing
        logger.warning("Job %s: lease lost; stopping without writing", job_id)


def _reap() -> None:
    for job_id, outcome in lease.reap(lease.REPORT):
        if outcome == js.QUEUED:
            jobs.mark_report(job_id, status=js.QUEUED,
                             progress_message="Restarting after the report worker stopped...")
        else:
            asyncio.run(jobs.end_report(
                job_id, js.FAILED, error_code="lease_expired", progress_message="Report failed",
                message="The report worker stopped responding repeatedly. You were not charged.",
            ))


def _db_sweep() -> None:
    """Production only: settle jobs Postgres says are active but Redis has no trace of."""
    from sqlalchemy import select

    from app.models.report_job import ReportJob

    now = datetime.now(timezone.utc)
    db = SessionLocal()
    try:
        rows = db.execute(
            select(ReportJob.id, ReportJob.status, ReportJob.created_at)
            .where(ReportJob.status.in_(js.ACTIVE), ReportJob.created_at < now - timedelta(minutes=2))
        ).all()
    finally:
        db.close()
    for job_id, status, created_at in rows:
        job_id = str(job_id)
        if lease.is_tracked(lease.REPORT, job_id):
            continue
        if status == js.QUEUED and created_at > now - timedelta(hours=STALE_ACTIVE_HOURS):
            lease.push(lease.REPORT, job_id)  # the API's push was lost
            logger.warning("DB sweep: re-queued %s", job_id)
        elif created_at < now - timedelta(hours=STALE_ACTIVE_HOURS):
            asyncio.run(jobs.end_report(
                job_id, js.FAILED, error_code="abandoned", progress_message="Report failed",
                message="The report stopped without finishing. You were not charged.",
            ))
            logger.warning("DB sweep: failed abandoned job %s", job_id)


def _install_signal_handlers() -> None:
    def handle(signum, _frame):
        if _shutdown.is_set():
            raise KeyboardInterrupt
        logger.info("Signal %s: finishing up (running job goes back to the queue)", signum)
        _shutdown.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, handle)
        except (ValueError, OSError):
            pass


def _run_worker_loop():
    """Claim leased jobs until asked to stop; reap dead workers' jobs between claims."""
    _install_signal_handlers()
    logger.info("Report generator worker %s started. Waiting for jobs...", WORKER_ID)
    last_reap = last_sweep = 0.0
    backoff = 1
    while not _shutdown.is_set():
        try:
            now = time.monotonic()
            if now - last_reap > REAP_EVERY_S:
                last_reap = now
                _reap()
            if DB_SWEEP and now - last_sweep > DB_SWEEP_EVERY_S:
                last_sweep = now
                _db_sweep()
            job = lease.claim(lease.REPORT, WORKER_ID, timeout=5)
            backoff = 1
            if job:
                logger.info("Processing job %s (attempt %s)", job["id"], job["attempts"])
                asyncio.run(_run_job(job["id"], job))
        except Exception as exc:
            logger.exception("Worker loop error: %s", exc)
            time.sleep(backoff)
            backoff = min(backoff * 2, 30)
    logger.info("Report generator worker %s stopped", WORKER_ID)


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        stream=sys.stdout,
    )
    _run_worker_loop()
