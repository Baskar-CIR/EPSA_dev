"""Integration tests for the screenshot capture pipeline (mocked browser).

Tests config -> capture orchestration: _targets_for_section routing,
_claim/_release_screenshot_key concurrency guards, _capture_target_with_page
dispatch logic, and full pipeline section-key alignment.

All Playwright is mocked — no real browser is launched.
"""

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.services.screenshot_capture_service import (
    EXCLUDED_SECTIONS,
    SIMPLE_SECTION_KEYS,
    TABBED_SCREENSHOT_KEYS,
    _claim_screenshot_key,
    _release_screenshot_key,
    _resolve_tab_screenshot_key,
    _targets_for_section,
)


# ---------------------------------------------------------------------------
# Shared fixtures
# ---------------------------------------------------------------------------

@pytest.fixture
def sample_geojson():
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [[-98.5, 29.0], [-98.0, 29.0], [-98.0, 29.5], [-98.5, 29.5], [-98.5, 29.0]]
                    ],
                },
                "properties": {"isProjectArea": True},
            }
        ],
    }


@pytest.fixture
def results_with_sections():
    """Minimal results dict mimicking report data for multiple sections."""
    return {
        "electrical": {"data": {"distribution_1mi": {"type": "FeatureCollection", "features": []}}},
        "waterbodies": {"data": {"waterbodies": {"type": "FeatureCollection", "features": []}}},
        "topography": {"data": {}},
        "power_plants": {"data": {}},
        "hurricanes": {"data": {"storms": []}},
        "site_access": {"data": {}},
        "land_ownership_details": {"data": {}},
    }


# ---------------------------------------------------------------------------
# _claim_screenshot_key / _release_screenshot_key
# ---------------------------------------------------------------------------

class TestClaimRelease:
    """Concurrency guards for screenshot key deduplication."""

    @pytest.mark.asyncio
    async def test_claim_succeeds_on_first_call(self):
        screenshots = {}
        in_flight = set()
        lock = asyncio.Lock()
        claimed = await _claim_screenshot_key("test-key", screenshots, in_flight, lock)
        assert claimed is True
        assert "test-key" in in_flight

    @pytest.mark.asyncio
    async def test_claim_fails_if_already_captured(self):
        screenshots = {"test-key": "/path/to/screenshot.jpg"}
        in_flight = set()
        lock = asyncio.Lock()
        claimed = await _claim_screenshot_key("test-key", screenshots, in_flight, lock)
        assert claimed is False

    @pytest.mark.asyncio
    async def test_claim_fails_if_in_flight(self):
        screenshots = {}
        in_flight = {"test-key"}
        lock = asyncio.Lock()
        claimed = await _claim_screenshot_key("test-key", screenshots, in_flight, lock)
        assert claimed is False

    @pytest.mark.asyncio
    async def test_release_removes_from_in_flight(self):
        in_flight = {"test-key"}
        lock = asyncio.Lock()
        await _release_screenshot_key("test-key", in_flight, lock)
        assert "test-key" not in in_flight

    @pytest.mark.asyncio
    async def test_release_is_idempotent(self):
        in_flight = set()
        lock = asyncio.Lock()
        await _release_screenshot_key("test-key", in_flight, lock)
        assert "test-key" not in in_flight

    @pytest.mark.asyncio
    async def test_concurrent_claims_only_one_wins(self):
        screenshots = {}
        in_flight = set()
        lock = asyncio.Lock()

        results = await asyncio.gather(
            _claim_screenshot_key("key-a", screenshots, in_flight, lock),
            _claim_screenshot_key("key-a", screenshots, in_flight, lock),
        )
        assert results.count(True) == 1
        assert results.count(False) == 1

    @pytest.mark.asyncio
    async def test_different_keys_both_claim(self):
        screenshots = {}
        in_flight = set()
        lock = asyncio.Lock()

        r1 = await _claim_screenshot_key("key-a", screenshots, in_flight, lock)
        r2 = await _claim_screenshot_key("key-b", screenshots, in_flight, lock)
        assert r1 is True
        assert r2 is True
        assert in_flight == {"key-a", "key-b"}


