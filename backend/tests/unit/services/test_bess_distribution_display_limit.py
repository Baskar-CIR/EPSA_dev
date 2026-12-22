"""BESS overlay selection: category-wise attribute richness for all owners."""

from app.services.screenshot_section_config import (
    _count_bess_meaningful_attributes,
    _limit_bess_distribution_features,
)


def _feat(props, fid="1"):
    return {"type": "Feature", "id": fid, "properties": props, "geometry": None}


def test_limit_ranks_by_richness_without_hard_hosting_voltage_gate():
    rich_far = _feat(
        {
            "owner_name": "A",
            "category": "charging",
            "feeder_voltage_kv": 13.2,
            "feeder_maximum_hosting_capacity_mw": 10,
            "primary_voltage_kv": 4.8,
            "primary_hosting_capacity_mw": 2,
            "sub_category": "Feeder Level",
            "nyiso_load_zone": "J",
            "distance_from_edge": 0.9,
        },
        "rich-far",
    )
    rich_near = _feat(
        {
            "owner_name": "B",
            "category": "charging",
            "feeder_voltage_kv": 13.2,
            "feeder_maximum_hosting_capacity_mw": 10,
            "primary_voltage_kv": 4.8,
            "primary_hosting_capacity_mw": 2,
            "sub_category": "Feeder Level",
            "nyiso_load_zone": "J",
            "distance_from_edge": 0.1,
        },
        "rich-near",
    )
    sparse_near = _feat(
        {
            "owner_name": "C",
            "category": "charging",
            "feeder_voltage_kv": 13.2,
            "feeder_maximum_hosting_capacity_mw": 8,
            "distance_from_edge": 0.05,
        },
        "sparse-near",
    )
    no_voltage = _feat(
        {
            "owner_name": "D",
            "category": "charging",
            "feeder_maximum_hosting_capacity_mw": 20,
            "notes": "text",
            "distance_from_edge": 0.02,
        },
        "no-voltage",
    )

    limited = _limit_bess_distribution_features(
        [sparse_near, rich_far, no_voltage, rich_near],
        limit=2,
    )
    assert [f["id"] for f in limited] == ["rich-near", "rich-far"]


def test_central_hudson_without_ng_or_keys_is_included():
    ch = _feat(
        {
            "owner_name": "Central Hudson",
            "category": "charging",
            "section_id": "SEC-100",
            "distance_to_substation": 0.4,
            "distance_from_edge": 0.2,
        },
        "ch-1",
    )
    limited = _limit_bess_distribution_features([ch], limit=10)
    assert [f["id"] for f in limited] == ["ch-1"]


def test_zero_and_dash_do_not_count_toward_score():
    score = _count_bess_meaningful_attributes(
        {
            "owner_name": "national_grid",
            "category": "charging",
            "feeder_voltage_kv": 13.2,
            "feeder_maximum_hosting_capacity_mw": 10,
            "notes": "-",
            "phases": "",
            "feeder_queued_dg_mw": 0,
            "distance_from_edge": 0.2,
        }
    )
    assert score == 5


def test_orange_and_rockland_voltage_and_flicker_are_eligible():
    or_feat = _feat(
        {
            "owner_name": "orange_and_rockland",
            "category": "discharging",
            "voltage_kv": 13.2,
            "flicker": 5.32,
            "over_voltage_kv": 6.5,
            "circuit_id": "24-11-13",
            "distance_from_edge": 0.4,
        },
        "or-1",
    )
    limited = _limit_bess_distribution_features([or_feat], limit=10)
    assert [f["id"] for f in limited] == ["or-1"]


def test_category_wise_limit_keeps_up_to_n_per_bucket():
    features = [
        _feat(
            {
                "category": "charging",
                "voltage_kv": 13.2,
                "flicker": 1,
                "distance_from_edge": 0.5,
            },
            "c1",
        ),
        _feat(
            {
                "category": "charging",
                "voltage_kv": 13.2,
                "flicker": 2,
                "circuit_id": "x",
                "distance_from_edge": 0.4,
            },
            "c2",
        ),
        _feat(
            {
                "category": "discharging",
                "voltage_kv": 13.2,
                "flicker": 3,
                "distance_from_edge": 0.3,
            },
            "d1",
        ),
        _feat(
            {
                "category": "discharging",
                "voltage_kv": 13.2,
                "flicker": 4,
                "circuit_id": "y",
                "distance_from_edge": 0.2,
            },
            "d2",
        ),
        _feat(
            {
                "voltage_kv": 13.2,
                "flicker": 5,
                "distance_from_edge": 0.1,
            },
            "o1",
        ),
    ]
    limited = _limit_bess_distribution_features(features, limit=1)
    assert [f["id"] for f in limited] == ["c2", "d2", "o1"]
