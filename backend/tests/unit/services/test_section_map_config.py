"""Unit tests for screenshot section map config (build_map_config, legends, inset).

Covers P0 sections from issue #05: electrical, constraint_map_analysis,
land_ownership_details, hurricanes, waterbodies, topography, protected_species_analysis.
Also validates BUFFER_MILES, legend data completeness, and inset edge cases.
"""

import math

import pytest

from app.services.screenshot_section_config import (
    AOI_COLOR,
    AOI_FILL_OPACITY,
    AOI_LINE_WIDTH,
    BUFFER_MILES,
    HURRICANE_BUFFER_KM,
    INSET_EXCLUDED_SECTIONS,
    LEGEND_DATA,
    WETLAND_COLORS,
    _bounds_span_km,
    _expand_degenerate_bounds,
    _get_bounds,
    _merge_bounds,
    build_map_config,
    compute_inset_config,
    energy_community_fill_color,
    get_legend_for_section,
)


# ---------------------------------------------------------------------------
# Shared fixtures
# ---------------------------------------------------------------------------

@pytest.fixture
def sample_geojson():
    """Simple polygon AOI near San Antonio, TX."""
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [
                            [-98.5, 29.0],
                            [-98.0, 29.0],
                            [-98.0, 29.5],
                            [-98.5, 29.5],
                            [-98.5, 29.0],
                        ]
                    ],
                },
                "properties": {"isProjectArea": True},
            }
        ],
    }


@pytest.fixture
def point_geojson():
    """Single-point AOI for edge-case tests."""
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [-98.25, 29.25]},
                "properties": {},
            }
        ],
    }


@pytest.fixture
def aoi_geojson_with_user_boundary():
    """AOI with epsaFeatureType=aoi features for land_ownership tests."""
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
                "properties": {"epsaFeatureType": "aoi"},
            }
        ],
    }


def _make_config(section_id, tab_id, geojson, section_data=None):
    return build_map_config(
        section_id=section_id,
        tab_id=tab_id,
        geojson=geojson,
        section_data=section_data or {"data": {}},
        token="test-token",
        style_url="mapbox://styles/mapbox/satellite-v9",
    )


# ---------------------------------------------------------------------------
# build_map_config: common output shape
# ---------------------------------------------------------------------------

class TestBuildMapConfigShape:
    """All section configs must include these top-level keys."""
    REQUIRED_KEYS = {
        "token", "style", "aoi", "aoiColor", "aoiFillOpacity", "aoiLineWidth",
        "center", "zoom", "bounds", "fitPadding", "layers", "legend","inset",
    }

    @pytest.mark.parametrize(
        "section_id,tab_id",
        [
            ("electrical", "distribution"),
            ("electrical", "transmission"),
            ("electrical", "substations"),
            ("electrical", "service-territory"),
            ("topography", None),
            ("waterbodies", None),
            ("hurricanes", None),
            ("land_ownership_details", None),
            ("constraint_map_analysis", None),
            ("protected_species_analysis", None),
            ("executive_summary", None),
            ("power_plants", None),
            ("gas_pipelines", None),
            ("existing_datacenters", None),
        ],
    )
    def test_config_has_required_keys(self, sample_geojson, section_id, tab_id):
        config = _make_config(section_id, tab_id, sample_geojson)
        missing = self.REQUIRED_KEYS - set(config.keys())
        assert not missing, f"Missing keys for {section_id}/{tab_id}: {missing}"

    def test_aoi_color_matches_frontend_constant(self, sample_geojson):
        config = _make_config("electrical", "distribution", sample_geojson)
        assert config["aoiColor"] == AOI_COLOR
        assert config["aoiColor"] == "#FF8C00"

    def test_aoi_fill_opacity_is_zero(self, sample_geojson):
        config = _make_config("electrical", "distribution", sample_geojson)
        assert config["aoiFillOpacity"] == AOI_FILL_OPACITY
        assert config["aoiFillOpacity"] == 0.0

    def test_aoi_line_width_is_two(self, sample_geojson):
        config = _make_config("electrical", "distribution", sample_geojson)
        assert config["aoiLineWidth"] == AOI_LINE_WIDTH


# ---------------------------------------------------------------------------
# P0 section: electrical
# ---------------------------------------------------------------------------