# ---------------------------------------------------------------------------
# _targets_for_section: pipeline routing
# ---------------------------------------------------------------------------

class TestTargetsForSectionPipeline:
    """Ensure the target generator routes sections correctly for the worker queue."""

    def test_all_excluded_sections_return_empty(self, results_with_sections):
        for section in EXCLUDED_SECTIONS:
            targets = _targets_for_section(results_with_sections, section)
            assert targets == [], f"Expected empty targets for excluded section {section}"

    def test_simple_section_produces_single_target(self, results_with_sections):
        targets = _targets_for_section(results_with_sections, "power_plants")
        assert len(targets) == 1
        section_id, tab_id, parcel_number = targets[0]
        assert section_id == "power_plants"
        assert tab_id is None
        assert parcel_number is None

    def test_tabbed_section_produces_all_tabs(self, results_with_sections):
        targets = _targets_for_section(results_with_sections, "electrical")
        expected_tabs = {t for s, t, _ in TABBED_SCREENSHOT_KEYS if s == "electrical"}
        actual_tabs = {tab for _, tab, _ in targets}
        # No BESS lines within a mile: nothing for the BESS map to draw.
        assert actual_tabs == expected_tabs - {"distribution-bess"}

    def test_bess_map_needs_bess_project_and_lines(self, results_with_sections):
        line = {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[-98.4, 29.1], [-98.3, 29.2]]}, "properties": {}}
        results_with_sections["electrical"]["data"]["bess_distribution_1mi"] = {
            "type": "FeatureCollection", "features": [line],
        }

        def tabs(types):
            return {tab for _, tab, _ in _targets_for_section(results_with_sections, "electrical", types)}

        assert "distribution-bess" in tabs(["solar", "bess"])
        assert "distribution-bess" not in tabs(["solar"])
        assert "distribution-bess" not in tabs(["datacenter"])

    def test_environmental_tabs_match_registration(self, results_with_sections):
        results_with_sections["environmental_due_diligence"] = {"data": {}}
        targets = _targets_for_section(results_with_sections, "environmental_due_diligence")
        registered = [t for s, t, _ in TABBED_SCREENSHOT_KEYS if s == "environmental_due_diligence"]
        actual = [tab for _, tab, _ in targets]
        # State archaeology and the DDR dataset tabs need data before they are captured.
        assert set(actual) == set(registered) - {
            "archaeological-state", "state-species", "mining", "oil-gas-wells",
        }

    def test_water_wells_section_captures_its_map_only_with_data(self, results_with_sections):
        # Water Wells is its own section; Nearby Water Body keeps only its own map.
        assert [tab for _, tab, _ in _targets_for_section(results_with_sections, "waterbodies")] == ["nearby-water-body"]
        # Covered but nothing found: no map (a ring alone says nothing).
        results_with_sections["water_wells"] = {"data": {"water_wells_analysis": {
            "datasets": [{"status": "covered", "features": []}]
        }}}
        assert _targets_for_section(results_with_sections, "water_wells") == []
        results_with_sections["water_wells"]["data"]["water_wells_analysis"] = {
            "datasets": [{"status": "covered", "features": [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [-100.4, 31.4]}, "properties": {}}]}]
        }
        tabs = [tab for _, tab, _ in _targets_for_section(results_with_sections, "water_wells")]
        assert tabs == ["water-wells"]

    def test_soil_survey_tabs_match_registration(self, results_with_sections):
        results_with_sections["soil_survey"] = {"data": {}}
        targets = _targets_for_section(results_with_sections, "soil_survey")
        registered = [t for s, t, _ in TABBED_SCREENSHOT_KEYS if s == "soil_survey"]
        actual = [tab for _, tab, _ in targets]
        assert set(actual) == set(registered)

    def test_fcc_redirect_to_aviation_tab(self, results_with_sections):
        results_with_sections["aviation_communication_compliance"] = {"data": {}}
        results_with_sections["fcc"] = {"data": {}}
        targets = _targets_for_section(results_with_sections, "fcc")
        assert len(targets) == 1
        assert targets[0] == ("aviation_communication_compliance", "fcc", None)

    def test_fcc_standalone_without_aviation(self):
        results = {"fcc": {"data": {}}}
        targets = _targets_for_section(results, "fcc")
        assert len(targets) == 1
        assert targets[0] == ("fcc", None, None)

    def test_land_ownership_produces_overview_plus_per_parcel(self):
        results = {"land_ownership_details": {"data": {"parcels": [{}, {}, {}]}}}
        targets = _targets_for_section(results, "land_ownership_details")
        # 1 overview (parcel_number None) + 1 per parcel
        assert targets[0] == ("land_ownership_details", None, None)
        parcel_numbers = [pn for _, _, pn in targets if pn is not None]
        assert parcel_numbers == [1, 2, 3]

    def test_total_targets_for_full_report(self, results_with_sections, sample_geojson):
        """A report with all sections should produce a predictable number of targets."""
        all_section_ids = set(SIMPLE_SECTION_KEYS.keys()) | {t[0] for t in TABBED_SCREENSHOT_KEYS}
        results = {s: {"data": {}} for s in all_section_ids}
        total_targets = []
        for section_id in results:
            total_targets.extend(_targets_for_section(results, section_id))
        assert len(total_targets) > 0
        simple_count = sum(1 for _, tab, _ in total_targets if tab is None)
        tabbed_count = sum(1 for _, tab, _ in total_targets if tab is not None)
        assert tabbed_count > simple_count, "Tabbed sections should outnumber simple ones"


