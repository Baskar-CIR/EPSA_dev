"""A failed interconnection procedure lookup must not throw away the cached full report."""

import json
import time
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.api.v1.endpoints import full_report_data as frd
from app.api.v1.endpoints import geoprocessing

CURRENT = {"interconnection_source": "service_territory", "interconnection_procedures": [
    {"operator_id": "x", "operator_name": "X", "matched_territory": "X", "contacts_format": 2}]}
FAILED = {"interconnection_source": None, "interconnection_procedures": None}


@pytest.fixture
def stream(monkeypatch):
    """Run the report stream over a cached report; `run(electrical, fresh)` returns what happened."""

    async def run(electrical, fresh=None, sections=None):
        cached = {"results": {"electrical": electrical, "weather_data": {"n": 1}},
                  "cached_at": time.time() - 3600, "bess_layout_hash": "b"}
        cache = MagicMock()
        cache.get.return_value = cached
        regenerated = []

        async def generate(*_args, **_kwargs):
            regenerated.append(True)
            yield "data: {}\n\n"

        lookup = AsyncMock(return_value=fresh)
        monkeypatch.setattr(frd, "cache_service", cache)
        monkeypatch.setattr(frd, "generate_report_events", generate)
        monkeypatch.setattr(geoprocessing, "electrical_infra", lookup)
        monkeypatch.setattr(frd, "check_cache_validity", AsyncMock(return_value=True))
        monkeypatch.setattr(frd, "_load_project_context", AsyncMock(return_value=(
            {"type": "FeatureCollection", "features": []}, "IL", "Cook", "solar", ["solar"])))
        monkeypatch.setattr(frd.DatabaseService, "query_documents", AsyncMock(return_value=[]))
        monkeypatch.setattr(frd.DatabaseService, "create_document", AsyncMock())

        request = frd.FullReportRequest(project_id="p1", selected_sections=sections)
        events = [json.loads(e[6:]) async for e in frd.process_full_report_stream(request, db=None)]
        sent = {e["section"]: e["data"] for e in events if e.get("type") == "section_complete"}
        return {"regenerated": bool(regenerated), "cache": cache, "lookups": lookup.await_count, "sent": sent}

    return run


@pytest.mark.asyncio
async def test_current_data_is_served_from_the_cache(stream):
    out = await stream(CURRENT)

    assert not out["regenerated"] and out["lookups"] == 0


@pytest.mark.asyncio
async def test_a_lookup_that_keeps_failing_retries_only_the_electrical_section(stream):
    out = await stream(FAILED, fresh=FAILED)

    assert not out["regenerated"] and out["lookups"] == 1
    out["cache"].delete.assert_not_called()
    out["cache"].set.assert_not_called()
    assert out["sent"]["weather_data"] == {"n": 1} and out["sent"]["electrical"] == FAILED


@pytest.mark.asyncio
async def test_a_successful_retry_updates_the_cache_without_extending_it(stream):
    out = await stream(FAILED, fresh=CURRENT)

    assert not out["regenerated"] and out["sent"]["electrical"] == CURRENT
    _key, data = out["cache"].set.call_args.args
    assert data["results"]["electrical"] == CURRENT and data["results"]["weather_data"] == {"n": 1}
    assert out["cache"].set.call_args.kwargs["ttl"] <= 23 * 60 * 60


@pytest.mark.asyncio
async def test_no_retry_when_the_electrical_section_is_not_selected(stream):
    out = await stream(FAILED, sections=["weather-data"])

    assert not out["regenerated"] and out["lookups"] == 0


@pytest.mark.parametrize("electrical", [
    {},
    {"interconnection_procedures": None},
    {"interconnection_source": "service_territory", "interconnection_procedures": [{"operator_id": "x"}]},
])
@pytest.mark.asyncio
async def test_data_in_an_old_format_regenerates_the_report(stream, electrical):
    out = await stream(electrical)

    assert out["regenerated"]
    out["cache"].delete.assert_called_once()