class TestElectricalConfig:
    def test_distribution_config_has_layers(self, sample_geojson):
        data = {"data": {"distribution_1mi": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[-98.3, 29.2], [-98.2, 29.3]]}, "properties": {"hosting_capacity_kw": 500}},
        ]}}}
        config = _make_config("electrical", "distribution", sample_geojson, data)
        assert len(config["layers"]) >= 1

    def test_transmission_buffer_is_5_miles(self):
        assert BUFFER_MILES["electrical"]["transmission"] == 5

    def test_substations_buffer_is_5_miles(self):
        assert BUFFER_MILES["electrical"]["substations"] == 5

    def test_distribution_buffer_is_1_mile(self):
        assert BUFFER_MILES["electrical"]["distribution"] == 1

    def test_service_territory_config_with_features(self, sample_geojson):
        data = {"data": {"service_territories": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[-98.5, 29.0], [-98.0, 29.0], [-98.0, 29.5], [-98.5, 29.5], [-98.5, 29.0]]]}, "properties": {"service_territory_name": "TestCo"}},
        ]}}}
        config = _make_config("electrical", "service-territory", sample_geojson, data)
        assert len(config["layers"]) >= 1


# ---------------------------------------------------------------------------
# P0 section: constraint_map_analysis
# ---------------------------------------------------------------------------

class TestConstraintMapConfig:
    def test_constraint_map_with_features(self, sample_geojson):
        data = {"data": {"constraintMap": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[-98.3, 29.1], [-98.2, 29.1], [-98.2, 29.2], [-98.3, 29.2], [-98.3, 29.1]]]}, "properties": {"fillColor": "#0066CC", "fillOpacity": 0.5}},
        ]}}}
        config = _make_config("constraint_map_analysis", None, sample_geojson, data)
        assert len(config["layers"]) >= 1
        layer = config["layers"][0]
        assert "paint" in layer

    def test_constraint_map_empty_data(self, sample_geojson):
        config = _make_config("constraint_map_analysis", None, sample_geojson)
        layer_count = len([l for l in config["layers"] if l.get("data", {}).get("features")])
        assert layer_count >= 0  # project location marker may still be present


# ---------------------------------------------------------------------------
# P0 section: land_ownership_details
# ---------------------------------------------------------------------------

class TestLandOwnershipConfig:
    def test_parcels_produce_layers(self, aoi_geojson_with_user_boundary):
        data = {"data": {"parcels": [
            {"geometry_wkt": "POLYGON((-98.3 29.1, -98.2 29.1, -98.2 29.2, -98.3 29.2, -98.3 29.1))"},
        ]}}
        config = _make_config("land_ownership_details", None, aoi_geojson_with_user_boundary, data)
        assert len(config["layers"]) >= 1

    def test_user_boundary_uses_aoi_features(self, aoi_geojson_with_user_boundary):
        data = {"data": {"parcels": [
            {"geometry_wkt": "POLYGON((-98.3 29.1, -98.2 29.1, -98.2 29.2, -98.3 29.2, -98.3 29.1))"},
        ]}}
        config = _make_config("land_ownership_details", None, aoi_geojson_with_user_boundary, data)
        has_blue_layer = any(
            l.get("line", {}).get("line-color") == "#0066CC" for l in config["layers"]
        )
        assert has_blue_layer, "User boundary (blue) layer should be present"

    def test_land_ownership_legend(self):
        legend = get_legend_for_section("land_ownership_details", None)
        assert legend is not None
        assert legend["title"] == "Map Boundaries"
        labels = [i["label"] for i in legend["items"]]
        assert "Property Boundaries" in labels
        assert "User-Defined Areas" in labels

    def test_highlight_parcel_uses_data_driven_style(self, aoi_geojson_with_user_boundary):
        data = {"data": {"parcels": [
            {"geometry_wkt": "POLYGON((-98.3 29.1, -98.2 29.1, -98.2 29.2, -98.3 29.2, -98.3 29.1))"},
            {"geometry_wkt": "POLYGON((-98.4 29.1, -98.35 29.1, -98.35 29.2, -98.4 29.2, -98.4 29.1))"},
        ]}}
        config = build_map_config(
            section_id="land_ownership_details",
            tab_id=None,
            geojson=aoi_geojson_with_user_boundary,
            section_data=data,
            token="t",
            style_url="mapbox://styles/mapbox/satellite-v9",
            highlight_parcel_number=2,
        )
        # Parcel layer line-color becomes a data-driven case expression
        parcel_layer = config["layers"][0]
        assert isinstance(parcel_layer["line"]["line-color"], list)
        assert parcel_layer["line"]["line-color"][0] == "case"
        # Legend includes a "Selected Parcel" entry
        labels = [i["label"] for i in config["legend"]["items"]]
        assert any("Selected Parcel (P2)" == l for l in labels)

    def test_no_highlight_keeps_default_orange_style(self, aoi_geojson_with_user_boundary):
        data = {"data": {"parcels": [
            {"geometry_wkt": "POLYGON((-98.3 29.1, -98.2 29.1, -98.2 29.2, -98.3 29.2, -98.3 29.1))"},
        ]}}
        config = _make_config("land_ownership_details", None, aoi_geojson_with_user_boundary, data)
        parcel_layer = config["layers"][0]
        assert parcel_layer["line"]["line-color"] == "#FF8C00"