# ---------------------------------------------------------------------------
# Pipeline: config list length and section key alignment
# ---------------------------------------------------------------------------

class TestConfigPipelineAlignment:
    """From issue #05: given map config from fixtures, capture config list length
    and section keys align (mock Playwright)."""

    def test_simple_section_key_mapping_is_consistent(self):
        for section_id, screenshot_key in SIMPLE_SECTION_KEYS.items():
            assert section_id not in EXCLUDED_SECTIONS, (
                f"{section_id} is in both SIMPLE_SECTION_KEYS and EXCLUDED_SECTIONS"
            )
            assert isinstance(screenshot_key, str) and len(screenshot_key) > 0

    def test_tabbed_section_keys_are_not_excluded(self):
        tabbed_sections = {t[0] for t in TABBED_SCREENSHOT_KEYS}
        for section_id in tabbed_sections:
            assert section_id not in EXCLUDED_SECTIONS, (
                f"{section_id} is in both TABBED_SCREENSHOT_KEYS and EXCLUDED_SECTIONS"
            )

    def test_resolve_tab_key_matches_registration(self):
        for section_id, tab_id, expected_key in TABBED_SCREENSHOT_KEYS:
            resolved = _resolve_tab_screenshot_key(section_id, tab_id)
            assert resolved == expected_key, (
                f"Mismatch for {section_id}/{tab_id}: {resolved} != {expected_key}"
            )

    def test_targets_keys_cover_all_simple_sections(self):
        all_simple = set(SIMPLE_SECTION_KEYS.keys())
        results = {s: {"data": {}} for s in all_simple}
        captured_keys = set()
        for section_id in all_simple:
            for target_section, target_tab, _parcel in _targets_for_section(results, section_id):
                if target_tab is None:
                    captured_keys.add(SIMPLE_SECTION_KEYS.get(target_section, target_section))
        assert captured_keys == set(SIMPLE_SECTION_KEYS.values())

    def test_targets_keys_cover_all_tabbed_sections(self):
        tabbed_sections = {t[0] for t in TABBED_SCREENSHOT_KEYS}
        results = {s: {"data": {}} for s in tabbed_sections}
        results["electrical"]["data"]["bess_distribution_1mi"] = {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[-98.4, 29.1], [-98.3, 29.2]]}, "properties": {}}
        ]}
        results["environmental_due_diligence"] = {
            "data": {"archaeological_analysis": {"state_dataset": "covered"}}
        }
        covered = {"datasets": [{"status": "covered", "features": [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [-100.4, 31.4]}, "properties": {}}]}]}
        results["environmental_due_diligence"]["data"].update({
            "state_species_analysis": covered,
            "mining_analysis": covered,
            "oil_gas_wells_analysis": covered,
        })
        results["water_wells"] = {"data": {"water_wells_analysis": covered}}
        results["aviation_communication_compliance"]["data"]["notice_criteria"] = {
            "screened_points": [{"label": "P1", "lat": 34.57, "lon": -93.64, "exceeds": False}]}
        results["meteorology_assessment"] = {
            # A data center + solar hybrid: two Risk Categories, two wind maps.
            "data": {"meteorologyData": {"windZone": {
                "basic_wind_speed_mph": 129, "risk_category": "IV",
                "categories": [{"risk_category": "IV"}, {"risk_category": "II"}],
            }}}
        }
        captured_keys = set()
        for section_id in tabbed_sections:
            for target_section, target_tab, _parcel in _targets_for_section(results, section_id):
                if target_tab is not None:
                    key = _resolve_tab_screenshot_key(target_section, target_tab)
                    if key:
                        captured_keys.add(key)
        expected_keys = {k for _, _, k in TABBED_SCREENSHOT_KEYS}
        assert captured_keys == expected_keys


