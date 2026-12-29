"""
Export Worker - assembles PDF/DOCX files from stored reports.
Run: python -m app.workers.export_worker

An assembler only: everything it lays out was prepared at report generation (section chunks,
screenshots, the Claude text, images and project details in the manifest). Reports generated
before that existed fall back to reading the project from Firestore and fetching image URLs.

Jobs are claimed with a Redis lease kept alive by a heartbeat (report_job_lease); a worker that
dies mid-export has its job retried by another worker's reaper.
"""

import asyncio
import json
import logging
import os
import signal
import sys
import threading
import time
import uuid

# Ensure Firebase is initialized
import app.core.auth  # noqa: F401

from app.core.database import SessionLocal
from app.models.report_export_job import ReportExportJob
from app.models.report_job import ReportJob
from app.services import report_assembly
from app.services import report_job_lease as lease
from app.services import report_job_service as jobs
from app.services import report_job_status as js
from app.services.fb_db_service import DatabaseService
from app.services.report_request_builder import build_report_request
from app.services.storage_service import storage_service

logger = logging.getLogger(__name__)

WORKER_ID = lease.new_worker_id("export")
REAP_EVERY_S = 30

_shutdown = threading.Event()


def _configure_worker_logging() -> None:
    """Set sane defaults and silence very noisy third-party debug logs."""
    level_name = (os.getenv("EXPORT_WORKER_LOG_LEVEL") or "INFO").upper()
    log_level = getattr(logging, level_name, logging.INFO)

    logging.basicConfig(
        level=log_level,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        stream=sys.stdout,
        force=True,
    )

    # Noise reduction for export runtime (fonts/image internals are too verbose)
    logging.getLogger("matplotlib").setLevel(logging.WARNING)
    logging.getLogger("matplotlib.font_manager").setLevel(logging.WARNING)
    logging.getLogger("PIL").setLevel(logging.WARNING)
    logging.getLogger("PIL.PngImagePlugin").setLevel(logging.WARNING)
    logging.getLogger("urllib3").setLevel(logging.WARNING)


def _load_report_json_from_manifest(project_id: str, job_id: str) -> dict | None:
    """
    Try to assemble report_json from manifest + individual section chunks.
    Returns the assembled dict or None if manifest doesn't exist.
    """
    manifest_path = f"projects/{project_id}/reports/{job_id}/manifest.json"
    try:
        manifest_bytes = storage_service.get_file_by_path(manifest_path)
    except Exception:
        return None

    manifest = json.loads(manifest_bytes.decode("utf-8"))
    sections_available = manifest.get("sections_available", [])
    screenshots = manifest.get("screenshots", {})
    project_type = manifest.get("project_type", "solar")
    project_components = manifest.get("project_components") or []

    # Fetch all section chunks in parallel-ish (sequential here, but fast from GCS)
    sections: dict = {}
    for sec_id in sections_available:
        sec_path = f"projects/{project_id}/reports/{job_id}/sections/{sec_id}.json"
        try:
            sec_bytes = storage_service.get_file_by_path(sec_path)
            sections[sec_id] = json.loads(sec_bytes.decode("utf-8"))
        except Exception as e:
            logger.warning(f"Failed to load section chunk {sec_id}: {e}")

    return {
        "project_id": project_id,
        "project_type": project_type,
        "project_components": project_components,
        "sections": sections,
        "screenshots": screenshots,
        "assets": manifest.get("assets") or {},
        "project": manifest.get("project"),
    }


def _project_details(report_json: dict, project_id: str) -> dict:
    """Name, location and type stored at generation; Firestore only for older reports."""
    stored = report_json.get("project")
    if stored:
        return stored
    project_data = asyncio.run(DatabaseService.get_document("projects", project_id)) or {}
    location_raw = project_data.get("projectLocation", "")
    county = state = None
    if isinstance(location_raw, dict):
        county = location_raw.get("county", "")
        state = location_raw.get("state_code", "")
        location = f"{county}, {state}" if county or state else str(location_raw)
    else:
        location = str(location_raw or "")
    return {
        "name": project_data.get("projectName", "Untitled Project"),
        "location": location,
        "county": county or None,
        "state_code": state or None,
        "project_type": project_data.get("projectType"),
    }


