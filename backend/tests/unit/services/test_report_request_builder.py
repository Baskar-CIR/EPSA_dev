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


def _financial_section(request):
    return next(s for s in request.sections if s.sectionName == "financial-incentives")


def test_financial_incentives_carry_state_incentives_for_the_project_technologies():
    state_incentives = {
        "state_code": "SC",
        "state_name": "South Carolina",
        "technologies": ["solar", "bess"],
        "programs": {
            "solar": [{"name": "Santee Cooper Rebate", "incentive_type": "Rebate Program"}],
            "bess": [],
            "wind": [{"name": "ignored"}],
        },
    }
    request = build_report_request(
        {
            "project_type": "solar",
            "sections": {
                "financial_incentives": {
                    "data": {
                        "lowIncome": {"features": []},
                        "energyCommunity": {"features": []},
                        "opportunityZones": {"features": []},
                        "stateIncentives": state_incentives,
                    }
                }
            },
        },
        "Demo",
        "SC",
        "pdf",
    )
    data = _financial_section(request).stateIncentivesData
    assert data["state_name"] == "South Carolina"
    assert data["technologies"] == ["solar", "bess"]
    assert data["programs"] == {"solar": [{"name": "Santee Cooper Rebate", "incentive_type": "Rebate Program"}],
                                "bess": []}


def test_financial_incentives_without_state_incentives_leave_them_out():
    for state_incentives in (None, {"technologies": [], "programs": {}, "message": "No state incentives"}):
        request = build_report_request(
            {"project_type": "datacenter",
             "sections": {"financial_incentives": {"data": {"lowIncome": {"features": []},
                                                            "stateIncentives": state_incentives}}}},
            "Demo", "SC", "pdf",
        )
        assert _financial_section(request).stateIncentivesData is None


def test_state_incentives_screenshot_is_attached_only_with_state_incentives(monkeypatch):
    monkeypatch.setattr(
        "app.services.report_request_builder._resolve_screenshot_to_base64",
        lambda val: f"data:image/jpeg;base64,{val}",
    )
    si = {"state_name": "Colorado", "technologies": ["solar"], "programs": {"solar": []}}

    def build(data):
        return _financial_section(build_report_request(
            {"project_type": "solar", "sections": {"financial_incentives": {"data": data}},
             "screenshots": {"state-incentives": "projects/p/si.jpg"}},
            "Demo", "CO", "pdf",
        ))

    assert build({"lowIncome": {"features": []}, "stateIncentives": si}).stateIncentivesScreenshot == (
        "data:image/jpeg;base64,projects/p/si.jpg"
    )
    assert build({"lowIncome": {"features": []}}).stateIncentivesScreenshot is None
