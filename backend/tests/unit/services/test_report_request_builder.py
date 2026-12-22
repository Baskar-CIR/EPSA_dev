"""Unit tests for report export request builder helpers."""

from app.services.report_request_builder import (
    normalize_empty_strings_to_na,
    scalar_blank_to_na,
    resolve_export_project_type,
    build_report_request,
    _format_us_state_label,
    _normalize_financial_payload,
    _safe_float,
)


def test_normalize_empty_strings_to_na():
    assert normalize_empty_strings_to_na("") == "NA"
    assert normalize_empty_strings_to_na("   ") == "NA"
    assert normalize_empty_strings_to_na("ok") == "ok"
    assert normalize_empty_strings_to_na({"a": "", "b": "x"}) == {"a": "NA", "b": "x"}


def test_scalar_blank_to_na():
    assert scalar_blank_to_na(None) == "NA"
    assert scalar_blank_to_na("  ") == "NA"
    assert scalar_blank_to_na(42) == "42"


def test_format_us_state_label():
    assert _format_us_state_label("new_york") == "New York"
    assert _format_us_state_label("ca") == "CA"
    assert _format_us_state_label(None) == "-"


def test_safe_float_defaults():
    assert _safe_float(None) == 0.0
    assert _safe_float("bad", default=1.5) == 1.5
    assert _safe_float("3.5") == 3.5


def test_resolve_export_project_type_keeps_datacenter_sections():
    assert resolve_export_project_type("solar", {"fiber_optics": {}}) == "datacenter"
    assert resolve_export_project_type(None, {"waterbodies": {}, "existing_datacenters": {}}) == "datacenter"
    assert resolve_export_project_type("datacenter", {"site_access": {}}) == "datacenter"
    assert resolve_export_project_type("bess", {"battery_sizing": {}}) == "bess"


def test_datacenter_sections_map_named_screenshots(monkeypatch):
    monkeypatch.setattr(
        "app.services.report_request_builder._resolve_screenshot_to_base64",
        lambda val: f"data:image/jpeg;base64,{val}",
    )
    request = build_report_request(
        {
            "project_id": "rRN9jjGlbnCzoZyh7Zcc",
            "project_type": "solar",
            "sections": {
                "fiber_optics": {
                    "data": {
                        "total_fiber_locations": 1,
                        "fiber_optics": {"features": [{"properties": {"brand_name": "A"}}]},
                    }
                },
                "waterbodies": {
                    "data": {
                        "total_waterbodies": 1,
                        "search_radius_miles": 2,
                        "waterbodies": {
                            "features": [
                                {
                                    "properties": {
                                        "id3dhp": "WB1",
                                        "featuretypelabel": "Lake",
                                        "distance_from_edge": 0.4,
                                    }
                                }
                            ]
                        },
                    }
                },
                "existing_datacenters": {
                    "data": {
                        "total_datacenters": 1,
                        "search_radius_miles": 10,
                        "datacenters": {"features": [{"properties": {"name": "DC1"}}]},
                    }
                },
            },
            "screenshots": {
                "fiber-optics": "projects/p/fiber.jpg",
                "nearby-water-body": "projects/p/water.jpg",
                "existing-datacenters": "projects/p/dc.jpg",
            },
        },
        "Datacenter Site",
        "TX",
    )
    assert request.projectType == "datacenter"
    by_name = {section.sectionName: section for section in request.sections}
    assert by_name["fiber-optics"].fiberOpticsData["total_fiber_locations"] == 1
    assert by_name["fiber-optics"].fiberOpticsScreenshot.endswith("projects/p/fiber.jpg")
    assert by_name["nearby-water-body"].waterbodiesData["total_waterbodies"] == 1
    assert by_name["nearby-water-body"].waterbodiesScreenshot.endswith("projects/p/water.jpg")
    assert by_name["existing-datacenters"].existingDatacentersData["total_datacenters"] == 1
    assert by_name["existing-datacenters"].existingDatacentersScreenshot.endswith("projects/p/dc.jpg")


def test_pdf_project_type_infers_datacenter_from_section_names():
    from types import SimpleNamespace
    from app.api.v1.endpoints.pdf.pdf_simple_toc_integration import _resolve_pdf_project_type

    request = SimpleNamespace(
        projectType="solar",
        sections=[
            SimpleNamespace(sectionName="fiber-optics"),
            SimpleNamespace(sectionName="nearby-water-body"),
        ],
    )
    assert _resolve_pdf_project_type(request) == "datacenter"


