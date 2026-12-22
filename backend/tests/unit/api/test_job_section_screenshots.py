"""Chunked section loads leave screenshot signing to the manifest endpoint."""

import json
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from app.api.v1.endpoints.reports import get_job_manifest, get_job_section
from app.models.user import User


JOB_ID = str(uuid.UUID("11111111-1111-1111-1111-111111111111"))
USER = User(
    userId="test-user-id",
    email="test@example.com",
    firstName="Test",
    lastName="User",
    phoneNumber="5550000000",
    organizationName="Test Org",
    isActive=True,
    organizationId="test-org-id",
)


def _job():
    return SimpleNamespace(
        id=uuid.UUID(JOB_ID),
        user_id="test-user-id",
        project_id="proj-1",
        status="completed",
        report_json_path=f"projects/proj-1/reports/{JOB_ID}/manifest.json",
    )


def _db_for(job):
    db = MagicMock()
    db.execute.return_value.scalar_one_or_none.return_value = job
    return db


def test_chunked_section_load_does_not_read_the_manifest():
    section = {"data": {"distribution_1mi": {"features": []}}, "timing": {"time_taken": 1, "status": "completed"}}
    reads: list[str] = []

    def get_file(path: str):
        reads.append(path)
        if path.endswith("/sections/electrical.json"):
            return json.dumps(section).encode("utf-8")
        raise AssertionError(f"unexpected storage read: {path}")

    with patch("app.api.v1.endpoints.reports.storage_service.get_file_by_path", side_effect=get_file):
        result = get_job_section(JOB_ID, "electrical", current_user=USER, db=_db_for(_job()))

    assert result["data"] == section
    assert result["screenshot_url"] is None
    assert result["screenshots"] == {}
    assert reads == [f"projects/proj-1/reports/{JOB_ID}/sections/electrical.json"]
    assert not any(path.endswith("manifest.json") for path in reads)


def test_manifest_includes_the_bess_distribution_screenshot():
    manifest = {
        "project_id": "proj-1",
        "project_type": "bess",
        "sections_available": ["electrical"],
        "screenshots": {
            "distribution": "projects/proj-1/reports/j/distribution.png",
            "distribution-bess": "projects/proj-1/reports/j/distribution-bess.png",
        },
    }

    def signed(path: str, expiration_seconds=None):
        return f"https://signed.example/{path}"

    with patch(
        "app.api.v1.endpoints.reports.storage_service.get_file_by_path",
        return_value=json.dumps(manifest).encode("utf-8"),
    ), patch(
        "app.api.v1.endpoints.reports.storage_service.get_signed_url_unchecked",
        side_effect=signed,
    ):
        result = get_job_manifest(JOB_ID, current_user=USER, db=_db_for(_job()))

    electrical = result["section_screenshots"]["electrical"]
    assert electrical["screenshots"]["distribution-bess"].endswith("distribution-bess.png")
    assert electrical["screenshots"]["distribution"].endswith("distribution.png")


def test_legacy_section_still_resolves_screenshots_from_report_json():
    report = {
        "sections": {"electrical": {"data": {"ok": True}}},
        "screenshots": {"distribution-bess": "projects/proj-1/reports/j/distribution-bess.png"},
    }

    def get_file(path: str):
        if path.endswith("/sections/electrical.json"):
            raise FileNotFoundError(path)
        if path.endswith("report.json"):
            return json.dumps(report).encode("utf-8")
        raise AssertionError(f"unexpected storage read: {path}")

    job = _job()
    job.report_json_path = "projects/proj-1/reports/j/report.json"

    with patch("app.api.v1.endpoints.reports.storage_service.get_file_by_path", side_effect=get_file), patch(
        "app.api.v1.endpoints.reports.storage_service.get_signed_url_unchecked",
        side_effect=lambda path, expiration_seconds=None: f"https://signed.example/{path}",
    ), patch.dict("app.api.v1.endpoints.reports._report_json_cache", {}, clear=True):
        result = get_job_section(JOB_ID, "electrical", current_user=USER, db=_db_for(job))

    assert result["data"] == {"data": {"ok": True}}
    assert result["screenshots"]["distribution-bess"].endswith("distribution-bess.png")
