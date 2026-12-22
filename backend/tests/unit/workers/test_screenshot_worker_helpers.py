"""Unit tests for screenshot capture helpers used by workers (no Playwright).

Validates the in-memory HTML shell approach (MAP_CAPTURE_SHELL) introduced in
the report-generation optimisation PR, plus config-preparation helpers.
"""

import json
import os

import pytest

from app.services.screenshot_capture_shell import MAP_CAPTURE_SHELL
from app.services.screenshot_capture_service import (
    EXCLUDED_SECTIONS,
    SCREENSHOT_HEIGHT,
    SCREENSHOT_PARALLEL_PAGES,
    SCREENSHOT_WIDTH,
    SIMPLE_SECTION_KEYS,
    TABBED_SCREENSHOT_KEYS,
    _build_shell_html,
    _config_for_playwright,
    _resolve_tab_screenshot_key,
    _targets_for_section,
)


# ---------------------------------------------------------------------------
# MAP_CAPTURE_SHELL contract (replaces old MAP_CAPTURE_HTML tests)
# ---------------------------------------------------------------------------

class TestMapCaptureShell:
    """Ensure the inline HTML shell has the contract Playwright depends on."""

    def test_shell_contains_mapbox_gl_import(self):
        assert "mapboxgl" in MAP_CAPTURE_SHELL

    def test_shell_contains_apply_capture_config(self):
        assert "applyCaptureConfig" in MAP_CAPTURE_SHELL

    def test_shell_contains_map_ready_flag(self):
        assert "mapReady" in MAP_CAPTURE_SHELL

    def test_shell_has_dimension_placeholders(self):
        assert "{{WIDTH}}" in MAP_CAPTURE_SHELL
        assert "{{HEIGHT}}" in MAP_CAPTURE_SHELL

    def test_shell_has_initial_config_placeholder(self):
        assert "{{INITIAL_CONFIG}}" in MAP_CAPTURE_SHELL

    def test_shell_contains_inset_panel(self):
        assert "inset-panel" in MAP_CAPTURE_SHELL
        assert "inset-map" in MAP_CAPTURE_SHELL

    def test_shell_contains_legend_root(self):
        assert "legend-root" in MAP_CAPTURE_SHELL


# ---------------------------------------------------------------------------
# _build_shell_html
# ---------------------------------------------------------------------------

class TestBuildShellHtml:
    """_build_shell_html inlines config and dimensions into the HTML shell."""

    @pytest.fixture
    def minimal_config(self):
        return {
            "center": [-98.0, 29.0],
            "zoom": 10,
            "layers": [],
            "token": "test-token",
            "style": "mapbox://styles/mapbox/satellite-v9",
        }

    def test_dimensions_are_substituted(self, minimal_config):
        html = _build_shell_html(minimal_config)
        assert str(SCREENSHOT_WIDTH) in html
        assert str(SCREENSHOT_HEIGHT) in html
        assert "{{WIDTH}}" not in html
        assert "{{HEIGHT}}" not in html

    def test_initial_config_is_json_embedded(self, minimal_config):
        html = _build_shell_html(minimal_config)
        assert "{{INITIAL_CONFIG}}" not in html
        assert '"test-token"' in html

    def test_map_ready_contract_preserved(self, minimal_config):
        html = _build_shell_html(minimal_config)
        assert "mapReady" in html
        assert "applyCaptureConfig" in html

    def test_config_roundtrips_through_json(self, minimal_config):
        html = _build_shell_html(minimal_config)
        config_json = json.dumps(minimal_config)
        assert config_json in html


# ---------------------------------------------------------------------------
# _config_for_playwright
# ---------------------------------------------------------------------------

class TestConfigForPlaywright:
    """_config_for_playwright attaches idle timeout keys."""

    def test_adds_idle_timeout(self):
        cfg = {"center": [-98, 29], "zoom": 10}
        result = _config_for_playwright(cfg)
        assert "_idleTimeoutMs" in result
        assert "_insetIdleTimeoutMs" in result

    def test_does_not_mutate_original(self):
        cfg = {"center": [-98, 29], "zoom": 10}
        _config_for_playwright(cfg)
        assert "_idleTimeoutMs" not in cfg

    def test_preserves_original_keys(self):
        cfg = {"center": [-98, 29], "zoom": 10, "layers": []}
        result = _config_for_playwright(cfg)
        assert result["center"] == [-98, 29]
        assert result["zoom"] == 10
        assert result["layers"] == []


