"""Review v2: land cover wording, species colours, nearest AHJ, opportunity zones, FAA count, observations."""

import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from tests.unit.pdf.helpers import make_state_manager, make_styles, paragraph_blob


def test_land_cover_summary_opens_with_the_dominant_class():
    from app.api.v1.endpoints.environmental import _land_cover_summary

    rows = [SimpleNamespace(class_name="Evergreen Forest", percentage=58.9, acres=379.41),
            SimpleNamespace(class_name="Mixed Forest", percentage=27.1, acres=174.58)]
    text = _land_cover_summary(rows, 643.61)
    assert text.startswith("Based on the USGS Annual National Land Cover Database (2025), the dominant land cover class")
    assert "EPSA classified" not in text and "643.61" not in text


def test_pdf_species_colours_match_the_map_legend():
    from app.services.report_request_builder import _normalize_protected_species_payload
    from app.services.screenshot_section_config import _build_protected_species_legend

    species = [{"properties": {"common_name": n}} for n in ("Monarch butterfly", "Alligator snapping turtle")]
    rows = _normalize_protected_species_payload({"species": species})["protectedSpeciesTableData"]
    legend = {i["label"]: i["color"] for i in _build_protected_species_legend({"species": species})["items"]}
    assert {r["common_name"]: r["color"] for r in rows} == {
        "Monarch butterfly": legend["Monarch butterfly"], "Alligator snapping turtle": legend["Alligator snapping turtle"]}
    assert "#CCCCCC" not in {r["color"] for r in rows}


def test_no_containing_ahj_names_the_nearest_with_its_distance():
    from app.api.v1.endpoints import zoning_details

    nearest = {"name": "Mount Ida", "namelsad": "Mount Ida city", "contains_site": False, "distance_m": 965.6}
    with patch.object(zoning_details, "query_ahj_layer", return_value=None), \
            patch.object(zoning_details, "_nearest_ahj", return_value=nearest):
        ahj = zoning_details.determine_ahj(34.57, -93.64, "Montgomery County")
    assert (ahj["name"], ahj["source"], ahj["distance_miles"]) == ("Mount Ida city", "nearest_ahj", 0.6)

    from app.api.v1.endpoints.pdf.pdf_models import Section
    from app.api.v1.endpoints.pdf.pdf_zoning_processor import ZoningProcessor
    from app.services.report_request_builder import _sanitize_ahj_info

    section = Section(sectionName="zoning", title="Zoning", ahjInfo=_sanitize_ahj_info(ahj))
    text = paragraph_blob(ZoningProcessor(make_state_manager(), make_styles()).process_section(section))
    assert "the nearest AHJ is Mount Ida city, approximately 0.6 miles from the site" in text