def _build_file(export_job: ReportExportJob, report_job: ReportJob) -> bytes:
    """Lay out the PDF/DOCX from the stored report."""
    from app.api.v1.endpoints.reports import create_pdf_report, create_word_report

    project_id = report_job.project_id
    fmt = export_job.format or "pdf"

    # Try manifest-based assembly first (new chunked flow), fallback to report.json
    report_json = _load_report_json_from_manifest(project_id, str(report_job.id))
    if report_json:
        logger.info(f"Export job {export_job.id}: assembled from manifest ({len(report_json.get('sections', {}))} sections)")
    else:
        file_bytes = storage_service.get_file_by_path(report_job.report_json_path)
        report_json = json.loads(file_bytes.decode("utf-8"))
        logger.info(f"Export job {export_job.id}: loaded from report.json (legacy)")

    project = report_json["project"] = _project_details(report_json, project_id)

    # Company logo (if the user uploaded one) is stashed in storage keyed to
    # this export job, since the worker runs in a separate process.
    company_logo = storage_service.get_export_logo(project_id, str(report_job.id), str(export_job.id))

    report_json["project_type"] = (
        report_job.project_type or project.get("project_type") or report_json.get("project_type")
    )

    req = build_report_request(report_json, project.get("name"), project.get("location") or "", fmt,
                               company_logo=company_logo)
    token = report_assembly.use_assets(report_assembly.load_assets(report_json.get("assets") or {}))
    try:
        return create_pdf_report(req) if fmt == "pdf" else create_word_report(req)
    finally:
        report_assembly.reset_assets(token)


def _process_export_job(export_job_id: str) -> bool:
    """Assemble one claimed export job. Returns True on success."""
    db = SessionLocal()
    try:
        exp_uuid = uuid.UUID(export_job_id) if isinstance(export_job_id, str) else export_job_id
        export_job = db.query(ReportExportJob).filter(ReportExportJob.id == exp_uuid).first()
        if not export_job or export_job.status not in js.ACTIVE:
            logger.error(f"Export job {export_job_id} not found or already finished")
            lease.finish(lease.EXPORT, export_job_id, WORKER_ID)
            return False
        jobs.mark_export(export_job_id, status=js.PROCESSING)

        report_job = db.query(ReportJob).filter(ReportJob.id == export_job.report_job_id).first()
        if not report_job or not report_job.report_json_path:
            jobs.mark_export(export_job_id, status=js.FAILED, error_message="Report data not found")
            lease.finish(lease.EXPORT, export_job_id, WORKER_ID)
            return False

        file_bytes = _build_file(export_job, report_job)
        if not lease.owns(lease.EXPORT, export_job_id, WORKER_ID):
            logger.warning("Export job %s: lease lost while building; another worker owns it", export_job_id)
            return False

        path = storage_service.upload_export_file(
            report_job.project_id, str(export_job.report_job_id), export_job.format or "pdf", file_bytes
        )
        jobs.mark_export(export_job_id, status=js.COMPLETED, file_path=path, error_message=None)
        lease.finish(lease.EXPORT, export_job_id, WORKER_ID)
        logger.info(f"Export job {export_job_id} completed. File at {path}")
        return True

    except Exception as e:
        logger.exception(f"Export job {export_job_id} failed: {e}")
        if lease.owns(lease.EXPORT, export_job_id, WORKER_ID):
            jobs.mark_export(export_job_id, status=js.FAILED, error_message=str(e))
            lease.finish(lease.EXPORT, export_job_id, WORKER_ID)
        return False
    finally:
        db.close()


def _run_with_heartbeat(export_job_id: str) -> None:
    done = threading.Event()

    def beat() -> None:
        while not done.wait(lease.HEARTBEAT_SECONDS):
            if lease.heartbeat(lease.EXPORT, export_job_id, WORKER_ID) == "lost":
                return  # the result is not written (checked before upload)

    threading.Thread(target=beat, name=f"heartbeat-{export_job_id}", daemon=True).start()
    try:
        _process_export_job(export_job_id)
    finally:
        done.set()


def _reap() -> None:
    for job_id, outcome in lease.reap(lease.EXPORT):
        if outcome == js.QUEUED:
            jobs.mark_export(job_id, status=js.QUEUED)
        else:
            jobs.mark_export(job_id, status=js.FAILED,
                             error_message="The export worker stopped responding. Please try again.")


def _install_signal_handlers() -> None:
    def handle(signum, _frame):
        if _shutdown.is_set():
            raise KeyboardInterrupt
        logger.info("Signal %s: finishing the current export, then stopping", signum)
        _shutdown.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, handle)
        except (ValueError, OSError):
            pass


def _run_worker_loop():
    """Claim leased export jobs until asked to stop; reap dead workers' jobs between claims."""
    _install_signal_handlers()
    logger.info("Export worker %s started. Waiting for jobs...", WORKER_ID)
    last_reap = 0.0
    backoff = 1
    while not _shutdown.is_set():
        try:
            if time.monotonic() - last_reap > REAP_EVERY_S:
                last_reap = time.monotonic()
                _reap()
            job = lease.claim(lease.EXPORT, WORKER_ID, timeout=5)
            backoff = 1
            if job:
                logger.info(f"Processing export job {job['id']} (attempt {job['attempts']})")
                _run_with_heartbeat(job["id"])
        except Exception as e:
            logger.exception(f"Export worker error: {e}")
            time.sleep(backoff)
            backoff = min(backoff * 2, 30)
    logger.info("Export worker %s stopped", WORKER_ID)


if __name__ == "__main__":
    _configure_worker_logging()
    _run_worker_loop()