# ---------------------------------------------------------------------------
# Screenshot capture service: config -> capture (mocked Playwright)
# ---------------------------------------------------------------------------

class TestCaptureTargetWithPageMocked:
    """Test _capture_target_with_page dispatch logic without a real browser."""

    @pytest.fixture
    def mock_page(self):
        page = AsyncMock()
        page.screenshot = AsyncMock(return_value=b"\x89PNG-fake-image-data")
        page.set_content = AsyncMock()
        page.evaluate = AsyncMock(return_value=True)
        page.wait_for_function = AsyncMock()
        page._epsa_shell_loaded = False
        return page

    @pytest.fixture
    def capture_state(self):
        return {
            "screenshots": {},
            "stats": {"captured": 0, "failed": 0},
            "in_flight": set(),
            "key_lock": asyncio.Lock(),
        }

    @pytest.mark.asyncio
    async def test_excluded_section_skips_capture(self, mock_page, sample_geojson, capture_state):
        from app.services.screenshot_capture_service import _capture_target_with_page

        for section in list(EXCLUDED_SECTIONS)[:2]:
            with patch("app.services.screenshot_capture_service._upload_screenshot_bytes", new_callable=AsyncMock):
                await _capture_target_with_page(
                    mock_page, sample_geojson, {section: {"data": {}}},
                    section, None, "token", "style", "proj", "job",
                    capture_state["screenshots"], capture_state["stats"],
                    capture_state["in_flight"], capture_state["key_lock"],
                )
        assert capture_state["stats"]["captured"] == 0

    @pytest.mark.asyncio
    async def test_simple_section_calls_screenshot(self, mock_page, sample_geojson, capture_state):
        from app.services.screenshot_capture_service import _capture_target_with_page

        with patch("app.services.screenshot_capture_service._upload_screenshot_bytes", new_callable=AsyncMock) as mock_upload:
            await _capture_target_with_page(
                mock_page, sample_geojson,
                {"power_plants": {"data": {}}},
                "power_plants", None, "token", "style", "proj", "job",
                capture_state["screenshots"], capture_state["stats"],
                capture_state["in_flight"], capture_state["key_lock"],
            )
            mock_upload.assert_called_once()
            call_args = mock_upload.call_args
            assert call_args[0][0] == "power-plants"

    @pytest.mark.asyncio
    async def test_tabbed_section_calls_screenshot_with_tab_key(self, mock_page, sample_geojson, capture_state):
        from app.services.screenshot_capture_service import _capture_target_with_page

        with patch("app.services.screenshot_capture_service._upload_screenshot_bytes", new_callable=AsyncMock) as mock_upload:
            await _capture_target_with_page(
                mock_page, sample_geojson,
                {"electrical": {"data": {}}},
                "electrical", "distribution", "token", "style", "proj", "job",
                capture_state["screenshots"], capture_state["stats"],
                capture_state["in_flight"], capture_state["key_lock"],
            )
            mock_upload.assert_called_once()
            call_args = mock_upload.call_args
            assert call_args[0][0] == "distribution"

    @pytest.mark.asyncio
    async def test_duplicate_key_skipped(self, mock_page, sample_geojson, capture_state):
        from app.services.screenshot_capture_service import _capture_target_with_page

        capture_state["screenshots"]["power-plants"] = "/already/captured.jpg"
        with patch("app.services.screenshot_capture_service._upload_screenshot_bytes", new_callable=AsyncMock) as mock_upload:
            await _capture_target_with_page(
                mock_page, sample_geojson,
                {"power_plants": {"data": {}}},
                "power_plants", None, "token", "style", "proj", "job",
                capture_state["screenshots"], capture_state["stats"],
                capture_state["in_flight"], capture_state["key_lock"],
            )
            mock_upload.assert_not_called()

    @pytest.mark.asyncio
    async def test_zoning_uses_api_flow(self, mock_page, sample_geojson, capture_state):
        from app.services.screenshot_capture_service import _capture_target_with_page

        with (
            patch("app.services.screenshot_capture_service._capture_zoning_screenshot_via_api", return_value=b"png-data") as mock_zoning,
            patch("app.services.screenshot_capture_service._upload_screenshot_bytes", new_callable=AsyncMock) as mock_upload,
        ):
            await _capture_target_with_page(
                mock_page, sample_geojson,
                {"zoning": {"data": {}}},
                "zoning", None, "token", "style", "proj", "job",
                capture_state["screenshots"], capture_state["stats"],
                capture_state["in_flight"], capture_state["key_lock"],
            )
            mock_zoning.assert_called_once()
            mock_upload.assert_called_once()
            assert mock_upload.call_args[1].get("fmt") == "png" or mock_upload.call_args[0][0] == "zoning"

    @pytest.mark.asyncio
    async def test_missing_section_data_skips(self, mock_page, sample_geojson, capture_state):
        from app.services.screenshot_capture_service import _capture_target_with_page

        with patch("app.services.screenshot_capture_service._upload_screenshot_bytes", new_callable=AsyncMock) as mock_upload:
            await _capture_target_with_page(
                mock_page, sample_geojson,
                {},
                "topography", None, "token", "style", "proj", "job",
                capture_state["screenshots"], capture_state["stats"],
                capture_state["in_flight"], capture_state["key_lock"],
            )
            mock_upload.assert_not_called()


