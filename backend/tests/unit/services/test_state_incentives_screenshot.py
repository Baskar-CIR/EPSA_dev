"""State Incentives map screenshot (Financial Incentives > State Incentives)."""

from app.services import screenshot_section_config as ssc
from app.services.screenshot_capture_service import _targets_for_section

AOI = {
    "type": "FeatureCollection",
    "features": [
        {
            "type": "Feature",
            "properties": {},
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[-104.98, 39.93], [-104.97, 39.93], [-104.97, 39.94], [-104.98, 39.94], [-104.98, 39.93]]],
            },
        }
    ],
}

COLORADO = {
    "type": "FeatureCollection",
    "features": [
        {
            "type": "Feature",
            "properties": {"name": "Colorado", "state_code": "CO", "incentive_count": 22, "fillColor": "#006D2C"},
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[-109.05, 37.0], [-102.04, 37.0], [-102.04, 41.0], [-109.05, 41.0], [-109.05, 37.0]]],
            },
        }
    ],
}


def _financial(technologies, programs=None, state_geojson=COLORADO):
    return {
        "data": {
            "lowIncome": {"features": []},
            "energyCommunity": {"features": []},
            "opportunityZones": {"features": []},
            "stateIncentives": {
                "state_code": "CO",
                "state_name": "Colorado",
                "technologies": technologies,
                "programs": programs if programs is not None else {t: [{"name": "P"}] * 22 for t in technologies},
                "state_geojson": state_geojson if technologies else None,
            },
        }
    }


def test_map_shows_the_state_shaded_like_the_incentives_layer_with_marker_and_legend():
    config = ssc.build_map_config("financial_incentives", "state-incentives", AOI, _financial(["solar"]), "t", "s")

    fills = [l for l in config["layers"] if l.get("paint", {}).get("fill-color") == ["get", "fillColor"]]
    assert fills and fills[0]["data"]["features"][0]["properties"]["fillColor"] == "#006D2C"
    assert any(l.get("line") for l in config["layers"])
    assert any(
        (l.get("data") or {}).get("features", [{}])[0].get("properties", {}).get("label") == "Project Location"
        for l in config["layers"]
    )
    # Zoomed out to the whole state, not the site.
    (west, south), (east, north) = config["bounds"]
    assert west <= -109.05 and east >= -102.04 and south <= 37.0 and north >= 41.0
    assert config["legend"] == {
        "title": "State Incentives",
        "items": [{"color": "#006D2C", "label": "Colorado: 22 Solar programs"}],
    }


def test_hybrid_legend_counts_each_technology():
    data = _financial(["solar", "bess"], {"solar": [{"name": "A"}] * 22, "bess": [{"name": "B"}]})
    config = ssc.build_map_config("financial_incentives", "state-incentives", AOI, data, "t", "s")
    assert config["legend"]["items"][0]["label"] == "Colorado: 22 Solar programs, 1 BESS program"


def test_state_incentives_screenshot_only_for_solar_or_bess_projects():
    for technologies, expected in ((["solar"], True), (["bess"], True), (["solar", "bess"], True), ([], False)):
        targets = _targets_for_section({"financial_incentives": _financial(technologies)}, "financial_incentives")
        assert (("financial_incentives", "state-incentives", None) in targets) is expected
        assert ("financial_incentives", "opportunity-zones", None) in targets


def test_no_state_incentives_screenshot_for_older_reports_or_missing_polygon():
    old = {"financial_incentives": {"data": {"lowIncome": {"features": []}}}}
    no_polygon = {"financial_incentives": _financial(["solar"], state_geojson=None)}
    for results in (old, no_polygon):
        targets = _targets_for_section(results, "financial_incentives")
        assert ("financial_incentives", "state-incentives", None) not in targets
