import re
from types import SimpleNamespace

import pytest
from reportlab.platypus import CondPageBreak, KeepTogether, Paragraph, Spacer, Table
from reportlab.lib.styles import getSampleStyleSheet

from app.api.v1.endpoints.pdf.pdf_base_processor import keep_subsection_headings_with_content
from app.api.v1.endpoints.pdf.pdf_observations_recommendations_processor import (
    ObservationsRecommendationsProcessor,
)


def _processor() -> ObservationsRecommendationsProcessor:
    return ObservationsRecommendationsProcessor(SimpleNamespace(), {})


def test_extract_overall_sentiment_ignores_unknown_placeholder():
    processor = _processor()
    entry = SimpleNamespace(
        overall_sentiment="Unknown",
        sentiment_analysis="Overall Sentiment: Positive\nCoverage is favorable.",
    )
    assert processor._extract_overall_sentiment(entry) == "Positive"


def test_site_access_summary_skips_unnamed_zero_mile_road():
    processor = _processor()
    data = SimpleNamespace(
        nearestRoad={"name": "Unnamed Road", "distance (miles)": 0.0},
        nearestAirport={"name": "Austin-Bergstrom", "distance (miles)": 12.4},
        nearestPort={},
    )
    summary = processor._build_site_access_summary(data)
    assert "Unnamed" not in summary
    assert "0.00" not in summary
    assert "Austin-Bergstrom" in summary


def test_site_access_summary_keeps_port_with_unavailable_travel_time():
    processor = _processor()
    data = SimpleNamespace(
        nearestRoad={"name": "Unnamed Road", "distance (miles)": 0.0},
        nearestAirport={},
        nearestPort={
            "name": "Port of Houston - Turning Basin Terminal",
            "address": "300 East Loop North, Houston, TX, 77029",
            "distance (miles)": 174.0,
            "travelTime": "unavailable",
        },
    )
    summary = processor._build_site_access_summary(data)
    assert "Port of Houston - Turning Basin Terminal" in summary
    assert "174.00" in summary


def test_meteorology_summary_uses_monthly_rainfall_total():
    processor = _processor()
    meteo = SimpleNamespace(
        avg_wind_speed=5,
        avg_temperature=70,
        annual_precipitation=0,
        wind=SimpleNamespace(monthly_max_speed=[], predominant_direction=[]),
        temperature=SimpleNamespace(monthly_max_temp=[], monthly_min_temp=[]),
        precipitation=SimpleNamespace(monthly_rainfall=[0.3, 9.5, 2.2]),
        clearDays=SimpleNamespace(monthly_clear_days=[]),
        seismicHazard=None,
    )
    _wind, precip, *_rest = processor._build_meteorology_summaries(meteo, "solar")
    assert "11.9" in str(precip) or "12" in str(precip)
    assert "0.0" not in str(precip).split("inches")[0]


def test_keep_subsection_headings_with_content_wraps_heading_and_body():
    styles = getSampleStyleSheet()
    heading = Paragraph("6.2 Temperature Patterns", styles["Heading2"])
    heading._bookmark_type = "subsection"
    body = Paragraph("Monthly temperatures remain warm.", styles["Normal"])
    spacer = Spacer(1, 8)
    grouped = keep_subsection_headings_with_content([heading, body, spacer])
    assert isinstance(grouped[0], CondPageBreak)
    assert isinstance(grouped[1], KeepTogether)
    inner = getattr(grouped[1], "_content", None) or getattr(grouped[1], "contents")
    assert heading in list(inner)
    assert body in list(inner)


def test_keep_subsection_headings_leaves_tables_outside_keeptogether():
    styles = getSampleStyleSheet()
    heading = Paragraph("6.2 Temperature Patterns", styles["Heading2"])
    heading._bookmark_type = "subsection"
    body = Paragraph("Monthly temperatures remain warm.", styles["Normal"])
    table = Table([["Metric", "Value"], ["A", "1"]])
    grouped = keep_subsection_headings_with_content([heading, body, table])
    kept = [item for item in grouped if isinstance(item, KeepTogether)]
    assert kept
    inner = getattr(kept[0], "_content", None) or getattr(kept[0], "contents")
    assert table not in list(inner)
    assert table in grouped


def test_financial_summary_uses_qualification_and_census_tracts():
    processor = _processor()
    processor._b = lambda text, color=None: str(text)
    section = SimpleNamespace(
        financialIncentivesData=[
            SimpleNamespace(
                layer_name="Category 1 Eligibility",
                layer_type="Low-Income Community",
                eligibility_criteria="",
            ),
            SimpleNamespace(
                layer_name="Likely Qualifies",
                layer_type="Energy Community",
                eligibility_criteria="Meets IRS Energy Community criteria",
            ),
        ],
        opportunityZonesData={
            "opportunityZones": {
                "features": [
                    {"name": "Census Tract 18.15"},
                    {"name": "Census Tract 17.10"},
                ],
            },
        },
    )
    text = processor._build_financial_summary(section)
    assert "qualifies for Category 1 Eligibility" in text
    assert "does not qualify" not in text
    assert "falls under the" in text
    assert "does not fall under" not in text
    assert "Census Tract 18.15 and Census Tract 17.10" in text
    assert "qualifies for the New Markets Tax Credit" in text
    assert "may open up opportunities" in text
    assert "may not open up opportunities" not in text