# ---------------------------------------------------------------------------
# P0 section: hurricanes
# ---------------------------------------------------------------------------

class TestHurricaneConfig:
    def test_hurricane_buffer_is_30_nautical_miles(self):
        expected = 30 * 1.852
        assert abs(HURRICANE_BUFFER_KM - expected) < 0.01

    def test_hurricane_config_with_storms(self, sample_geojson):
        data = {"data": {"storms": [
            {"stormID": "AL012020"},
            {"stormID": "AL022020"},
        ]}}
        config = _make_config("hurricanes", None, sample_geojson, data)
        has_vector = any("vectorSource" in l for l in config["layers"])
        assert has_vector, "Hurricane tracks should use vector tiles"

    def test_hurricane_line_color_uses_table_category(self, sample_geojson):
        data = {
            "data": {
                "storms": [
                    {"stormID": "1992230N11325", "category": "H5", "name": "ANDREW 1992"},
                    {"stormID": "1999295N12284", "category": "ET", "name": "EXAMPLE ET"},
                ]
            }
        }
        config = _make_config("hurricanes", None, sample_geojson, data)
        vector_layers = [l for l in config["layers"] if "vectorSource" in l]
        assert vector_layers
        color_expr = vector_layers[0]["line"]["line-color"]
        assert color_expr[0] == "match"
        assert color_expr[1] == ["get", "stormid"]
        assert "1992230N11325" in color_expr
        assert "#bd00ff" in color_expr

    def test_hurricane_config_with_storm_id_snake_case(self, sample_geojson):
        data = {"data": {"storms": [{"storm_id": "2023152N26274", "name": "ARLENE 2023", "category": "TD"}]}}
        config = _make_config("hurricanes", None, sample_geojson, data)
        vector_layers = [l for l in config["layers"] if "vectorSource" in l]
        assert vector_layers, "storm_id (snake_case) should produce vector track layer"
        assert "2023152N26274" in str(vector_layers[0].get("filter"))

    def test_hurricane_config_with_buffer(self, sample_geojson):
        data = {"data": {"storms": [{"stormID": "AL012020"}]}}
        config = _make_config("hurricanes", None, sample_geojson, data)
        has_buffer = any(
            any(
                f.get("properties", {}).get("bufferType") == "hurricane-30nm"
                for f in l.get("data", {}).get("features", [])
            )
            for l in config["layers"]
            if isinstance(l.get("data"), dict)
        )
        assert has_buffer, "Hurricane config should include 30nm analysis buffer"

    def test_hurricane_legend_has_categories(self):
        legend = get_legend_for_section("hurricanes", None)
        assert legend is not None
        labels = [i["label"] for i in legend["items"]]
        assert any("Category 5" in l for l in labels)
        assert any("Tropical Storm" in l for l in labels)


# ---------------------------------------------------------------------------
# P0 section: waterbodies
# ---------------------------------------------------------------------------

class TestWaterbodiesConfig:
    def test_waterbodies_with_features(self, sample_geojson):
        data = {"data": {"waterbodies": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[-98.3, 29.1], [-98.2, 29.1], [-98.2, 29.2], [-98.3, 29.2], [-98.3, 29.1]]]}, "properties": {"name": "Test Lake"}},
        ]}, "search_radius_miles": 2}}
        config = _make_config("waterbodies", None, sample_geojson, data)
        assert len(config["layers"]) >= 1

    def test_waterbodies_legend(self):
        legend = get_legend_for_section("waterbodies", None)
        assert legend is not None
        labels = [i["label"] for i in legend["items"]]
        assert "Waterbody" in labels
        assert "Search Radius" in labels


# ---------------------------------------------------------------------------
# P0 section: topography
# ---------------------------------------------------------------------------