def test_financial_payload_uses_qualification_status_not_county_name():
    payload = _normalize_financial_payload({
        "lowIncome": {
            "type": "FeatureCollection",
            "features": [{
                "properties": {"layer_name": "Category_1_Eligibility_from_20240901_through"},
            }],
        },
        "energyCommunity": {
            "type": "FeatureCollection",
            "features": [{
                "properties": {
                    "name": "Webb",
                    "symbology": "Likely Qualifies",
                    "status": "Likely Qualifies",
                },
            }],
        },
        "opportunityZones": {
            "type": "FeatureCollection",
            "features": [
                {"properties": {"name": "Census Tract 18.15", "layer_name": "CDFI Opportunity Zones"}},
                {"properties": {"name": "Census Tract 17.10", "layer_name": "CDFI Opportunity Zones"}},
            ],
        },
    })
    by_type = {row["layer_type"]: row for row in payload["financialIncentivesData"] if row["layer_type"] != "Opportunity Zones"}
    assert by_type["Low-Income Community"]["layer_name"] == "Category 1 Eligibility"
    assert by_type["Energy Community"]["layer_name"] == "Likely Qualifies"
    assert by_type["Energy Community"]["eligibility_criteria"] == "Meets IRS Energy Community criteria"
    assert "Webb" not in by_type["Energy Community"]["layer_name"]
    tracts = [row["name"] for row in payload["opportunityZonesData"]["tableData"]]
    assert tracts == ["Census Tract 18.15", "Census Tract 17.10"]


def test_financial_payload_preserves_state_opportunity_zones():
    state_rows = [
        {"state": "Georgia", "name": "Example area", "geometry_type": "Polygon"},
        {"state": "North Carolina", "geometry_type": "Point"},
    ]
    payload = _normalize_financial_payload({
        "financialIncentivesData": [],
        "stateOpportunityZonesData": {
            "features": state_rows,
            "tableData": state_rows,
        },
    })

    assert payload["stateOpportunityZonesData"]["features"] == state_rows
    assert payload["stateOpportunityZonesData"]["tableData"] == state_rows
    assert payload["stateOpportunityZonesData"]["status"] == "evaluated"


def test_financial_payload_keeps_successful_empty_state_opportunity_zone_lookup():
    payload = _normalize_financial_payload({
        "stateOpportunityZones": {"type": "FeatureCollection", "features": []},
        "stateOpportunityZonesError": None,
    })

    assert payload["stateOpportunityZonesData"] == {
        "features": [],
        "tableData": [],
        "status": "evaluated",
    }


def test_financial_payload_carries_state_opportunity_zone_lookup_error():
    payload = _normalize_financial_payload({
        "stateOpportunityZones": {"type": "FeatureCollection", "features": []},
        "stateOpportunityZonesError": "State Opportunity Zones data could not be loaded.",
    })

    assert payload["stateOpportunityZonesData"]["status"] == "not_evaluated"
    assert payload["stateOpportunityZonesData"]["error"] == (
        "State Opportunity Zones data could not be loaded."
    )
    assert payload["stateOpportunityZonesData"]["features"] == []


def test_financial_payload_marks_missing_state_opportunity_zones_not_evaluated():
    payload = _normalize_financial_payload({
        "lowIncome": {"type": "FeatureCollection", "features": []},
        "opportunityZones": {"type": "FeatureCollection", "features": []},
    })

    assert payload["stateOpportunityZonesData"]["status"] == "not_evaluated"
    assert "error" not in payload["stateOpportunityZonesData"]


def test_financial_pdf_export_includes_state_opportunity_zone_screenshot(monkeypatch):
    monkeypatch.setattr(
        "app.services.report_request_builder._resolve_screenshot_to_base64",
        lambda value: f"data:image/jpeg;base64,{value}",
    )
    request = build_report_request(
        {
            "project_id": "project-1",
            "project_type": "solar",
            "sections": {
                "financial_incentives": {
                    "data": {
                        "stateOpportunityZones": {
                            "features": [
                                {
                                    "geometry": {"type": "Polygon", "coordinates": []},
                                    "properties": {"state": "Georgia"},
                                }
                            ]
                        }
                    }
                }
            },
            "screenshots": {
                "state-opportunity-zones": "projects/project-1/state-opportunity-zones.jpg",
            },
        },
        "Project",
        "Georgia",
    )

    financial_section = next(
        section for section in request.sections if section.sectionName == "financial-incentives"
    )
    assert financial_section.stateOpportunityZonesScreenshot.endswith(
        "projects/project-1/state-opportunity-zones.jpg"
    )
