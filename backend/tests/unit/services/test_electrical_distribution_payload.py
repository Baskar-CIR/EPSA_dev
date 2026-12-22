"""Bounded distribution payloads: report sections keep the shown lines plus full-set totals."""

from app.services.electrical_distribution_payload import (
    BESS_JOINED_PAYLOAD_LIMIT,
    bound_bess_distribution_collection,
    bound_distribution_collection,
    bound_electrical_distribution_payload,
    collection_total,
)
from app.services.report_request_builder import _normalize_electrical_payload


def _line(i, **props):
    return {
        "type": "Feature",
        "geometry": {"type": "LineString", "coordinates": [[-98.1234567891, 29.1], [-98.2, 29.2]]},
        "properties": {"distance_from_edge": i / 1000, "owner_name": "Utility", **props},
    }


def test_solar_keeps_nearest_100_and_records_total():
    features = [_line(i, feeder_id=f"F{i}") for i in range(250, 0, -1)]
    out = bound_distribution_collection({"type": "FeatureCollection", "features": features})
    assert out["total_count"] == 250
    assert out["truncated"] is True
    assert len(out["features"]) == 100
    distances = [f["properties"]["distance_from_edge"] for f in out["features"]]
    assert distances == sorted(distances)
    assert max(distances) <= 0.1


def test_solar_small_set_is_unchanged_apart_from_totals():
    out = bound_distribution_collection({"type": "FeatureCollection", "features": [_line(1), _line(2)]})
    assert out["total_count"] == 2 and out["truncated"] is False and len(out["features"]) == 2


def test_geometry_is_rounded_and_unused_keys_dropped():
    feature = _line(1, shape_length=12.5, geom_type="LINESTRING", feeder_id="F1", hosting_capacity_kw=0)
    out = bound_distribution_collection({"type": "FeatureCollection", "features": [feature]})
    props = out["features"][0]["properties"]
    assert "shape_length" not in props and "geom_type" not in props
    # Every displayed key stays, including zero values the table shows.
    assert props["feeder_id"] == "F1" and props["hosting_capacity_kw"] == 0
    assert out["features"][0]["geometry"]["coordinates"][0][0] == -98.123457


def test_bess_unjoined_keeps_richest_per_category_and_counts_all():
    features = []
    for i in range(130):
        features.append(_line(i, category="charging", feeder_voltage_kv=13.2, feeder_maximum_hosting_capacity_mw=5))
    for i in range(40):
        features.append(_line(i, category="discharging", feeder_voltage_kv=13.2))
    out = bound_bess_distribution_collection({"type": "FeatureCollection", "features": features})
    assert out["joined"] is False
    assert out["line_count"] == 170 and out["segment_count"] == 170
    assert out["charging_lines"] == 130 and out["discharging_lines"] == 40 and out["other_lines"] == 0
    assert len(out["features"]) == 140
    assert out["truncated"] is True


def test_bess_joined_keeps_nearest_lines_and_full_segment_totals():
    features = [
        _line(i, category="charging" if i % 2 else "discharging", segment_count=3, feeder_id=f"F{i}")
        for i in range(BESS_JOINED_PAYLOAD_LIMIT + 20, 0, -1)
    ]
    # Section-only piece: on the map, but not a table row.
    features.append(_line(500, category="charging", segment_count=1))
    out = bound_bess_distribution_collection({"type": "FeatureCollection", "features": features})
    total = BESS_JOINED_PAYLOAD_LIMIT + 21
    assert out["joined"] is True
    assert out["line_count"] == total
    assert out["segment_count"] == (total - 1) * 3 + 1
    assert len(out["features"]) == BESS_JOINED_PAYLOAD_LIMIT
    assert out["table_line_count"] == total - 1
    assert out["charging_table_lines"] + out["discharging_table_lines"] == total - 1


def test_pdf_builder_uses_stored_totals_for_bounded_payload():
    solar = bound_distribution_collection(
        {"type": "FeatureCollection", "features": [_line(i, feeder_id=str(i)) for i in range(180)]}
    )
    bess = bound_bess_distribution_collection(
        {"type": "FeatureCollection", "features": [
            _line(i, category="charging", feeder_voltage_kv=13.2) for i in range(120)
        ]}
    )
    payload = _normalize_electrical_payload(
        {"distribution_1mi": solar, "bess_distribution_1mi": bess}, ["solar", "bess"]
    )
    assert payload["total_distribution_lines"] == 180
    assert payload["total_bess_distribution_lines"] == 120
    assert payload["bess_distribution_line_count"] == 120
    assert payload["bess_distribution_charging_lines"] == 120
    assert payload["bess_distribution_joined"] is False
    assert len(payload["distribution_lines"]) == 100


def test_pdf_builder_counts_features_for_older_unbounded_reports():
    payload = _normalize_electrical_payload(
        {"distribution_1mi": {"type": "FeatureCollection", "features": [_line(i) for i in range(7)]}},
        ["solar"],
    )
    assert payload["total_distribution_lines"] == 7
    # No stored BESS totals: the PDF falls back to counting the rows it receives.
    assert "bess_distribution_line_count" not in payload


def test_payload_without_distribution_collections_is_untouched():
    data = {"transmission_5mi": {"type": "FeatureCollection", "features": []}}
    assert bound_electrical_distribution_payload(dict(data)) == data
    assert collection_total({"features": []}) is None