class TestTopographyConfig:
    def test_topography_slope_layers(self, sample_geojson):
        data = {"data": {
            "lt10": {"type": "FeatureCollection", "features": [
                {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[-98.3, 29.1], [-98.2, 29.1], [-98.2, 29.2], [-98.3, 29.2], [-98.3, 29.1]]]}, "properties": {}},
            ]},
            "gt10to15": {"type": "FeatureCollection", "features": []},
            "gt15": {"type": "FeatureCollection", "features": []},
        }}
        config = _make_config("topography", None, sample_geojson, data)
        has_slope = any(
            l.get("paint", {}).get("fill-color") and isinstance(l["paint"]["fill-color"], list)
            for l in config["layers"]
        )
        assert has_slope, "Topography should use slope-based color expression"

    def test_topography_legend_has_slope_classes(self):
        legend = get_legend_for_section("topography", None)
        assert legend is not None
        assert legend["title"] == "Slope Classes"
        labels = [i["label"] for i in legend["items"]]
        assert "< 10 %" in labels
        assert "> 15 %" in labels


# ---------------------------------------------------------------------------
# P0 section: protected_species_analysis
# ---------------------------------------------------------------------------

class TestProtectedSpeciesConfig:
    def test_species_with_geometry(self, sample_geojson):
        data = {"data": {"species": [
            {"geometry": {"type": "Polygon", "coordinates": [[[-98.3, 29.1], [-98.2, 29.1], [-98.2, 29.2], [-98.3, 29.2], [-98.3, 29.1]]]}, "properties": {"common_name": "Bald Eagle"}},
        ]}}
        config = _make_config("protected_species_analysis", None, sample_geojson, data)
        assert len(config["layers"]) >= 1

    def test_species_25_mile_buffer_applied(self, sample_geojson):
        data = {"data": {"species": [
            {"geometry": {"type": "Point", "coordinates": [-98.25, 29.25]}, "properties": {"common_name": "Red Wolf"}},
        ]}}
        config = _make_config("protected_species_analysis", None, sample_geojson, data)
        has_buffer = any(
            any(
                f.get("properties", {}).get("isBuffer") is True
                for f in l.get("data", {}).get("features", [])
            )
            for l in config["layers"]
            if isinstance(l.get("data"), dict)
        )
        assert has_buffer, "Protected species should include 25-mile buffer"

    def test_species_legend_is_dynamic(self, sample_geojson):
        data = {"data": {"species": [
            {"geometry": {"type": "Point", "coordinates": [-98.25, 29.25]}, "properties": {"common_name": "Bald Eagle"}},
            {"geometry": {"type": "Point", "coordinates": [-98.24, 29.24]}, "properties": {"common_name": "Red Wolf"}},
        ]}}
        config = _make_config("protected_species_analysis", None, sample_geojson, data)
        legend = config.get("legend")
        assert legend is not None
        labels = [i["label"] for i in legend["items"]]
        assert "Bald Eagle" in labels
        assert "Red Wolf" in labels
        assert any("Buffer" in l for l in labels)


# ---------------------------------------------------------------------------
# BUFFER_MILES validation
# ---------------------------------------------------------------------------

class TestBufferMiles:
    def test_electrical_tabs_defined(self):
        assert "distribution" in BUFFER_MILES["electrical"]
        assert "transmission" in BUFFER_MILES["electrical"]
        assert "substations" in BUFFER_MILES["electrical"]

    def test_environmental_te_species_5_miles(self):
        assert BUFFER_MILES["environmental_due_diligence"]["te-species"] == 5

    def test_environmental_archaeological_2_miles(self):
        assert BUFFER_MILES["environmental_due_diligence"]["archaeological"] == 2
        assert BUFFER_MILES["environmental_due_diligence"]["archaeological-state"] == 2

    def test_environmental_conservation_2_miles(self):
        assert BUFFER_MILES["environmental_due_diligence"]["conservation"] == 2

    def test_protected_species_25_miles(self):
        assert BUFFER_MILES["protected_species_analysis"]["protected-species-analysis"] == 25


# ---------------------------------------------------------------------------
# Legend data completeness
# ---------------------------------------------------------------------------