EMPTY = {"type": "FeatureCollection", "features": []}


def _bullets(location, sections=None, project=None):
    from app.services.report_request_builder import build_report_request
    from tests.unit.pdf.helpers import make_state_manager, make_styles

    sections = {"financial_incentives": {"data": {"lowIncome": EMPTY}}, **(sections or {})}
    request = build_report_request(
        {"project_id": "p", "project_type": "solar", "sections": sections, "project": project}, "reap_sample", location)
    processor = ObservationsRecommendationsProcessor(make_state_manager(), make_styles())
    processor.process_section(request)
    return [re.sub(r"<[^>]+>", "", b) for b in processor.template_bullets]


def _location_sentence(location, sections=None, project=None):
    return next(b for b in _bullets(location, sections, project) if "is located in" in b)


@pytest.mark.parametrize("status, finding", [
    ("outside", "appears eligible to apply for the REAP program"),
    ("inside", "does not appear eligible to apply for a REAP grant"),
    ("partial", "may be eligible to apply for the REAP program if all project components are placed in the portion outside"),
    ("verify", "eligibility to apply for the REAP program must be verified with USDA Rural Development"),
    ("not_assessed", "eligibility to apply for the REAP program could not be assessed"),
])
def test_reap_result_follows_the_tax_incentives_as_its_own_point(status, finding):
    from app.services.reap_screening import RESULTS, common_content

    reap = {**RESULTS[status], "status": status, "content": common_content()}
    energy = {"features": [{"type": "Feature", "geometry": None, "properties": {"layer_name": "Unlikely Qualifies"}}]}
    data = {"lowIncome": EMPTY, "energyCommunity": energy, "reapScreening": reap}
    tax, point = _bullets("Oldham, KY", {"financial_incentives": {"data": data}})[-2:]
    assert tax.startswith("The financial analysis conducted through the IRS")
    assert point.startswith("The USDA Rural Energy for America Program (REAP) screening reports that ")
    assert finding in point


def test_missing_tax_incentive_data_does_not_contradict_the_reap_point():
    text = _processor()._build_financial_summary(SimpleNamespace(financialIncentivesData=[]))
    assert text == "No tax incentive opportunities were identified for this site."


def test_no_reap_point_for_a_report_made_before_reap():
    assert not [b for b in _bullets("Oldham, KY") if "REAP" in b]


@pytest.mark.parametrize("location, expected", [
    ("Jefferson, MO", "Jefferson County, Missouri."),
    ("Jefferson County, MO", "Jefferson County, Missouri."),
    ("Jefferson, Missouri", "Jefferson County, Missouri."),
    ("San Juan, PR", "San Juan County, PR."),
    # Free text: naming no place is better than naming the wrong one.
    ("Jefferson County, Missouri, United States", "Unknown County, the state."),
    ("123 Main St, Springfield, IL 62701", "Unknown County, the state."),
    ("123 Main St, Springfield", "Unknown County, the state."),
    ("London, UK", "Unknown County, the state."),
    ("-", "Unknown County, the state."),
    ("", "Unknown County, the state."),
])
def test_location_comes_from_the_project_when_only_financial_incentives_is_selected(location, expected):
    assert _location_sentence(location) == f"The project titled reap_sample is located in {expected}"


@pytest.mark.parametrize("location", [
    "Jefferson County, Missouri, United States", "123 Main St, Springfield, IL 62701", "Springfield, IL", "-"])
def test_looked_up_county_and_state_are_used_instead_of_the_location_text(location):
    project = {"name": "reap_sample", "location": location, "county": "Sangamon", "state_code": "IL"}
    assert _location_sentence(location, project=project).endswith("is located in Sangamon County, Illinois.")


def test_site_outside_the_us_is_named_unknown():
    project = {"county": "Unknown County", "state_code": "Unknown State"}
    assert _location_sentence("-", project=project).endswith("is located in Unknown County, Unknown State.")


def test_location_from_report_sections_still_wins_over_the_project_location():
    sections = {
        "executive_summary": {"data": {
            "state_code": "KS", "overview": "", "quick_facts": [], "power_mix": {}, "operational_capacity": {},
            "energy_indicators": [["Demography", "Kansas"]]}},
        "county_sentiment_analysis": {"data": {"county": "Wyandotte", "state": "KS"}},
    }
    assert _location_sentence("Jefferson, MO", sections).endswith("is located in Wyandotte County, Kansas.")
