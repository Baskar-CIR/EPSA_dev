"""Unit tests for the report_generator worker (mocked I/O, faked lease and job store).

The worker claims a leased job, generates its sections, stores chunks + manifest and records the
outcome: completed, completed_with_warnings (some sections failed), failed, or cancelled; a worker
that is shutting down hands the job back to the queue.
"""

import asyncio
import json
import uuid
from contextlib import ExitStack
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from tests.unit.workers.conftest_workers import make_report_job
from tests.unit.workers.fakes import FakeJobs, FakeLease


async def _mock_streaming_capture(**kwargs):
    ready_queue = kwargs["ready_queue"]
    done_event = kwargs["done_event"]
    while not (done_event.is_set() and ready_queue.empty()):
        try:
            await asyncio.wait_for(ready_queue.get(), timeout=0.05)
        except asyncio.TimeoutError:
            pass
    return {"executive_summary": "path/a.png"}


def _events(*events, delay: float = 0.0):
    async def stream(*args, **kwargs):
        for evt in events:
            if delay:
                await asyncio.sleep(delay)
            yield f"data: {json.dumps(evt)}\n\n"
    return stream


def _ok(section, completed=1, total=2):
    return {"type": "section_complete", "section": section, "data": {"k": section},
            "completed": completed, "total": total}


class Harness:
    def __init__(self, rg, events, *, job=None, heartbeat="ok"):
        self.rg = rg
        self.job = job or make_report_job(status="queued", selected_sections=["executive_summary", "topography"])
        self.jobs = FakeJobs(self.job)
        self.lease = FakeLease(heartbeat=heartbeat)
        self.storage = MagicMock()
        self.storage.upload_report_section.return_value = "sections/path.json"
        self.storage.upload_report_manifest.return_value = "projects/p/reports/j/manifest.json"
        self.events = events
        self.manifest = None
        self.notify = MagicMock()

    def __enter__(self):
        def capture_manifest(project_id, job_id, data):
            self.manifest = json.loads(data)
            return "projects/p/reports/j/manifest.json"

        self.storage.upload_report_manifest.side_effect = capture_manifest
        rg = "app.workers.report_generator"
        self.stack = ExitStack()
        for target, value in [
            (f"{rg}.jobs", self.jobs),
            (f"{rg}.lease", self.lease),
            (f"{rg}.storage_service", self.storage),
            (f"{rg}.SessionLocal", MagicMock()),
            (f"{rg}._load_project_context", AsyncMock(return_value=({}, "TX", "County", "solar", []))),
            (f"{rg}.generate_report_events", MagicMock(side_effect=self.events)),
            (f"{rg}.capture_screenshots_streaming_async", MagicMock(side_effect=_mock_streaming_capture)),
            (f"{rg}.report_assembly.freeze_assets", AsyncMock(return_value={"https://x/a.png": "assets/1"})),
            (f"{rg}.report_assembly.project_details", AsyncMock(return_value={"name": "P", "location": "C, TX"})),
            (f"{rg}._notify", self.notify),
        ]:
            self.stack.enter_context(patch(target, value))
        return self

    def __exit__(self, *exc):
        self.stack.close()


@pytest.fixture
def rg(report_generator):
    report_generator._shutdown.clear()
    return report_generator


def test_parse_sse_event(rg):
    assert rg._parse_sse_event('data: {"type": "status", "total": 3}\n\n') == {"type": "status", "total": 3}
    assert rg._parse_sse_event("event: ping\n\n") is None


def test_cancel_window():
    from app.services.report_job_status import can_cancel

    assert can_cancel("queued", 0) and can_cancel("processing", 0)
    assert not can_cancel("processing", 1) and not can_cancel("completed", 0)


def test_outcome(rg):
    assert rg._outcome({"a": 1}, []) == ("completed", None)
    status, message = rg._outcome({"a": 1}, ["hurricanes"])
    assert status == "completed_with_warnings" and "Hurricanes" in message
    assert rg._outcome({}, ["a"])[0] == "failed"


@pytest.mark.asyncio
async def test_completed_stores_chunks_manifest_assets_and_project(rg):
    events = _events({"type": "status", "total": 2}, _ok("executive_summary"), _ok("topography", 2))
    with Harness(rg, events) as h:
        await rg._run_job(str(h.job.id), {"attempts": 1})
    final = h.jobs.final
    assert final["status"] == "completed" and final["message"] is None
    assert final["report_json_path"] == "projects/p/reports/j/manifest.json"
    assert final["progress_completed"] == 2 and final["progress_total"] == 2
    assert h.storage.upload_report_section.call_count == 2
    m = h.manifest
    assert set(m["sections_available"]) == {"executive_summary", "topography"}
    assert m["sections_failed"] == [] and m["screenshots"] == {"executive_summary": "path/a.png"}
    assert m["assets"] == {"https://x/a.png": "assets/1"} and m["project"]["name"] == "P"
    assert h.lease.named("finish")
    h.notify.assert_called_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("selected,expected", [(["executive_summary", "topography"], False),
                                               (["executive_summary", "hurricanes"], True)])
async def test_hurricane_capture_runs_only_when_selected(rg, selected, expected):
    job = make_report_job(status="queued", selected_sections=selected)
    with Harness(rg, _events(_ok("executive_summary")), job=job) as h:
        with patch(f"{rg.__name__}.capture_screenshots_streaming_async",
                   MagicMock(side_effect=_mock_streaming_capture)) as capture:
            await rg._run_job(str(h.job.id), {"attempts": 1})
    assert capture.call_args.kwargs["with_hurricanes"] is expected


