"""Hybrid project types: helpers, cache key, PDF request, FAA height, PDF section filter."""

from unittest.mock import patch

from app.services import faa_notice_criteria as faa
from app.services.project_types import (
    has_project_type,
    is_allowed_combination,
    normalize_components,
    project_types,
    project_types_from_doc,
)
from app.services.report_request_builder import build_report_request


def test_project_types_normalizes_components():
    assert project_types("Solar", ["bess", "solar", "wind", "BESS"]) == ["solar", "bess"]
    assert project_types(None) == ["solar"]
    assert project_types_from_doc({"projectType": "datacenter", "projectComponents": ["bess", "solar"]}) == [
        "datacenter", "solar", "bess",
    ]
    assert normalize_components("bess", None) == []
    assert has_project_type(["datacenter", "bess"], "bess")


def test_allowed_combinations():
    assert is_allowed_combination("solar", ["bess"])
    assert is_allowed_combination("datacenter", ["solar", "bess"])
    assert is_allowed_combination("bess", [])
    assert not is_allowed_combination("bess", ["solar"])  # the solar primary owns that hybrid


def test_cache_key_changes_with_project_types():
    from app.api.v1.endpoints.full_report_data import generate_cache_key

    single = generate_cache_key("p", "TX", "h", "solar")
    hybrid = generate_cache_key("p", "TX", "h", "solar+bess")
    assert single != hybrid


def test_cache_key_invalidates_reports_without_state_opportunity_zones():
    from app.api.v1.endpoints.full_report_data import generate_cache_key
    from app.services.cache_service import cache_service

    legacy_key = cache_service.generate_key(
        "full_report", "v6_water_availability_ai_text", "p", "TX", "h", "solar"
    )
    assert generate_cache_key("p", "TX", "h", "solar") != legacy_key


def test_pdf_request_carries_components():
    report_json = {"project_id": "p", "project_type": "datacenter", "project_components": ["solar", "bess"], "sections": {}}
    request = build_report_request(report_json, "Hornett", "Swisher, TX")
    assert request.projectType == "datacenter"
    assert request.projectComponents == ["solar", "bess"]
    assert build_report_request({**report_json, "project_components": []}, "x", "y").projectComponents is None


def test_faa_structure_mapping_follows_cir_method():
    assert {t: (v["label"], v["height_ft"]) for t, v in faa.STRUCTURES.items()} == {
        "solar": ("Solar Panel", 10.0), "bess": ("Power Plant", 20.0), "datacenter": ("Building", 60.0),
    }


def test_pdf_filter_keeps_every_technology_section_for_hybrid():
    from app.api.v1.endpoints.pdf.pdf_simple_toc_integration import _hybrid_section_applies

    assert _hybrid_section_applies("battery_sizing", ["solar", "bess"])
    assert _hybrid_section_applies("energy_yield_analysis", ["solar", "bess"])
    assert not _hybrid_section_applies("energy_yield_analysis", ["datacenter", "bess"])
    assert not _hybrid_section_applies("battery_sizing", ["datacenter", "solar"])
    assert _hybrid_section_applies("existing_datacenters", ["datacenter", "solar"])