def test_opportunity_zones_keep_only_qualified_tracts():
    from app.api.v1.endpoints import geoprocessing

    db = MagicMock()
    db.execute.return_value.scalar.return_value = {"type": "FeatureCollection", "features": []}
    request = SimpleNamespace(geojson={"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {},
        "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 0]]]}}]}, country_code="US")
    with patch.object(geoprocessing, "get_db", return_value=iter([db])), \
            patch("app.services.section_data_source_resolver.section_data_source_resolver.get_table_sync",
                  return_value="public.opportunity_zones"):
        try:
            asyncio.run(geoprocessing.get_opportunity_zones_report(request, current_user=None))
        except Exception:
            pass  # only the SQL matters here
    sql = " ".join(str(c.args[0]) for c in db.execute.call_args_list)
    assert "upper(trim(oz.ia_qualified)) = 'YES'" in sql


def test_state_opportunity_zones_include_only_intersecting_features():
    from app.api.v1.endpoints import geoprocessing

    db = MagicMock()
    db.execute.return_value.scalar.return_value = {"type": "FeatureCollection", "features": []}
    request = SimpleNamespace(geojson={"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {},
        "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 0]]]}}]}, country_code="US")
    with patch.object(geoprocessing, "get_db", return_value=iter([db])), \
            patch.object(geoprocessing.section_data_source_resolver, "get_table_sync",
                         return_value="public.us_s_opportunity_zone"):
        asyncio.run(geoprocessing.get_state_opportunity_zones_report(request, current_user=None))

    sql = " ".join(str(c.args[0]) for c in db.execute.call_args_list)
    assert "ST_Intersects(oz.geom, aoi.geom)" in sql
    assert "ST_DWithin" not in sql
    assert "'project_relationship'" in sql
    assert "'intersects'" in sql
    assert "within_one_mile" not in sql


def test_state_opportunity_zone_pdf_summary_uses_zone_location_not_feature_count():
    from app.api.v1.endpoints.pdf.pdf_financial_incentives_processor import (
        state_opportunity_zone_summary,
    )

    text = state_opportunity_zone_summary([
        {
            "census_tract": "Census Tract 9603",
            "county": "Wilcox",
            "state": "Georgia",
            "project_relationship": "intersects",
        },
        {
            "census_tract": "Census Tract 9604",
            "county": "Wilcox",
            "state": "Georgia",
            "project_relationship": "intersects",
        },
    ])

    assert text == (
        "The project area intersects a designated State Opportunity Zone in "
        "Census Tract 9603, Wilcox County, Georgia; "
        "Census Tract 9604, Wilcox County, Georgia."
    )
    assert "within one mile" not in state_opportunity_zone_summary([])
    assert state_opportunity_zone_summary([
        {"project_relationship": "within_one_mile"},
    ]) == "No State Opportunity Zone designation was identified for the project area."
    assert state_opportunity_zone_summary(
        [],
        error="State Opportunity Zones data could not be loaded.",
    ) == "State Opportunity Zone designation could not be determined for the project area."
    assert state_opportunity_zone_summary(
        [],
        status="not_evaluated",
    ) == "State Opportunity Zone designation could not be determined for the project area."


def test_pdf_missing_state_opportunity_zone_data_is_not_a_negative_finding():
    from app.api.v1.endpoints.pdf.pdf_financial_incentives_processor import (
        STATE_OPPORTUNITY_ZONE_UNDETERMINED,
        state_opportunity_zone_lookup_unevaluated,
    )

    assert state_opportunity_zone_lookup_unevaluated(None) is True
    assert state_opportunity_zone_lookup_unevaluated({}) is True
    assert state_opportunity_zone_lookup_unevaluated({
        "features": [],
        "status": "not_evaluated",
        "error": "State Opportunity Zones data could not be loaded.",
    }) is True
    assert state_opportunity_zone_lookup_unevaluated({
        "features": [],
        "tableData": [],
        "status": "evaluated",
    }) is False
    assert STATE_OPPORTUNITY_ZONE_UNDETERMINED == (
        "State Opportunity Zone designation could not be determined for the project area."
    )


def test_pdf_cdfi_opportunity_zone_conclusion_bolds_the_9604_tract_and_finding():
    from types import SimpleNamespace
    from app.api.v1.endpoints.pdf.pdf_financial_incentives_processor import (
        cdfi_opportunity_zone_conclusion,
    )

    section = SimpleNamespace(
        opportunityZonesData={"tableData": [{"name": "Census Tract 9604"}]},
        financialIncentivesData=[],
    )

    assert cdfi_opportunity_zone_conclusion(section) == (
        "<font name='AvenirNext-Bold'>The subject location falls within "
        "Census Tract 9604 and thus qualifies for the New Markets Tax Credit.</font>"
    )


def test_faa_summary_does_not_count_the_screened_points():
    from app.services import faa_notice_criteria as faa

    structure = {"project_type": "solar", "faa_structure_type": "Power Plant", "height_ft": 20.0,
                 "proposal": "a solar plant on the project area",
                 "points_screened": 24, "points_exceeding": 0, "notice_required": False,
                 "highest_point": {"amsl_ft": 900.0, "label": "P3"}, "site_elev_min_ft": 800, "site_elev_max_ft": 880}
    text = faa.build_notice_criteria_summary({"verdict": "not_required", "structures": [structure]})
    assert "All points of the project boundary were screened" in text and "24" not in text


def test_observations_skip_sections_not_in_the_report():
    from app.api.v1.endpoints.pdf.pdf_models import ReportRequest, Section
    from app.services.ai_report_writer import template_observations

    request = ReportRequest(projectNo="T", projectName="Test Project", location="Montgomery, AR", projectType="solar",
                            format="pdf", sections=[Section(sectionName="zoning", title="Zoning")])
    bullets = template_observations(request)
    text = " ".join(bullets)
    for absent in ("Wind:", "Precipitation:", "Electrical Infrastructure:", "Seismic Hazard:", "National Risk Index:"):
        assert absent not in text
    assert len(bullets) <= 3  # project location, plus zoning