# ---------------------------------------------------------------------------
# Dimension constants
# ---------------------------------------------------------------------------

class TestScreenshotDimensions:
    def test_width_is_1280(self):
        assert SCREENSHOT_WIDTH == 1280

    def test_height_is_720(self):
        assert SCREENSHOT_HEIGHT == 720

    def test_parallel_pages_is_at_least_one(self):
        assert SCREENSHOT_PARALLEL_PAGES >= 1


# ---------------------------------------------------------------------------
# _resolve_tab_screenshot_key
# ---------------------------------------------------------------------------

class TestResolveTabScreenshotKey:
    def test_known_tabbed_key(self):
        assert _resolve_tab_screenshot_key("electrical", "distribution") == "distribution"

    def test_soil_survey_tab(self):
        assert _resolve_tab_screenshot_key("soil_survey", "corrosivity") == "corrosivity"

    def test_unknown_tab_returns_none(self):
        assert _resolve_tab_screenshot_key("electrical", "nonexistent-tab") is None

    def test_unknown_section_returns_none(self):
        assert _resolve_tab_screenshot_key("nonexistent-section", "distribution") is None

    def test_fcc_tab(self):
        key = _resolve_tab_screenshot_key("aviation_communication_compliance", "fcc")
        assert key == "fcc"

    @pytest.mark.parametrize(
        "section_id,tab_id,expected",
        [
            ("environmental_due_diligence", "federal-wetlands", "federal-wetlands"),
            ("environmental_due_diligence", "fema", "fema"),
            ("financial_incentives", "low-income", "low-income"),
            ("soil_survey", "hydric", "hydric"),
        ],
    )
    def test_parametrized_tabbed_keys(self, section_id, tab_id, expected):
        assert _resolve_tab_screenshot_key(section_id, tab_id) == expected


# ---------------------------------------------------------------------------
# _targets_for_section
# ---------------------------------------------------------------------------

class TestTargetsForSection:
    def test_excluded_section_returns_empty(self):
        for section in EXCLUDED_SECTIONS:
            assert _targets_for_section({}, section) == []

    def test_simple_section_returns_single_target(self):
        results = {"topography": {"data": {}}}
        targets = _targets_for_section(results, "topography")
        assert len(targets) == 1
        assert targets[0] == ("topography", None, None)

    def test_tabbed_section_returns_all_tabs(self):
        results = {"electrical": {"data": {}}}
        targets = _targets_for_section(results, "electrical")
        tab_ids = [t[1] for t in targets]
        assert "distribution" in tab_ids
        assert "transmission" in tab_ids
        assert "substations" in tab_ids
        assert "service-territory" in tab_ids
        assert all(t[0] == "electrical" for t in targets)

    def test_soil_survey_returns_all_soil_tabs(self):
        results = {"soil_survey": {"data": {}}}
        targets = _targets_for_section(results, "soil_survey")
        tab_ids = [t[1] for t in targets]
        assert "corrosivity" in tab_ids
        assert "ph" in tab_ids
        assert "hydric" in tab_ids

    def test_fcc_redirects_to_aviation(self):
        results = {"aviation_communication_compliance": {"data": {}}, "fcc": {"data": {}}}
        targets = _targets_for_section(results, "fcc")
        assert len(targets) == 1
        assert targets[0] == ("aviation_communication_compliance", "fcc", None)

    def test_fcc_standalone_when_no_aviation(self):
        results = {"fcc": {"data": {}}}
        targets = _targets_for_section(results, "fcc")
        assert len(targets) == 1
        assert targets[0] == ("fcc", None, None)

    def test_skips_state_archaeological_map_when_uncovered(self):
        results = {"environmental_due_diligence": {"data": {
            "archaeological_analysis": {"state_dataset": "unavailable"}
        }}}
        tab_ids = [t[1] for t in _targets_for_section(results, "environmental_due_diligence")]
        assert "archaeological" in tab_ids
        assert "archaeological-state" not in tab_ids

    def test_captures_state_archaeological_map_when_covered(self):
        results = {"environmental_due_diligence": {"data": {
            "archaeological_analysis": {"state_dataset": "covered"}
        }}}
        tab_ids = [t[1] for t in _targets_for_section(results, "environmental_due_diligence")]
        assert "archaeological-state" in tab_ids

    def test_skips_archaeological_maps_with_no_sites_at_that_level(self):
        results = {"environmental_due_diligence": {"data": {
            "archaeological_analysis": {
                "state_dataset": "covered",
                "national_count": 0,
                "state_count": 0,
            }
        }}}
        tab_ids = [t[1] for t in _targets_for_section(results, "environmental_due_diligence")]
        assert "archaeological" not in tab_ids
        assert "archaeological-state" not in tab_ids

    def test_captures_only_the_level_that_has_sites(self):
        results = {"environmental_due_diligence": {"data": {
            "archaeological_analysis": {
                "state_dataset": "covered",
                "national_count": 0,
                "state_count": 3,
            }
        }}}
        tab_ids = [t[1] for t in _targets_for_section(results, "environmental_due_diligence")]
        assert "archaeological" not in tab_ids
        assert "archaeological-state" in tab_ids


