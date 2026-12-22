"""Bound the distribution-line collections stored in a report's electrical section.

The clip queries return every line within the 1-mile AOI buffer, each with its full source
attributes, so the payload grew with the site. The report only ever shows a capped selection
(nearest solar segments, attribute-richest BESS lines per category, nearest joined BESS lines),
so the section keeps that selection plus totals computed on the full set. Maps, tables,
screenshots and the PDF read those totals instead of counting the stored features.

Mirrors the frontend selection in electricalDistributionDisplayLimit.ts,
bessDistributionDisplayLimit.ts and BessDistributionCategoryPanel.tsx.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

from app.services.screenshot_section_config import (
    ELECTRICAL_DISTRIBUTION_DISPLAY_LIMIT,
    _bess_category_bucket,
    _count_bess_meaningful_attributes,
    _distance_from_edge_from_props,
    _flatten_bess_props,
    _has_meaningful_bess_field,
    _limit_bess_distribution_features,
    _limit_electrical_distribution_features,
)

# Joined BESS lines: the web report table and the PDF list this many nearest lines.
BESS_TABLE_LINE_LIMIT = 25
# Joined BESS lines kept in the payload: covers the table; the map draws the same nearest lines.
BESS_JOINED_PAYLOAD_LIMIT = ELECTRICAL_DISTRIBUTION_DISPLAY_LIMIT

GEOMETRY_DECIMALS = 6

# Never displayed anywhere in the report; safe to drop from every feature.
_DROP_KEYS_LOWER = {
    "geom",
    "geometry",
    "the_geom",
    "bbox",
    "geom_type",
    "has_geojson",
    "shape_length",
    "shape_leng",
    "shape__length",
}

# Mirrors joinedLineForTable (web) and _joined_row_for_table (PDF).
_JOINED_TABLE_KEYS = (
    "feeder_id",
    "feeder_circuit_designation_file",
    "circuit_id",
    "feeder1",
    "base_voltage_kvll",
    "base_voltage_(kvll)",
    "feeder_maximum_hosting_capacity_mw",
    "feeder_minimum_hosting_capacity_mw",
    "primary_hosting_capacity_mw",
    "feeder_queued_dg_mw",
    "substation_bank_peak_mw",
    "substation_bank_queued_dg_mw",
    "substation_bank_total_dg_mw",
    "hosting_capacity_kw",
    "hosting_capacity_mw",
    "flicker",
    "over_voltage_kv",
    "charged_voltage_deviation",
    "discharged_voltage_deviation",
    "charged_regulator_deviation",
    "discharged_regulator_deviation",
    "maximum_energy_storage_charging_capacity_mw",
    "minimum_energy_storage_charging_capacity_mw",
    "maximum_energy_storage_discharging_capacity_mw",
    "minimum_energy_storage_discharging_capacity_mw",
    "thermal_capacity_mw",
    "discharged_thermal_capacity_mw",
    "distribution_feeder_rating_mw",
    "substation_bank_rating_mva",
    "substation_peak_load_mw",
    "total_firm_capacity_mw",
    "feeder_queue_capacity",
    "feeder_rating",
    "feeder_voltage_kv",
    "primary_voltage_kv",
    "voltage_kv",
    "circuit_voltage_kv",
    "local_voltage_kv",
)


def _props(feature: Any) -> Dict[str, Any]:
    props = feature.get("properties") if isinstance(feature, dict) else None
    return props if isinstance(props, dict) else {}


def _round_coords(value: Any) -> Any:
    if isinstance(value, float):
        return round(value, GEOMETRY_DECIMALS)
    if isinstance(value, (list, tuple)):
        return [_round_coords(v) for v in value]
    return value


def _slim_feature(feature: Dict[str, Any]) -> Dict[str, Any]:
    props = {
        key: value
        for key, value in _props(feature).items()
        if str(key).lower() not in _DROP_KEYS_LOWER
    }
    out = dict(feature)
    out["properties"] = props
    geometry = feature.get("geometry")
    if isinstance(geometry, dict) and "coordinates" in geometry:
        out["geometry"] = {**geometry, "coordinates": _round_coords(geometry["coordinates"])}
    return out


def _is_joined(feature: Dict[str, Any]) -> bool:
    count = _props(feature).get("segment_count")
    return count is not None and str(count).strip() != ""


def _segment_count(feature: Dict[str, Any], joined: bool) -> int:
    if not joined:
        return 1
    try:
        return int(_props(feature).get("segment_count")) or 1
    except (TypeError, ValueError):
        return 1


def _joined_row_for_table(feature: Dict[str, Any]) -> bool:
    flat = _flatten_bess_props(_props(feature))
    return _has_meaningful_bess_field(flat, _JOINED_TABLE_KEYS)


def bound_distribution_collection(collection: Any) -> Any:
    """Solar distribution: keep the nearest segments the report shows; record the full count."""
    if not isinstance(collection, dict) or not isinstance(collection.get("features"), list):
        return collection
    features = [f for f in collection["features"] if isinstance(f, dict) and f.get("properties") is not None]
    kept = _limit_electrical_distribution_features(features)
    out = dict(collection)
    out["features"] = [_slim_feature(f) for f in kept]
    out["total_count"] = len(features)
    out["truncated"] = len(kept) < len(features)
    return out


def _bess_totals(features: List[Dict[str, Any]], joined: bool) -> Dict[str, Any]:
    totals: Dict[str, Any] = {
        "joined": joined,
        "line_count": len(features),
        "segment_count": 0,
        "charging_segments": 0,
        "discharging_segments": 0,
        "other_segments": 0,
        "charging_lines": 0,
        "discharging_lines": 0,
        "other_lines": 0,
    }
    for feature in features:
        pieces = _segment_count(feature, joined)
        bucket = _bess_category_bucket(_flatten_bess_props(_props(feature)))
        totals["segment_count"] += pieces
        totals[f"{bucket}_segments"] += pieces
        totals[f"{bucket}_lines"] += 1
    return totals


def bound_bess_distribution_collection(collection: Any) -> Any:
    """BESS distribution: keep what the report map and tables show; record totals for the full set."""
    if not isinstance(collection, dict) or not isinstance(collection.get("features"), list):
        return collection
    features = [f for f in collection["features"] if isinstance(f, dict) and f.get("properties") is not None]
    joined = any(_is_joined(f) for f in features)
    totals = _bess_totals(features, joined)

    if joined:
        ordered = sorted(features, key=lambda f: _distance_from_edge_from_props(_props(f)))
        kept = ordered[:BESS_JOINED_PAYLOAD_LIMIT]
        worthy = [f for f in ordered if _joined_row_for_table(f)]
        totals["table_line_count"] = len(worthy)
        for bucket in ("charging", "discharging", "other"):
            totals[f"{bucket}_table_lines"] = sum(
                1
                for f in worthy
                if _bess_category_bucket(_flatten_bess_props(_props(f))) == bucket
            )
    else:
        kept = _limit_bess_distribution_features(features)

    out = dict(collection)
    out["features"] = [_slim_feature(f) for f in kept]
    out.update(totals)
    # The clip query's own counters describe the full set; keep them consistent with the totals.
    out["total_segments"] = totals["segment_count"]
    out["charging_segments"] = totals["charging_segments"]
    out["discharging_segments"] = totals["discharging_segments"]
    out["line_count"] = totals["line_count"]
    out["total_count"] = totals["line_count"]
    out["truncated"] = len(kept) < len(features)
    return out


def bound_electrical_distribution_payload(data: Any) -> Any:
    """Apply both bounds to an electrical section payload (in place when it is a dict)."""
    if not isinstance(data, dict):
        return data
    if "distribution_1mi" in data:
        data["distribution_1mi"] = bound_distribution_collection(data["distribution_1mi"])
    if "bess_distribution_1mi" in data:
        data["bess_distribution_1mi"] = bound_bess_distribution_collection(data["bess_distribution_1mi"])
    return data


def collection_total(collection: Any, key: str = "total_count") -> Optional[int]:
    """Stored full-set count, or None for older reports that predate the bound."""
    if isinstance(collection, dict):
        value = collection.get(key)
        if isinstance(value, int) and not isinstance(value, bool):
            return value
    return None


def bess_bucket_totals(collection: Any) -> Optional[Tuple[Dict[str, int], Dict[str, int]]]:
    """(segment counts, line counts) per category from stored totals; None when absent."""
    if not isinstance(collection, dict) or "segment_count" not in collection:
        return None
    segments = {b: collection.get(f"{b}_segments") for b in ("charging", "discharging", "other")}
    lines = {b: collection.get(f"{b}_lines") for b in ("charging", "discharging", "other")}
    if not all(isinstance(v, int) for v in (*segments.values(), *lines.values())):
        return None
    return segments, lines  # type: ignore[return-value]