# ---------------------------------------------------------------------------
# Upload screenshot bytes
# ---------------------------------------------------------------------------

class TestUploadScreenshotBytes:
    @pytest.mark.asyncio
    async def test_upload_success_updates_counters(self):
        from app.services.screenshot_capture_service import _upload_screenshot_bytes

        screenshots = {}
        stats = {"captured": 0, "failed": 0}
        mock_storage = MagicMock()
        mock_storage.upload_screenshot.return_value = "/screenshots/test-key.jpg"
        with patch("app.services.storage_service.storage_service", mock_storage):
            await _upload_screenshot_bytes(
                "test-key", b"image-bytes", "proj", "job", screenshots, stats
            )
        assert screenshots["test-key"] == "/screenshots/test-key.jpg"
        assert stats["captured"] == 1

    @pytest.mark.asyncio
    async def test_upload_failure_increments_failed(self):
        from app.services.screenshot_capture_service import _upload_screenshot_bytes

        screenshots = {}
        stats = {"captured": 0, "failed": 0}
        mock_storage = MagicMock()
        mock_storage.upload_screenshot.side_effect = Exception("S3 failure")
        with patch("app.services.storage_service.storage_service", mock_storage):
            await _upload_screenshot_bytes(
                "test-key", b"image-bytes", "proj", "job", screenshots, stats
            )
        assert "test-key" not in screenshots
        assert stats["failed"] == 1