# ---------------------------------------------------------------------------
# EXCLUDED_SECTIONS
# ---------------------------------------------------------------------------

class TestExcludedSections:
    """Sections without map layers should be excluded from screenshot capture."""

    @pytest.mark.parametrize(
        "section_id",
        [
            "site_access",
            "system_design_equipment",
            "solar_resource",
            "energy_yield_analysis",
            "electricity-price",
            "interconnection",
            "permitting",
        ],
    )
    def test_section_is_excluded(self, section_id):
        assert section_id in EXCLUDED_SECTIONS

    def test_map_sections_are_not_excluded(self):
        map_sections = [
            "electrical",
            "waterbodies",
            "topography",
            "hurricanes",
            "land_ownership_details",
            "constraint_map_analysis",
        ]
        for section in map_sections:
            assert section not in EXCLUDED_SECTIONS


# ---------------------------------------------------------------------------
# SIMPLE_SECTION_KEYS mapping
# ---------------------------------------------------------------------------

class TestSimpleSectionKeys:
    """Verify backend->frontend screenshot key mapping."""

    def test_water_wells_map_belongs_to_its_own_section(self):
        assert "waterbodies" not in SIMPLE_SECTION_KEYS
        assert [(t, k) for s, t, k in TABBED_SCREENSHOT_KEYS if s == "waterbodies"] == [
            ("nearby-water-body", "nearby-water-body")]
        assert [(t, k) for s, t, k in TABBED_SCREENSHOT_KEYS if s == "water_wells"] == [
            ("water-wells", "water-wells")]

    def test_power_plants_maps_to_kebab_case(self):
        assert SIMPLE_SECTION_KEYS["power_plants"] == "power-plants"

    def test_unknown_section_falls_through(self):
        assert "executive_summary" not in SIMPLE_SECTION_KEYS


# ---------------------------------------------------------------------------
# TABBED_SCREENSHOT_KEYS completeness
# ---------------------------------------------------------------------------

class TestTabbedScreenshotKeys:
    """Ensure tabbed sections have complete tab registrations."""

    def test_electrical_has_four_tabs(self):
        tabs = [t for s, t, _ in TABBED_SCREENSHOT_KEYS if s == "electrical"]
        assert len(tabs) == 4

    def test_env_due_diligence_has_eleven_tabs(self):
        tabs = [t for s, t, _ in TABBED_SCREENSHOT_KEYS if s == "environmental_due_diligence"]
        assert len(tabs) == 11
        assert {"state-species", "mining", "oil-gas-wells"} <= set(tabs)
        assert "water-wells" not in tabs
        assert "land-cover" in tabs
        assert "archaeological-state" in tabs

    def test_soil_survey_has_ten_tabs(self):
        tabs = [t for s, t, _ in TABBED_SCREENSHOT_KEYS if s == "soil_survey"]
        assert len(tabs) == 10

    def test_financial_incentives_captures_combined_and_state_zone_maps(self):
        tabs = [t for s, t, _ in TABBED_SCREENSHOT_KEYS if s == "financial_incentives"]
        assert len(tabs) == 4
        assert "opportunity-zones" in tabs
        assert "state-opportunity-zones" in tabs
        assert _resolve_tab_screenshot_key("financial_incentives", "state-opportunity-zones") == "state-opportunity-zones"
        assert (
            "financial_incentives",
            "state-opportunity-zones",
            None,
        ) in _targets_for_section({"financial_incentives": {"data": {}}}, "financial_incentives")

    def test_no_duplicate_screenshot_keys(self):
        keys = [k for _, _, k in TABBED_SCREENSHOT_KEYS]
        assert len(keys) == len(set(keys)), f"Duplicate keys: {[k for k in keys if keys.count(k) > 1]}"