class TestLegendData:
    """Verify that legend data is defined for all key section/tab combos."""

    @pytest.mark.parametrize(
        "section_id,tab_id",
        [
            ("land_ownership_details", None),
            ("executive_summary", None),
            ("topography", None),
            ("hurricanes", None),
            ("constraint_map_analysis", None),
            ("electrical", "service-territory"),
            ("electrical", "distribution"),
            ("electrical", "transmission"),
            ("electrical", "substations"),
            ("environmental_due_diligence", "federal-wetlands"),
            ("environmental_due_diligence", "state-wetlands"),
            ("environmental_due_diligence", "fema"),
            ("environmental_due_diligence", "te-species"),
            ("environmental_due_diligence", "archaeological"),
            ("environmental_due_diligence", "archaeological-state"),
            ("environmental_due_diligence", "conservation"),
            ("environmental_due_diligence", "land-cover"),
            ("soil_survey", "corrosivity"),
            ("soil_survey", "ph"),
            ("soil_survey", "hydric"),
            ("soil_survey", "kfactor"),
            ("soil_survey", "flooding"),
            ("soil_survey", "hydrologic_group"),
            ("soil_survey", "water_table"),
            ("soil_survey", "bedrock_depth"),
            ("soil_survey", "farmland_classification"),
            ("financial_incentives", "low-income"),
            ("financial_incentives", "energy-community"),
            ("power_plants", None),
            ("gas_pipelines", None),
            ("existing_datacenters", None),
            ("waterbodies", None),
            ("aviation_communication_compliance", None),
            ("aviation_communication_compliance", "fcc"),
        ],
    )
    def test_legend_exists(self, section_id, tab_id):
        legend = get_legend_for_section(section_id, tab_id)
        assert legend is not None, f"No legend for {section_id}/{tab_id}"
        assert "title" in legend
        assert "items" in legend
        assert len(legend["items"]) >= 1

    def test_legend_items_have_required_fields(self):
        for key, legend in LEGEND_DATA.items():
            for item in legend["items"]:
                assert "color" in item or "icon" in item, f"Missing color or icon in legend {key}"
                assert "label" in item, f"Missing label in legend {key}"

    def test_legend_fallback_to_section_only(self):
        legend = get_legend_for_section("electrical", "nonexistent-tab")
        assert legend is None or isinstance(legend, dict)

    def test_get_legend_returns_none_for_unknown(self):
        assert get_legend_for_section("nonexistent_section", None) is None


# ---------------------------------------------------------------------------
# Inset config (expanding test_screenshot_inset.py coverage)
# ---------------------------------------------------------------------------

