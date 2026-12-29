"""REAP Rural Area Screening: decision rules, shape choice, report payload, map screenshot and PDF."""

from unittest.mock import patch

import pytest

from app.services import reap_screening as reap

ACRE = reap.SQ_M_PER_ACRE
NOTE = "USDA-mapped ineligible area for OneRD programs, including REAP. Data retrieved 2026-12-28."


def _polygon(x=-94.8, y=39.1, size=0.004):
    return {"type": "Polygon", "coordinates": [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]]}


def _fc(*features):
    return {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": geometry, "properties": props} for geometry, props in features]}


SITE = _fc((_polygon(), {}))
AREA = {"type": "Feature", "geometry": _polygon(size=1.0), "properties": {"objectid": 1, "description": NOTE}}


def _measured(inside_pct=0.0, **overrides):
    """What the database returns for a 100 acre site."""
    return {"in_us": True, "description": NOTE, "total_sq_m": 100 * ACRE, "inside_sq_m": inside_pct * ACRE,
            "touches": inside_pct > 0, "features": [AREA], **overrides}


def _screen(measured, site=SITE):
    with patch.object(reap, "_measure", return_value=measured) as measure:
        result = reap.screen_site(site)
    return result["reapScreening"], result["reapAreas"], measure


@pytest.mark.parametrize("covered, inside_pct, expected", [
    (False, 100.0, "not_assessed"),  # rule 1 comes before every other rule
    (True, 100.0, "inside"),
    (True, 95.0, "inside"),
    (True, 94.99, "partial"),
    (True, 50.0, "partial"),
    (True, 5.0, "partial"),
    (True, 4.99, "verify"),
    (True, 0.01, "verify"),
    (True, 0.0, "outside"),  # however close the ineligible area is
])
def test_decision_order(covered, inside_pct, expected):
    assert reap.classify(covered, inside_pct) == expected


def test_distance_to_the_ineligible_area_is_not_measured():
    assert "ST_Distance" not in reap._MEASURE_SQL
    assert not [name for name in dir(reap) if name.endswith(("_FT", "_ft"))]


def test_the_whole_parcel_area_is_tested():
    second_parcel = _polygon(x=-94.79)
    point = {"type": "Point", "coordinates": [-94.8, 39.1]}
    assert reap.shape_to_test(SITE) == ("boundary", [_polygon()])
    assert reap.shape_to_test(_fc((_polygon(), {}), (second_parcel, {}), (point, {}))) == (
        "boundary", [_polygon(), second_parcel])
    assert reap.shape_to_test(_fc((point, {}))) == ("point", [point])


def test_report_screens_the_parcel_boundary_even_when_a_buildable_area_exists():
    """The report section passes the project's boundary only; the constraint map plays no part."""
    import inspect

    from app.api.v1.endpoints import full_report_data

    assert list(inspect.signature(reap.screen_site).parameters) == ["site"]
    source = inspect.getsource(full_report_data.generate_report_events)
    assert "reap_screening.screen_site, geojson)" in source


def test_screening_runs_beside_the_other_fetches_without_blocking_the_server():
    import asyncio
    import json
    import threading
    from unittest.mock import MagicMock

    from app.api.v1.endpoints import full_report_data as frd

    started, released, seen = threading.Event(), threading.Event(), {}

    def slow_query(site):
        started.set()
        # Only the event loop sets this, so it stays unset if the query is holding the loop.
        seen["loop_kept_running"] = released.wait(timeout=2)
        return {"reapScreening": {"status": "outside"}, "reapAreas": _fc()}

    async def low_income(_request):
        for _ in range(100):
            if started.is_set():
                break
            await asyncio.sleep(0.01)
        seen["started_alongside"] = started.is_set()
        released.set()
        return _fc()

    async def empty(_request):
        return _fc()

    async def financial_incentives():
        request = frd.FullReportRequest(project_id="p", selected_sections=["financial-incentives"])
        events = frd.generate_report_events(request, SITE, "KS", "Wyandotte", "solar", MagicMock())
        try:
            async for event in events:
                payload = json.loads(event.split("data: ", 1)[1])
                if "reapScreening" in json.dumps(payload):
                    return payload
        finally:
            await events.aclose()

    with patch.object(reap, "screen_site", slow_query), \
            patch.object(frd.geoprocessing, "get_financial_incentives_report", low_income), \
            patch.object(frd.geoprocessing, "get_energy_community_report", empty), \
            patch.object(frd.geoprocessing, "get_opportunity_zones_report", empty):
        assert asyncio.run(financial_incentives()) is not None
    assert seen == {"loop_kept_running": True, "started_alongside": True}


def test_partial_result_states_percentages_and_acres():
    result, areas, _ = _screen(_measured(inside_pct=41.97))
    assert (result["status"], result["label"], result["title"]) == (
        "partial", "Partial", "Partially within ineligible area")
    assert result["text"].startswith(
        "Approximately 41.9% (41.97 acres) of the property lies within a USDA-mapped ineligible area, "
        "and 58.1% lies outside it.")
    assert areas["features"][0]["properties"]["fillColor"] == "#CC9900"


def test_shown_percentage_never_contradicts_the_result():
    result, _, _ = _screen(_measured(inside_pct=94.97))
    assert result["status"] == "partial"
    assert "94.9%" in result["text"] and "95" not in result["text"]


@pytest.mark.parametrize("touches, status", [(True, "inside"), (False, "outside")])
def test_point_is_inside_or_outside(touches, status):
    site = _fc(({"type": "Point", "coordinates": [-94.8, 39.1]}, {}))
    result, _, _ = _screen(_measured(touches=touches, total_sq_m=0, inside_sq_m=0), site=site)
    assert result["status"] == status


def test_a_failed_read_does_not_log_the_parcel_outline(caplog):
    with patch.object(reap, "_measure", side_effect=RuntimeError(f"[parameters: {SITE}]")):
        assert reap.screen_site(SITE)["reapScreening"]["status"] == "not_assessed"
    assert "RuntimeError" in caplog.text and "coordinates" not in caplog.text


def test_no_result_mentions_measured_values_or_the_buildable_area():
    for measured in (_measured(100), _measured(50), _measured(2), _measured(0), _measured(in_us=False)):
        result, _, _ = _screen(measured)
        assert set(result) == {"status", "label", "title", "text", "content"}
        assert "buildable" not in str(result).lower()


@pytest.mark.parametrize("measured", [
    _measured(inside_pct=100, in_us=False, features=[]),  # drawn outside the US
    _measured(description=None, features=[]),  # USDA table empty
])
def test_not_assessed_without_coverage(measured):
    result, areas, _ = _screen(measured)
    assert result["status"] == "not_assessed"
    assert result["text"] == "USDA rural area data was unavailable for this location. No conclusion should be drawn."
    assert areas["features"] == []


def test_database_failure_is_not_assessed_not_an_error():
    with patch.object(reap, "get_db", side_effect=RuntimeError("database down")):
        result = reap.screen_site(SITE)["reapScreening"]
    assert result["status"] == "not_assessed"


def test_every_result_carries_the_same_common_content():
    by_status = {}
    for measured in (_measured(100), _measured(50), _measured(2), _measured(0), _measured(in_us=False)):
        result, _, _ = _screen(measured)
        by_status[result["status"]] = result["content"]
    assert set(by_status) == set(reap.RESULTS)
    content = by_status["inside"]
    assert all(other == content for other in by_status.values())
    assert [item["heading"] for item in content] == [
        "About REAP (Rural Energy for America Program)", "Current status", "REAP Program Overview",
        "Solar and storage restrictions", "Project fit", "Source and disclaimer"]
    assert [row[0] for row in content[2]["rows"]] == [
        "Location", "Applicant", "Federal share", "Renewable energy grant", "Efficiency grant", "Timing", "Site control",
    ]
    assert content[2]["columns"] == ["Program Criteria", "Eligibility Details"]
    assert ["Federal share", "Up to 25% of project cost"] in content[2]["rows"]
    assert content[-1]["lines"] == [
        {"text": "The information pertaining to the USDA Rural Energy for America Program (REAP) is obtained from the "
                 "official website of the United States Department of Agriculture (USDA), Rural Development."},
        {"text": "Source: United States Department of Agriculture (USDA) \u2013 Rural Energy for America Program (REAP)"},
        {"text": "Official Reference:", "link": {
            "text": "USDA Rural Energy for America Program (REAP)",
            "url": "https://www.rd.usda.gov/programs-services/energy-programs/rural-energy-america-program-renewable-"
                   "energy-systems-energy-efficiency-improvement-guaranteed-loans#overview"}},
    ]


def test_map_screenshot_shades_the_area_but_stays_on_the_site():
    from app.services.screenshot_section_config import build_map_config

    _, areas, _ = _screen(_measured(50))
    config = build_map_config("financial_incentives", "reap-screening", SITE, {"data": {"reapAreas": areas}}, "t", "s")
    painted = [layer for layer in config["layers"] if layer.get("paint")]
    assert painted[0]["data"]["features"][0]["properties"]["fillColor"] == "#CC9900"
    assert config["legend"]["items"][0]["label"] == "USDA-mapped ineligible area"
    (west, _), (east, _) = config["bounds"]
    assert east - west < 0.1, "the 1 degree wide USDA area must not zoom the map out"


def test_screenshot_is_captured_and_served_for_the_tab():
    from app.api.v1.endpoints import reports
    from app.services import screenshot_capture_service as capture

    tab = ("financial_incentives", "reap-screening", "reap-screening")
    assert tab in capture.TABBED_SCREENSHOT_KEYS
    assert ("financial_incentives", "reap-screening", None) in capture._targets_for_section({}, "financial_incentives")
    assert tab in reports._TABBED_SCREENSHOT_KEYS


def _pdf_flowables(data):
    from app.api.v1.endpoints.pdf.pdf_financial_incentives_processor import FinancialIncentivesProcessor
    from app.services.report_request_builder import build_report_request
    from tests.unit.pdf.helpers import make_state_manager, make_styles

    request = build_report_request(
        {"project_id": "p", "project_type": "solar", "sections": {"financial_incentives": {"data": data}}},
        "Site", "Madison, TN")
    return FinancialIncentivesProcessor(make_state_manager(), make_styles()).process_section(request.sections[0])


def _pdf_text(data):
    from reportlab.platypus import Table
    from tests.unit.pdf.helpers import paragraph_blob

    flowables = _pdf_flowables(data)
    cells = [cell for t in flowables if isinstance(t, Table) for row in t._cellvalues for cell in row]
    return paragraph_blob(flowables) + "\n" + "\n".join(
        paragraph_blob(cell if isinstance(cell, (list, tuple)) else [cell]) for cell in cells)


@pytest.mark.parametrize("measured", [
    _measured(100), _measured(50), _measured(2), _measured(0), _measured(in_us=False)])
def test_pdf_shows_result_values_and_common_content(measured):
    result, areas, _ = _screen(measured)
    text = _pdf_text({"reapScreening": result, "reapAreas": areas})
    assert "REAP Rural Area Screening" in text
    assert f"{result['label']} - {result['title']}" in text
    assert result["text"] in text
    for expected in ("About REAP (Rural Energy for America Program)", "Current status", "Up to 25% of project cost", "Standalone storage", "Project fit",
                     "Official Reference: USDA Rural Energy for America Program (REAP)"):
        assert expected in text
    for removed in ("measured values", "Shape tested", "preliminary location screen", "can confirm eligibility",
                    "40 needed for funding", "as of December", "grant terms"):
        assert removed not in text


def test_pdf_result_is_bold_text_without_a_coloured_bar():
    from reportlab.platypus import Paragraph

    result, areas, _ = _screen(_measured(0))
    paragraphs = [f for f in _pdf_flowables({"reapScreening": result, "reapAreas": areas}) if isinstance(f, Paragraph)]
    line, text = (next(p for p in paragraphs if p.getPlainText() == wanted) for wanted in (
        "Outside - Rural location criterion: likely met", result["text"]))
    assert line.style.fontName == "AvenirNext-Bold" and line.style.backColor is None
    assert line.style.textColor == text.style.textColor


@pytest.mark.parametrize("measured", [
    _measured(100), _measured(50), _measured(2), _measured(0), _measured(in_us=False)])
def test_pdf_links_the_official_reference_and_keeps_the_grant_terms_on_one_page(measured):
    import base64
    import io

    import pymupdf
    from PIL import Image

    from app.api.v1.endpoints.reports import create_pdf_report
    from app.services.report_request_builder import build_report_request

    result, areas, _ = _screen(measured)
    data = {"reapScreening": result, "reapAreas": areas}
    photo = io.BytesIO()
    Image.new("RGB", (1280, 720)).save(photo, "JPEG")
    screenshot = "data:image/jpeg;base64," + base64.b64encode(photo.getvalue()).decode()
    pdf = create_pdf_report(build_report_request(
        {"project_id": "p", "project_type": "solar", "sections": {"financial_incentives": {"data": data}},
         "screenshots": {"reap-screening": screenshot}},
        "Site", "Madison, TN"))
    pages = list(pymupdf.open(stream=io.BytesIO(pdf)))
    assert reap.REAP_URL in [link.get("uri") for page in pages for link in page.get_links()]
    table_page = next(page.get_text() for page in pages if "Outside cities or towns" in page.get_text())
    for expected in ("REAP Program Overview", "Program Criteria", "Eligibility Details", "Owned or leased from 12 months"):
        assert expected in table_page


def test_pdf_of_a_report_made_before_reap_is_unchanged():
    text = _pdf_text({"opportunityZones": _fc()})
    assert "CDFI Opportunity Zones" in text
    assert "REAP" not in text