@pytest.mark.asyncio
@pytest.mark.parametrize("job_type,components,expected", [
    ("solar", [], ["solar"]),
    ("solar", ["bess"], ["solar", "bess"]),
    ("datacenter", ["solar", "bess"], ["datacenter", "solar", "bess"]),
])
async def test_screenshot_capture_gets_project_technologies(rg, job_type, components, expected):
    job = make_report_job(status="queued", project_type=job_type)
    with Harness(rg, _events(_ok("executive_summary")), job=job) as h:
        with patch(f"{rg.__name__}._load_project_context",
                   AsyncMock(return_value=({}, "TX", "County", job_type, components))), \
             patch(f"{rg.__name__}.capture_screenshots_streaming_async",
                   MagicMock(side_effect=_mock_streaming_capture)) as capture:
            await rg._run_job(str(h.job.id), {"attempts": 1})
    assert capture.call_args.kwargs["project_types"] == expected


@pytest.mark.asyncio
async def test_failed_section_gives_warnings_but_optional_extras_do_not(rg):
    events = _events(
        _ok("executive_summary"),
        {"type": "section_error", "section": "hurricanes", "error": "NOAA down"},
        {"type": "section_error", "section": "ai_report_insights", "error": "no key"},
    )
    with Harness(rg, events) as h:
        await rg._run_job(str(h.job.id), {"attempts": 1})
    assert h.jobs.final["status"] == "completed_with_warnings"
    assert "Hurricanes" in h.jobs.final["message"] and "Ai" not in h.jobs.final["message"]
    assert h.manifest["sections_failed"] == ["hurricanes"]
    assert h.lease.state["failed_sections"] == ["hurricanes"]


@pytest.mark.asyncio
async def test_generation_error_fails_the_job(rg):
    with Harness(rg, _events({"type": "error", "message": "section failed"})) as h:
        await rg._run_job(str(h.job.id), {"attempts": 1})
    assert h.jobs.final["status"] == "failed" and h.jobs.final["error_code"] == "error"
    assert "not charged" in h.jobs.final["message"]
    assert h.lease.named("finish") and h.storage.upload_report_manifest.call_count == 0


@pytest.mark.asyncio
async def test_job_that_already_ended_is_dropped(rg):
    job = make_report_job(status="cancelled")
    with Harness(rg, _events(_ok("executive_summary")), job=job) as h:
        await rg._run_job(str(job.id), {"attempts": 1})
    assert h.jobs.ended == [] and h.lease.named("finish")


@pytest.mark.asyncio
async def test_cancel_from_heartbeat_stops_and_records_cancelled(rg):
    slow = _events(*[_ok(f"s{i}", i, 50) for i in range(50)], delay=0.05)
    with Harness(rg, slow, heartbeat="cancel") as h:
        await rg._run_job(str(h.job.id), {"attempts": 1})
    assert h.jobs.final["status"] == "cancelled"
    assert h.lease.named("finish") and not h.lease.named("release")


@pytest.mark.asyncio
async def test_cancel_is_noticed_at_the_next_section_not_the_next_heartbeat(rg):
    events = _events(*[_ok(f"s{i}", i, 50) for i in range(50)])
    with Harness(rg, events) as h:
        h.lease.HEARTBEAT_SECONDS = 60  # no heartbeat during the test
        h.lease.state["cancel"] = True
        await rg._run_job(str(h.job.id), {"attempts": 1})
    assert h.jobs.final["status"] == "cancelled"
    assert h.storage.upload_report_section.call_count == 0
    assert all(w.get("progress_completed", 0) <= 1 for w in h.jobs.writes)


@pytest.mark.asyncio
async def test_shutdown_hands_the_job_back(rg):
    slow = _events(*[_ok(f"s{i}", i, 50) for i in range(50)], delay=0.05)
    rg._shutdown.set()
    try:
        with Harness(rg, slow) as h:
            await rg._run_job(str(h.job.id), {"attempts": 1})
    finally:
        rg._shutdown.clear()
    assert h.jobs.ended == [] and h.lease.named("release")
    assert h.jobs.last("status") == "queued"


@pytest.mark.asyncio
async def test_lost_lease_writes_nothing(rg):
    slow = _events(*[_ok(f"s{i}", i, 50) for i in range(50)], delay=0.05)
    with Harness(rg, slow, heartbeat="lost") as h:
        await rg._run_job(str(h.job.id), {"attempts": 1})
    assert h.jobs.ended == [] and not h.lease.named("finish") and not h.lease.named("release")


@pytest.mark.asyncio
async def test_job_time_limit(rg, monkeypatch):
    monkeypatch.setattr(rg, "JOB_TIMEOUT_S", 0.2)
    slow = _events(*[_ok(f"s{i}", i, 50) for i in range(50)], delay=0.05)
    with Harness(rg, slow) as h:
        await rg._run_job(str(h.job.id), {"attempts": 1})
    assert h.jobs.final["status"] == "failed" and h.jobs.final["error_code"] == "job_timeout"


def test_reaper_requeues_or_fails(rg):
    jobs = FakeJobs()
    with patch.object(rg.lease, "reap", return_value=[("a", "queued"), ("b", "failed")]), \
            patch.object(rg, "jobs", jobs):
        rg._reap()
    assert jobs.writes[0]["status"] == "queued"
    assert jobs.final["status"] == "failed" and jobs.final["error_code"] == "lease_expired"