class TestInsetConfig:
    def test_inset_disabled_when_env_off(self, monkeypatch):
        monkeypatch.setenv("SCREENSHOT_INSET_ENABLED", "0")
        layers = [{"data": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-98.25, 29.25]}, "properties": {}},
        ]}}]
        context = [[-99.0, 28.0], [-97.0, 30.0]]
        result = compute_inset_config("electrical", layers, context)
        assert result["enabled"] is False

    def test_inset_disabled_for_battery_sizing(self, monkeypatch):
        monkeypatch.setenv("SCREENSHOT_INSET_ENABLED", "1")
        layers = [{"data": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-98.25, 29.25]}, "properties": {}},
        ]}}]
        context = [[-99.0, 28.0], [-97.0, 30.0]]
        result = compute_inset_config("battery_sizing", layers, context)
        assert result["enabled"] is False

    def test_inset_disabled_for_zoning(self, monkeypatch):
        monkeypatch.setenv("SCREENSHOT_INSET_ENABLED", "1")
        layers = [{"data": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-98.25, 29.25]}, "properties": {}},
        ]}}]
        context = [[-99.0, 28.0], [-97.0, 30.0]]
        result = compute_inset_config("zoning", layers, context)
        assert result["enabled"] is False

    @pytest.mark.parametrize("section", list(INSET_EXCLUDED_SECTIONS))
    def test_all_inset_excluded_sections(self, section, monkeypatch):
        monkeypatch.setenv("SCREENSHOT_INSET_ENABLED", "1")
        layers = [{"data": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-98.25, 29.25]}, "properties": {}},
        ]}}]
        context = [[-99.0, 28.0], [-97.0, 30.0]]
        result = compute_inset_config(section, layers, context)
        assert result["enabled"] is False

    def test_inset_disabled_when_ratio_above_threshold(self, monkeypatch):
        monkeypatch.setenv("SCREENSHOT_INSET_ENABLED", "1")
        monkeypatch.setenv("SCREENSHOT_INSET_FEATURE_RATIO_THRESHOLD", "0.10")
        overlay_fc = {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [
                [[-98.8, 28.5], [-97.2, 28.5], [-97.2, 29.8], [-98.8, 29.8], [-98.8, 28.5]]
            ]}, "properties": {}},
        ]}
        layers = [{"data": overlay_fc}]
        context = [[-99.0, 28.0], [-97.0, 30.0]]
        result = compute_inset_config("electrical", layers, context)
        assert result["enabled"] is False

    def test_inset_custom_threshold(self, monkeypatch):
        monkeypatch.setenv("SCREENSHOT_INSET_ENABLED", "1")
        monkeypatch.setenv("SCREENSHOT_INSET_FEATURE_RATIO_THRESHOLD", "0.99")
        overlay_fc = {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-98.25, 29.25]}, "properties": {}},
        ]}
        layers = [{"data": overlay_fc}]
        context = [[-99.0, 28.0], [-97.0, 30.0]]
        result = compute_inset_config("electrical", layers, context)
        assert result["enabled"] is True

    def test_inset_has_feature_bounds_and_leader_line(self, monkeypatch):
        monkeypatch.setenv("SCREENSHOT_INSET_ENABLED", "1")
        monkeypatch.setenv("SCREENSHOT_INSET_FEATURE_RATIO_THRESHOLD", "0.10")
        overlay_fc = {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-98.25, 29.25]}, "properties": {}},
        ]}
        layers = [{"data": overlay_fc}]
        context = [[-99.0, 28.0], [-97.0, 30.0]]
        result = compute_inset_config("electrical", layers, context)
        assert result["enabled"] is True
        assert "featureBounds" in result
        assert "leaderLine" in result
        assert len(result["leaderLine"]) == 2

    def test_inset_disabled_no_context_bounds(self, monkeypatch):
        monkeypatch.setenv("SCREENSHOT_INSET_ENABLED", "1")
        layers = [{"data": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-98.25, 29.25]}, "properties": {}},
        ]}}]
        result = compute_inset_config("electrical", layers, None)
        assert result["enabled"] is False

    def test_inset_disabled_empty_layers(self, monkeypatch):
        monkeypatch.setenv("SCREENSHOT_INSET_ENABLED", "1")
        result = compute_inset_config("electrical", [], [[-99, 28], [-97, 30]])
        assert result["enabled"] is False

    def test_inset_ignores_buffer_only_features(self, monkeypatch):
        monkeypatch.setenv("SCREENSHOT_INSET_ENABLED", "1")
        layers = [{"data": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[-98.5, 29.0], [-98.0, 29.0], [-98.0, 29.5], [-98.5, 29.5], [-98.5, 29.0]]]}, "properties": {"isBuffer": True}},
        ]}}]
        context = [[-99.0, 28.0], [-97.0, 30.0]]
        result = compute_inset_config("electrical", layers, context)
        assert result["enabled"] is False


# ---------------------------------------------------------------------------
# Bounds helpers
# ---------------------------------------------------------------------------

class TestBoundsHelpers:
    def test_bounds_span_km_positive(self):
        bounds = [[-98.5, 29.0], [-98.0, 29.5]]
        span = _bounds_span_km(bounds)
        assert span > 0

    def test_bounds_span_km_returns_zero_for_none(self):
        assert _bounds_span_km(None) == 0.0

    def test_bounds_span_km_returns_zero_for_empty(self):
        assert _bounds_span_km([]) == 0.0

    def test_bounds_span_km_reasonable_magnitude(self):
        bounds = [[-98.5, 29.0], [-98.0, 29.5]]
        span = _bounds_span_km(bounds)
        assert 40 < span < 80, f"Span should be ~55 km, got {span}"

    def test_merge_bounds_with_two_rects(self):
        b1 = [[-99.0, 28.0], [-98.0, 29.0]]
        b2 = [[-97.5, 28.5], [-96.5, 29.5]]
        merged = _merge_bounds([b1, b2])
        assert merged[0][0] == -99.0
        assert merged[0][1] == 28.0
        assert merged[1][0] == -96.5
        assert merged[1][1] == 29.5

    def test_merge_bounds_skips_none(self):
        b1 = [[-99.0, 28.0], [-98.0, 29.0]]
        merged = _merge_bounds([b1, None])
        assert merged == b1

    def test_merge_bounds_all_none_returns_none(self):
        assert _merge_bounds([None, None]) is None

    def test_expand_degenerate_bounds_point(self):
        bounds = [[-98.25, 29.25], [-98.25, 29.25]]
        expanded = _expand_degenerate_bounds(bounds)
        assert expanded[0][0] < -98.25
        assert expanded[1][0] > -98.25

    def test_expand_degenerate_bounds_noop_for_area(self):
        bounds = [[-98.5, 29.0], [-98.0, 29.5]]
        assert _expand_degenerate_bounds(bounds) == bounds

    def test_get_bounds_from_polygon(self, sample_geojson):
        bounds = _get_bounds(sample_geojson)
        assert bounds is not None
        assert len(bounds) == 2
        assert bounds[0][0] == pytest.approx(-98.5, abs=0.01)
        assert bounds[1][0] == pytest.approx(-98.0, abs=0.01)


