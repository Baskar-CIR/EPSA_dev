from types import SimpleNamespace

from reportlab.platypus import CondPageBreak, KeepTogether, Paragraph, Spacer, Table
from reportlab.lib.styles import getSampleStyleSheet

from app.api.v1.endpoints.pdf.pdf_base_processor import keep_subsection_headings_with_content
from app.api.v1.endpoints.pdf.pdf_observations_recommendations_processor import (
    ObservationsRecommendationsProcessor,
    resolve_project_place,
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


def test_financial_summary_uses_recorded_tract_and_does_not_treat_unlikely_as_qualified():
    processor = _processor()
    processor._b = lambda text, color=None: str(text)
    section = SimpleNamespace(
        financialIncentivesData=[
            SimpleNamespace(
                layer_name="Category 1 Eligibility",
                layer_type="Low-Income Community",
                eligibility_criteria="Income-based qualification criteria",
            ),
            SimpleNamespace(
                layer_name="Unlikely to Qualify",
                layer_type="Energy Community",
                eligibility_criteria="Meets IRS Energy Community criteria",
            ),
        ],
        opportunityZonesData={
            "tableData": [{"census_tract": "9604", "county": "Wilcox", "state": "Georgia"}],
        },
    )
    text = processor._build_financial_summary(section)
    assert "qualifies for Category 1 Eligibility" in text
    assert "does not fall under the" in text
    assert "Census Tract 9604" in text
    assert "qualifies for the New Markets Tax Credit" in text


def test_project_place_uses_zone_county_and_state_instead_of_unknown():
    section = SimpleNamespace(
        stateOpportunityZonesData={
            "features": [{"county": "Wilcox", "state": "Georgia", "census_tract": "9604"}],
        },
    )
    county, state = resolve_project_place("Unknown County", "the state", "Wilcox, GA", section)
    assert county == "Wilcox County"
    assert state == "Georgia"