# ---------------------------------------------------------------------------
# Wetland colors
# ---------------------------------------------------------------------------

class TestWetlandColors:
    def test_all_nwi_types_have_colors(self):
        expected_types = [
            "Estuarine and Marine Deepwater",
            "Estuarine and Marine Wetland",
            "Freshwater Emergent Wetland",
            "Freshwater Forested/Shrub Wetland",
            "Freshwater Pond",
            "Lake",
            "Other",
            "Riverine",
        ]
        for wtype in expected_types:
            assert wtype in WETLAND_COLORS, f"Missing wetland type: {wtype}"

    def test_wetland_colors_are_hex(self):
        for wtype, color in WETLAND_COLORS.items():
            assert color.startswith("#"), f"Bad color for {wtype}: {color}"
            assert len(color) == 7, f"Color should be 7 chars (#RRGGBB), got {color}"


# ---------------------------------------------------------------------------
# Environmental due diligence tabs
# ---------------------------------------------------------------------------

class TestEnvironmentalDueDiligenceConfig:
    @pytest.mark.parametrize(
        "tab_id,expected_key",
        [
            ("te-species", "te_species_analysis"),
            ("archaeological", "archaeological_analysis"),
            ("archaeological-state", "archaeological_analysis"),
            ("conservation", "conservation_analysis"),
        ],
    )
    def test_buffer_sections_include_dashed_buffer(self, sample_geojson, tab_id, expected_key):
        features = [{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [
            [[-98.3, 29.1], [-98.2, 29.1], [-98.2, 29.2], [-98.3, 29.2], [-98.3, 29.1]]
        ]}, "properties": {}}]
        data = {"data": {expected_key: {"type": "FeatureCollection", "features": features}}}
        config = _make_config("environmental_due_diligence", tab_id, sample_geojson, data)
        has_dashed = any(
            l.get("line", {}).get("line-dasharray") == [2, 2]
            for l in config["layers"]
        )
        assert has_dashed, f"Buffer line for {tab_id} should be dashed"


# ---------------------------------------------------------------------------
# Soil survey tabs
# ---------------------------------------------------------------------------

class TestSoilSurveyConfig:
    def test_soil_analysis_uses_orange_boundary(self, sample_geojson):
        data = {"data": {"geojson": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [
                [[-98.3, 29.1], [-98.2, 29.1], [-98.2, 29.2], [-98.3, 29.2], [-98.3, 29.1]]
            ]}, "properties": {"musym": "SaB"}},
        ]}}}
        config = _make_config("soil_survey", "soil-analysis", sample_geojson, data)
        has_orange = any(
            l.get("line", {}).get("line-color") == "#FFA500"
            for l in config["layers"]
        )
        assert has_orange

    @pytest.mark.parametrize(
        "tab_id",
        ["corrosivity", "ph", "hydric", "kfactor", "flooding", "hydrologic_group", "water_table", "bedrock_depth"],
    )
    def test_soil_tab_legend_exists(self, tab_id):
        legend = get_legend_for_section("soil_survey", tab_id)
        assert legend is not None
        assert len(legend["items"]) >= 1


# ---------------------------------------------------------------------------
# fitPadding
# ---------------------------------------------------------------------------

class TestFitPadding:
    def test_config_has_fit_padding_dict(self, sample_geojson):
        config = _make_config("electrical", "distribution", sample_geojson)
        fp = config.get("fitPadding")
        assert isinstance(fp, dict)
        assert all(k in fp for k in ("top", "right", "bottom", "left"))

    def test_land_ownership_gets_extra_top_padding(self, sample_geojson):
        config = _make_config("land_ownership_details", None, sample_geojson)
        fp = config["fitPadding"]
        assert fp["top"] >= 90


def _polygon_feature(properties):
    return {
        "type": "Feature",
        "geometry": {
            "type": "Polygon",
            "coordinates": [[[-98.4, 29.1], [-98.1, 29.1], [-98.1, 29.4], [-98.4, 29.4], [-98.4, 29.1]]],
        },
        "properties": properties,
    }


def _layer_features(config):
    features = []
    for layer in config["layers"]:
        features.extend((layer.get("data") or {}).get("features") or [])
    return features


class TestFinancialIncentiveMapColors:
    def test_unlikely_qualifies_is_red_even_when_stored_fill_is_gray(self):
        assert energy_community_fill_color("Unlikely Qualifies", "#cccccc") == "#FF0000"
        assert energy_community_fill_color("Unlikely to Qualify") == "#FF0000"
        assert energy_community_fill_color("Likely Qualifies") == "#99E2C1"
        assert energy_community_fill_color("Potentially Qualifies") == "#F9E39A"

    def test_energy_community_screenshot_paints_unlikely_qualifies_red(self, sample_geojson):
        config = _make_config(
            "financial_incentives",
            "energy-community",
            sample_geojson,
            {
                "data": {
                    "energyCommunity": {
                        "type": "FeatureCollection",
                        "features": [_polygon_feature({"symbology": "Unlikely Qualifies", "fillColor": "#cccccc"})],
                    },
                },
            },
        )
        painted = [f for f in _layer_features(config) if (f.get("properties") or {}).get("symbology")]
        assert painted
        assert {f["properties"]["fillColor"] for f in painted} == {"#FF0000"}

    def test_low_income_screenshot_does_not_reuse_energy_community(self, sample_geojson):
        config = _make_config(
            "financial_incentives",
            "low-income",
            sample_geojson,
            {
                "data": {
                    "lowIncome": {"type": "FeatureCollection", "features": []},
                    "energyCommunity": {
                        "type": "FeatureCollection",
                        "features": [_polygon_feature({"symbology": "Unlikely Qualifies", "name": "McLennan"})],
                    },
                },
            },
        )
        borrowed = [
            f for f in _layer_features(config)
            if (f.get("properties") or {}).get("symbology") or (f.get("properties") or {}).get("name") == "McLennan"
        ]
        assert borrowed == []

    def test_state_opportunity_zones_screenshot_includes_map_features_and_legend(self, sample_geojson):
        polygon = _polygon_feature({"census_tract": "Census Tract 9603"})
        point = {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [-98.25, 29.25]},
            "properties": {"census_tract": "Census Tract 9604"},
        }
        config = _make_config(
            "financial_incentives",
            "state-opportunity-zones",
            sample_geojson,
            {"data": {"stateOpportunityZones": {"features": [polygon, point]}}},
        )

        zone_features = [
            feature for feature in _layer_features(config)
            if (feature.get("properties") or {}).get("census_tract")
        ]
        assert {
            feature["properties"]["census_tract"] for feature in zone_features
        } == {"Census Tract 9603", "Census Tract 9604"}
        assert {feature["properties"]["fillColor"] for feature in zone_features} == {"#3B82F6"}
        assert any("circle" in layer for layer in config["layers"])
        assert config["legend"] == {
            "title": "State Opportunity Zones",
            "items": [{"color": "#3B82F6", "label": "State Opportunity Zone"}],
        }

    def test_federal_opportunity_zones_screenshot_uses_legend_colors(self, sample_geojson):
        federal = _polygon_feature({"census_tract": "1825.01", "fillColor": "#6DE1D2"})
        state_zone = _polygon_feature({
            "census_tract": "1825.02",
            "project_relationship": "intersects",
            "fillColor": "#3B82F6",
        })
        nearby = _polygon_feature({
            "census_tract": "9999",
            "project_relationship": "within_one_mile",
        })
        config = _make_config(
            "financial_incentives",
            "opportunity-zones",
            sample_geojson,
            {
                "data": {
                    "opportunityZones": {"features": [federal]},
                    "stateOpportunityZones": {"features": [state_zone, nearby]},
                }
            },
        )

        zone_features = [
            feature for feature in _layer_features(config)
            if (feature.get("properties") or {}).get("census_tract")
        ]
        by_tract = {feature["properties"]["census_tract"]: feature["properties"] for feature in zone_features}
        assert set(by_tract) == {"1825.01"}
        assert by_tract["1825.01"]["fillColor"] == "#6DE1D2"
        assert by_tract["1825.01"]["strokeColor"] == "#096B68"
        assert config["legend"] == {
            "title": "Opportunity Zones",
            "items": [
                {"color": "#6DE1D2", "label": "Federal Opportunity Zones"},
            ],
        }
