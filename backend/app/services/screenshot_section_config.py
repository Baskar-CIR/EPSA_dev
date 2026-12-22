"""
Build map config for backend screenshot capture to match frontend useSectionLayers/sectionConfigs.
Ports layer logic, buffer fitting, and styling from EPSA-Web-Client.
"""

import base64
import json
import logging
import math
import os
from typing import Any, Dict, List, Optional, Tuple

from app.services.asce_wind import (
    RISK_CATEGORIES,
    SPECIAL_REGION_SOURCES,
    WIND_SPEED_LAYER,
    special_region_features,
)
from app.services.asce_wind import legend_items as wind_legend_items
from app.services.flood_zone_style import (
    FLOOD_ZONE_FILL_OPACITY,
    REPORT_LEGEND_ITEMS,
    flood_zone_report_color,
)
from app.services.geoserver_service import geoserver_service

logger = logging.getLogger(__name__)

# Mirrors frontend electricalDistributionDisplayLimit.ts (map + table + screenshots).
ELECTRICAL_DISTRIBUTION_DISPLAY_LIMIT = 100


def _distance_from_edge_from_props(props: Optional[Dict[str, Any]]) -> float:
    if not isinstance(props, dict):
        return float("inf")
    raw = props.get("distance_from_edge")
    if isinstance(raw, (int, float)):
        val = float(raw)
        return val if not math.isnan(val) else float("inf")
    if isinstance(raw, str) and raw.strip():
        try:
            val = float(raw)
            return val if not math.isnan(val) else float("inf")
        except ValueError:
            return float("inf")
    return float("inf")


def _limit_electrical_distribution_features(
    features: List[Dict[str, Any]],
    limit: int = ELECTRICAL_DISTRIBUTION_DISPLAY_LIMIT,
) -> List[Dict[str, Any]]:
    """Same policy as frontend limitFeaturesForDisplay: nearest to site edge first."""
    valid = [f for f in features if isinstance(f, dict)]
    sorted_feats = sorted(
        valid,
        key=lambda f: _distance_from_edge_from_props(f.get("properties") or {}),
    )
    return sorted_feats[:limit]


# Mirrors frontend bessDistributionDisplayLimit.ts (BESS report map overlays only).
_BESS_HOSTING_CAPACITY_FIELDS = (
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
)
_BESS_VOLTAGE_FIELDS = (
    "feeder_voltage_kv",
    "primary_voltage_kv",
    "voltage_kv",
    "circuit_voltage_kv",
    "local_voltage_kv",
)
_BESS_ATTRIBUTE_SCORE_FIELDS = (
    "distance_from_edge",
    "owner_name",
    "category",
    "sub_category",
    "distance_to_substation",
    "feeder_circuit_designation_file",
    "feeder_maximum_hosting_capacity_mw",
    "feeder_minimum_hosting_capacity_mw",
    "feeder_queued_dg_mw",
    "feeder_voltage_kv",
    "gridforce_feeder_url",
    "nyiso_load_zone",
    "nyiso_transmission_subzone",
    "operating_company",
    "phases",
    "primary_hosting_capacity_mw",
    "primary_voltage_kv",
    "substation_bank_name",
    "substation_bank_peak_mw",
    "substation_bank_queued_dg_mw",
    "substation_bank_total_dg_mw",
    "transmission_node",
    "notes",
    "feeder1",
    "voltage_kv",
    "circuit_voltage_kv",
    "local_voltage_kv",
    "hosting_capacity_kw",
    "hosting_capacity_mw",
    "flicker",
    "over_voltage_kv",
    "charged_anti_islanding",
    "discharged_anti_islanding",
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
    "construction_type",
    "circuit_id",
    "system_link",
    "substation_name",
    "feeder_queue_capacity",
    "buffer_distance",
    "section_id",
    "feeder_rating",
)


def _is_meaningful_bess_value(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, bool):
        return True
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if isinstance(value, float) and math.isnan(value):
            return False
        return value != 0 and value != -999999
    text = str(value).strip()
    if text in ("", "-", "null", "undefined", "0", "0.0", "0.00"):
        return False
    try:
        as_num = float(text)
        if as_num == 0:
            return False
    except (TypeError, ValueError):
        pass
    return True


def _flatten_bess_props(props: Dict[str, Any]) -> Dict[str, Any]:
    """Merge nested plain objects / stringified raw so utility keys are visible."""
    out: Dict[str, Any] = dict(props)

    def _merge(obj: Dict[str, Any]) -> None:
        for key, value in obj.items():
            if isinstance(value, dict):
                for nested_key, nested_value in value.items():
                    if isinstance(nested_value, (dict, list)):
                        continue
                    out.setdefault(nested_key, nested_value)
                continue
            out.setdefault(key, value)

    raw = props.get("raw")
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                _merge(parsed)
        except (TypeError, ValueError, json.JSONDecodeError):
            pass
    elif isinstance(raw, dict):
        _merge(raw)

    for key, value in props.items():
        if key == "raw" or not isinstance(value, dict):
            continue
        for nested_key, nested_value in value.items():
            if isinstance(nested_value, (dict, list)):
                continue
            out.setdefault(nested_key, nested_value)
    return out


def _lookup_bess_prop(props: Dict[str, Any], key: str) -> Any:
    if key in props:
        return props[key]
    lower = key.lower()
    for existing in props.keys():
        if str(existing).lower() == lower:
            return props[existing]
    return None


def _has_meaningful_bess_field(props: Dict[str, Any], keys: Tuple[str, ...]) -> bool:
    return any(_is_meaningful_bess_value(_lookup_bess_prop(props, key)) for key in keys)


_BESS_REPORT_COLUMN_SKIP_KEYS = {
    "raw",
    "geom",
    "geometry",
    "the_geom",
    "bbox",
    "id",
    "objectid",
    "object_id",
    "shape_length",
    "shape_leng",
    "selected",
    "visible",
    "fillcolor",
    "fillopacity",
    "strokecolor",
    "strokewidth",
    "strokeopacity",
    "color",
    "isbuffer",
    "bounds",
    "geom_type",
    "has_geojson",
}


def _count_bess_meaningful_attributes(props: Dict[str, Any]) -> int:
    """Count meaningful attributes for richness ranking (all owner schemas)."""
    counted: set = set()
    count = 0
    for key in _BESS_ATTRIBUTE_SCORE_FIELDS:
        if _is_meaningful_bess_value(_lookup_bess_prop(props, key)):
            counted.add(str(key).lower())
            count += 1
    for key, value in props.items():
        low = str(key).lower()
        if low in _BESS_REPORT_COLUMN_SKIP_KEYS or low in counted:
            continue
        if isinstance(value, (dict, list)):
            continue
        if _is_meaningful_bess_value(value):
            counted.add(low)
            count += 1
    return count


def _bess_category_bucket(props: Dict[str, Any]) -> str:
    direct = props.get("category") or props.get("Category") or props.get("CATEGORY")
    if direct:
        low = str(direct).lower()
        if "discharg" in low:
            return "discharging"
        if "charg" in low:
            return "charging"
    sub = str(props.get("sub_category") or "").lower()
    if "discharg" in sub:
        return "discharging"
    if "charg" in sub:
        return "charging"
    return "other"


def _limit_bess_distribution_features(
    features: List[Dict[str, Any]],
    limit: int = ELECTRICAL_DISTRIBUTION_DISPLAY_LIMIT,
) -> List[Dict[str, Any]]:
    """
    BESS-only overlay selection (category-wise, all owner_name values):
    up to `limit` charging + `limit` discharging + `limit` other.
    Rank by filled whitelist attributes, then nearest.
    Hosting + voltage keys boost richness when present but are not a hard gate
    (Central Hudson and other utilities without those keys still appear).
    """
    buckets: Dict[str, List[Tuple[Dict[str, Any], Dict[str, Any]]]] = {
        "charging": [],
        "discharging": [],
        "other": [],
    }
    for feat in features:
        if not isinstance(feat, dict):
            continue
        raw_props = feat.get("properties") or {}
        if not isinstance(raw_props, dict):
            continue
        props = _flatten_bess_props(raw_props)
        if _count_bess_meaningful_attributes(props) <= 0:
            continue
        buckets[_bess_category_bucket(props)].append((feat, props))

    selected: List[Dict[str, Any]] = []
    for bucket in ("charging", "discharging", "other"):
        ordered = sorted(
            buckets[bucket],
            key=lambda item: (
                -_count_bess_meaningful_attributes(item[1]),
                _distance_from_edge_from_props(item[1]),
            ),
        )
        selected.extend(feat for feat, _ in ordered[:limit])
    return selected


# AOI (Project Area) color - matches frontend
AOI_COLOR = "#FF8C00"
AOI_FILL_OPACITY = 0.0
AOI_LINE_WIDTH = 2

# Buffer miles per section/tab (from useSectionLayers fitMapToTabData)
BUFFER_MILES: Dict[str, Dict[str, float]] = {
    "electrical": {
        "distribution": 1,
        "distribution-bess": 1,
        "distribution-bess-charging": 1,
        "distribution-bess-discharging": 1,
        "transmission": 5,
        "substations": 5,
    },
    "environmental_due_diligence": {
        "te-species": 5,
        "archaeological": 2,
        "archaeological-state": 2,
        "conservation": 2,
        "state-species": 5,
        "mining": 2,
        "oil-gas-wells": 1,
        "water-wells": 5,
    },
    "protected_species_analysis": {"protected-species-analysis": 25},
    "power_plants": {},  # uses search_radius_miles from data
    "existing_datacenters": {},
    "gas_pipelines": {},
    "waterbodies": {},
    "aviation_communication_compliance": {},
}
# DDR dataset tabs inside Environmental Due Diligence:
# tab -> (analysis block, legend title, {constraintType: (color, legend label)})
ENV_DATASET_TABS: Dict[str, Tuple[str, str, Dict[str, Tuple[str, str]]]] = {
    "state-species": ("state_species_analysis", "State T&E Species", {
        "state_species": ("#AB47BC", "State-Listed Species / Habitat"),
    }),
    "mining": ("mining_analysis", "Mines & Mineral Resources", {
        "mine": ("#8D6E63", "Mine"),
        "mineral_resource": ("#FFB300", "Mineral Resource Site (MRDS)"),
    }),
    "oil-gas-wells": ("oil_gas_wells_analysis", "Oil & Gas Wells", {
        "oil_gas_well": ("#E91E63", "Oil / Gas Well"),
    }),
    "water-wells": ("water_wells_analysis", "Water Wells", {
        "water_well": ("#1E88E5", "Water Well"),
    }),
}


def is_dataset_tab(section_id: str, tab_id: Optional[str]) -> bool:
    """DDR dataset tabs: inside Environmental, plus the Water Wells section's map."""
    if section_id == "water_wells":
        return tab_id == "water-wells"
    return section_id == "environmental_due_diligence" and tab_id in ENV_DATASET_TABS


def _dataset_tab_buffer(data: Dict[str, Any], tab_id: str, default: float) -> float:
    """Search radius the analysis actually used (water wells widen it when none are near)."""
    block = data.get(ENV_DATASET_TABS[tab_id][0]) if isinstance(data, dict) else None
    datasets = (block or {}).get("datasets") or []
    radius = datasets[0].get("buffer_miles") if datasets and isinstance(datasets[0], dict) else None
    return float(radius) if radius else default


def env_dataset_tab_features(data: Dict[str, Any], tab_id: str) -> List[Dict[str, Any]]:
    """Map features of every dataset in a DDR dataset tab block."""
    block = data.get(ENV_DATASET_TABS[tab_id][0]) if isinstance(data, dict) else None
    features: List[Dict[str, Any]] = []
    for dataset in (block or {}).get("datasets") or []:
        for feature in dataset.get("features") or []:
            if isinstance(feature, dict) and isinstance(feature.get("geometry"), dict):
                features.append(feature)
    return features


def env_dataset_tab_available(data: Dict[str, Any], tab_id: str) -> bool:
    """True when the tab has something to map: covered data with at least one feature.

    A map with only the search ring (no dataset for the state, or nothing found near the site)
    says nothing, so it is not captured; the section text explains the absence instead.
    """
    block = data.get(ENV_DATASET_TABS[tab_id][0]) if isinstance(data, dict) else None
    return isinstance(block, dict) and any(
        d.get("status") == "covered" and d.get("features") for d in block.get("datasets") or []
    )


def _env_dataset_tab_legend(tab_id: str, buffer_miles: float) -> Dict[str, Any]:
    _, title, colors = ENV_DATASET_TABS[tab_id]
    items = [{"color": color, "label": label} for color, label in colors.values()]
    items.append({"color": "#FFD700", "label": f"{buffer_miles:g}-Mile Search Radius", "isStroke": True, "isDashed": True})
    return {"title": title, "items": items}


def _env_dataset_tab_layers(features: List[Dict[str, Any]], tab_id: str) -> List[Dict[str, Any]]:
    colors = ENV_DATASET_TABS[tab_id][2]
    match: List[Any] = ["match", ["get", "constraintType"]]
    for constraint, (color, _) in colors.items():
        match += [constraint, color]
    match.append("#9E9E9E")
    fc = {"type": "FeatureCollection", "features": features}
    polygons = ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], True, False]
    points = ["match", ["geometry-type"], ["Point", "MultiPoint"], True, False]
    return [
        {"data": fc, "paint": {"fill-color": match, "fill-opacity": 0.45}, "filter": polygons},
        {"data": fc, "line": {"line-color": match, "line-width": 2}, "filter": polygons},
        # Dark halo under the white ring keeps points readable on satellite imagery.
        {"data": fc, "circle": {"circle-color": "#1A1A1A", "circle-radius": 10, "circle-opacity": 0.9}, "filter": points},
        {
            "data": fc,
            "circle": {
                "circle-color": match,
                "circle-radius": 7.5,
                "circle-stroke-color": "#FFFFFF",
                "circle-stroke-width": 1.5,
            },
            "filter": points,
        },
    ]


# Hurricane: 30 nautical miles in km
HURRICANE_BUFFER_KM = 30 * 1.852

# ASCE 7-22 basic wind speed (4-band coverage, one band per Risk Category):
# layer, styles and legend classes live in app/services/asce_wind.py.
# Wind zone map is a national view, like the FEMA/ASCE wind zone maps it replaces.
CONUS_BOUNDS = [[-125.0, 24.0], [-66.5, 49.5]]
WIND_SPEED_IMAGE_WIDTH = 2048


def _wind_zone_risk_category(data: Dict[str, Any]) -> str:
    """Governing Risk Category stored with the meteorology wind zone data (defaults to II)."""
    meteo = data.get("meteorologyData") if isinstance(data.get("meteorologyData"), dict) else data
    wind_zone = meteo.get("windZone") if isinstance(meteo, dict) else None
    category = (wind_zone or {}).get("risk_category") if isinstance(wind_zone, dict) else None
    return category if category in RISK_CATEGORIES else "II"


WIND_ZONE_TABS = ("wind-zone", "wind-zone-alt")


def wind_zone_tab_category(data: Dict[str, Any], tab_id: str) -> Optional[str]:
    """Risk Category drawn by a wind zone tab.

    "wind-zone" is the governing category; "wind-zone-alt" is the other category of a hybrid
    whose technologies differ (data center RC IV with solar/BESS RC II), else None.
    """
    governing = _wind_zone_risk_category(data)
    if tab_id != "wind-zone-alt":
        return governing
    meteo = data.get("meteorologyData") if isinstance(data.get("meteorologyData"), dict) else data
    wind_zone = (meteo or {}).get("windZone") if isinstance(meteo, dict) else None
    others = [c.get("risk_category") for c in (wind_zone or {}).get("categories") or [] if isinstance(c, dict)]
    others = [c for c in others if c in RISK_CATEGORIES and c != governing]
    return others[0] if others else None


# FAA notice criteria map: screened boundary points by result, nearby airports and their runways.
NOTICE_POINT_COLORS = {"ok": "#2E7D32", "exceeds": "#C62828"}
NOTICE_RUNWAY_COLOR = "#263238"
NOTICE_AIRPORT_COLOR = "#1565C0"
METERS_PER_NM_SS = 1852.0


def notice_criteria_of(data: Dict[str, Any]) -> Dict[str, Any]:
    notice = data.get("notice_criteria") if isinstance(data, dict) else None
    return notice if isinstance(notice, dict) else {}


def notice_criteria_radius_miles(notice: Dict[str, Any]) -> float:
    return float(notice.get("context_radius_nm") or 10.0) * METERS_PER_NM_SS / 1609.344


def _notice_criteria_layers(notice: Dict[str, Any]) -> List[Dict[str, Any]]:
    layers: List[Dict[str, Any]] = []
    runways, airports = [], []
    for a in notice.get("nearby_airports") or []:
        if isinstance(a.get("runways"), dict):
            runways.append({"type": "Feature", "geometry": a["runways"], "properties": {"id": a.get("id")}})
        if a.get("lat") is not None and a.get("lon") is not None:
            airports.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [a["lon"], a["lat"]]},
                             "properties": {"label": f"{a.get('id')}"}})
    if runways:
        layers.append({"data": {"type": "FeatureCollection", "features": runways},
                       "line": {"line-color": NOTICE_RUNWAY_COLOR, "line-width": 4}})
    if airports:
        fc = {"type": "FeatureCollection", "features": airports}
        layers.append({"data": fc, "circle": {"circle-color": NOTICE_AIRPORT_COLOR, "circle-radius": 7,
                                              "circle-stroke-color": "#FFFFFF", "circle-stroke-width": 2}})
        layers.append({"data": fc, "symbol": {
            "layout": {"text-field": ["get", "label"], "text-size": 12, "text-offset": [0, 1.4],
                       "text-anchor": "top", "text-allow-overlap": True},
            "paint": {"text-color": "#0D47A1", "text-halo-color": "#FFFFFF", "text-halo-width": 2}}})
    points = [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [p["lon"], p["lat"]]},
               "properties": {"label": p.get("label"), "exceeds": bool(p.get("exceeds"))}}
              for p in notice.get("screened_points") or [] if p.get("lat") is not None]
    if points:
        layers.append({"data": {"type": "FeatureCollection", "features": points}, "circle": {
            "circle-color": ["case", ["get", "exceeds"], NOTICE_POINT_COLORS["exceeds"], NOTICE_POINT_COLORS["ok"]],
            "circle-radius": 4.5, "circle-stroke-color": "#FFFFFF", "circle-stroke-width": 1.5}})
    return layers


def _notice_criteria_legend(notice: Dict[str, Any], radius_miles: float) -> Dict[str, Any]:
    items = [{"color": NOTICE_POINT_COLORS["ok"], "label": "Screened point - below notice criteria"}]
    if any(p.get("exceeds") for p in notice.get("screened_points") or []):
        items.append({"color": NOTICE_POINT_COLORS["exceeds"], "label": "Screened point - exceeds notice criteria"})
    if notice.get("nearby_airports"):
        items.append({"color": NOTICE_AIRPORT_COLOR, "label": "Airport"})
    if any(isinstance(a.get("runways"), dict) for a in notice.get("nearby_airports") or []):
        items.append({"color": NOTICE_RUNWAY_COLOR, "label": "Runway", "isStroke": True})
    items.append({"color": "#FFD700", "label": f"{notice.get('context_radius_nm') or 10:g} NM Radius",
                  "isStroke": True, "isDashed": True})
    return {"title": "FAA Notice Criteria", "items": items}


def _wind_zone_legend(category: str, region_sources: Optional[set] = None) -> Dict[str, Any]:
    rc = RISK_CATEGORIES[category]
    items = wind_legend_items(category)
    for source in SPECIAL_REGION_SOURCES:
        if region_sources and source in region_sources:
            color, label = SPECIAL_REGION_SOURCES[source]
            items.append({"color": color, "label": label, "isStroke": source != "special_wind_region",
                          "isDashed": source == "hurricane_prone_region"})
    return {
        "title": f"ASCE 7-22 Basic Wind Speed (Risk Cat. {rc.key}, MRI {rc.mri_years:,} yr)",
        "items": items,
    }


def _wind_special_region_layers(bounds: List[List[float]], category: str) -> List[Dict[str, Any]]:
    """Special wind regions (fill), hurricane-prone boundary (dashed) and RC II contours, colored by source."""
    from app.core.database import SessionLocal
    from app.services.section_data_source_resolver import section_data_source_resolver

    try:
        table = section_data_source_resolver.get_table_sync("US", "meteorology_assessment", "wind_special_regions")
        db = SessionLocal()
        try:
            features = special_region_features(db, table, bounds, category)
        finally:
            db.close()
    except Exception as exc:
        logger.warning("[SS config] special wind regions unavailable: %s", exc)
        return []
    by_source: Dict[str, List[Dict[str, Any]]] = {}
    for feature in features:
        by_source.setdefault(feature["properties"]["source"], []).append(feature)
    layers: List[Dict[str, Any]] = []
    regions = by_source.get("special_wind_region")
    if regions:
        color = SPECIAL_REGION_SOURCES["special_wind_region"][0]
        fc = {"type": "FeatureCollection", "features": regions}
        layers.append({"data": fc, "paint": {"fill-color": color, "fill-opacity": 0.35}, "regionSource": "special_wind_region"})
        layers.append({"data": fc, "line": {"line-color": color, "line-width": 1.5}, "regionSource": "special_wind_region"})
    boundary = by_source.get("hurricane_prone_region")
    if boundary:
        layers.append({
            "data": {"type": "FeatureCollection", "features": boundary},
            "line": {"line-color": SPECIAL_REGION_SOURCES["hurricane_prone_region"][0], "line-width": 3, "line-dasharray": [3, 2]},
            "regionSource": "hurricane_prone_region",
        })
    contours = by_source.get("wind_contour_vmph")
    if contours:
        color = SPECIAL_REGION_SOURCES["wind_contour_vmph"][0]
        fc = {"type": "FeatureCollection", "features": contours}
        layers.append({"data": fc, "line": {"line-color": color, "line-width": 1, "line-opacity": 0.7}, "regionSource": "wind_contour_vmph"})
        layers.append({
            "data": fc,
            "symbol": {
                "layout": {"text-field": ["get", "label"], "text-size": 10, "symbol-placement": "line",
                           "text-allow-overlap": False},
                "paint": {"text-color": color, "text-halo-color": "#FFFFFF", "text-halo-width": 1.5},
            },
            "regionSource": "wind_contour_vmph",
        })
    return layers


def _wkt_to_geojson(wkt: str) -> Optional[Dict[str, Any]]:
    """Convert WKT to GeoJSON geometry using shapely."""
    try:
        from shapely.wkt import loads as wkt_loads
        from shapely.geometry import mapping

        geom = wkt_loads(wkt)
        if geom is None or geom.is_empty:
            return None
        return mapping(geom)
    except Exception as e:
        logger.warning(f"WKT to GeoJSON failed: {e}")
        return None


def _get_centroid(geojson: Dict[str, Any]) -> Optional[Tuple[float, float]]:
    """Get centroid [lng, lat] from GeoJSON."""
    try:
        from shapely.geometry import shape
        from shapely.ops import unary_union

        features = geojson.get("features", [])
        if not features:
            geom_dict = geojson.get("geometry")
            if geom_dict:
                geom = shape(geom_dict)
                pt = geom.centroid
                return (pt.x, pt.y)
            return None
        geoms = []
        for f in features:
            g = f.get("geometry")
            if g:
                geoms.append(shape(g))
        if not geoms:
            return None
        union = unary_union(geoms)
        pt = union.centroid
        return (pt.x, pt.y)
    except Exception:
        return None


def _buffer_geojson(geojson: Dict[str, Any], distance_km: float) -> Optional[Dict[str, Any]]:
    """Create geodesic circle around GeoJSON centroid. Returns buffer polygon as GeoJSON.
    Uses pyproj Geod for correct circle shape (avoids stretched ellipse from degree-based buffer)."""
    try:
        from shapely.geometry import Polygon, mapping

        centroid = _get_centroid(geojson)
        if not centroid:
            return None

        lng, lat = centroid[0], centroid[1]
        radius_m = distance_km * 1000
        steps = 64

        from pyproj import Geod
        geod = Geod(ellps="WGS84")
        points = []
        for i in range(steps + 1):
            azimuth = i * (360.0 / steps)
            lng2, lat2, _ = geod.fwd(lng, lat, azimuth, radius_m)
            points.append([lng2, lat2])

        poly = Polygon(points)
        return mapping(poly)
    except Exception as e:
        logger.warning(f"Buffer creation failed: {e}")
        return None


def _buffer_miles_geojson(geojson: Dict[str, Any], miles: float) -> Optional[Dict[str, Any]]:
    """Create buffer around GeoJSON centroid in miles. 1 mile ≈ 1.609 km."""
    return _buffer_geojson(geojson, miles * 1.609)


def _buffer_aoi_polygon_miles_geojson(geojson: Dict[str, Any], miles: float) -> Optional[Dict[str, Any]]:
    """Outward buffer from project AOI polygon (EPSG:3857), matching PostGIS distribution/BESS clips."""
    try:
        from shapely.geometry import mapping, shape
        from shapely.ops import transform, unary_union
        from pyproj import Transformer

        features = geojson.get("features") or []
        geoms = [shape(f["geometry"]) for f in features if isinstance(f, dict) and f.get("geometry")]
        if not geoms:
            return _buffer_miles_geojson(geojson, miles)
        aoi = unary_union(geoms)
        to_3857 = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True).transform
        to_4326 = Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True).transform
        buffered = transform(to_4326, transform(to_3857, aoi).buffer(miles * 1609.34))
        return mapping(buffered)
    except Exception as e:
        logger.warning(f"AOI polygon buffer failed, falling back to centroid circle: {e}")
        return _buffer_miles_geojson(geojson, miles)


def _resolve_buffer_geom_for_section(
    geojson: Dict[str, Any], miles: float, section_id: str, tab_id: Optional[str]
) -> Optional[Dict[str, Any]]:
    if section_id == "electrical" and tab_id in (
        "distribution",
        "distribution-bess",
        "distribution-bess-charging",
        "distribution-bess-discharging",
    ):
        return _buffer_aoi_polygon_miles_geojson(geojson, miles)
    return _buffer_miles_geojson(geojson, miles)


POINTER_ARROW_COLOR = "#E53935"
POINTER_ARROW_MAX = 10  # more features than this outside the site: no arrows


def _pointer_arrow_layers(
    aoi_geojson: Dict[str, Any], features: List[Dict[str, Any]], radius_miles: float,
) -> List[Dict[str, Any]]:
    """Arrows from the site boundary to every feature outside it, when there are 1-POINTER_ARROW_MAX.

    On a search-radius map the features are a few pixels across; the arrow points the reader at
    them, as the review marked by hand. Features touching or right next to the site need none and
    are not counted. Built in Web Mercator so the heads keep their shape; sized to the map radius
    so they read the same on every map.
    """
    try:
        from pyproj import Transformer
        from shapely.geometry import LineString, Polygon, mapping, shape
        from shapely.ops import nearest_points, transform, unary_union

        to_m = Transformer.from_crs(4326, 3857, always_xy=True).transform
        to_deg = Transformer.from_crs(3857, 4326, always_xy=True).transform
        aoi_features = aoi_geojson.get("features") or ([aoi_geojson] if aoi_geojson.get("geometry") else [])
        site = unary_union([transform(to_m, shape(f["geometry"])) for f in aoi_features if f.get("geometry")])
        if site.is_empty:
            return []
        # Web Mercator stretches distances by 1/cos(latitude); scale the head to the map radius.
        lat = transform(to_deg, site.centroid).y
        radius_m = radius_miles * 1609.344 / max(0.2, math.cos(math.radians(lat)))
        head_len, head_half_width, gap = radius_m * 0.07, radius_m * 0.035, radius_m * 0.02
        targets = []
        for f in features:
            props = f.get("properties") or {}
            if props.get("isBuffer") or not isinstance(f.get("geometry"), dict):
                continue
            geom = transform(to_m, shape(f["geometry"]))
            if geom.is_empty or geom.intersects(site):
                continue  # on the site: drawn over the boundary, no arrow needed
            start, end = nearest_points(site, geom)
            if math.hypot(end.x - start.x, end.y - start.y) <= head_len + gap:
                continue  # right next to the site (e.g. a boundary point): no pointer needed
            targets.append((start, end))
        if len(targets) > POINTER_ARROW_MAX:
            return []

        shafts, heads = [], []
        for start, end in targets:
            dx, dy = end.x - start.x, end.y - start.y
            length = math.hypot(dx, dy)
            ux, uy = dx / length, dy / length
            tip = (end.x - ux * gap, end.y - uy * gap)
            base = (tip[0] - ux * head_len, tip[1] - uy * head_len)
            shafts.append(LineString([(start.x, start.y), base]))
            heads.append(Polygon([
                tip,
                (base[0] - uy * head_half_width, base[1] + ux * head_half_width),
                (base[0] + uy * head_half_width, base[1] - ux * head_half_width),
            ]))
        if not shafts:
            return []

        def fc(geoms):
            return {"type": "FeatureCollection", "features": [
                {"type": "Feature", "geometry": mapping(transform(to_deg, g)), "properties": {"isPointer": True}}
                for g in geoms
            ]}

        return [
            {"data": fc(shafts), "line": {"line-color": POINTER_ARROW_COLOR, "line-width": 3, "line-opacity": 0.95}},
            {"data": fc(heads), "paint": {"fill-color": POINTER_ARROW_COLOR, "fill-opacity": 0.95}},
        ]
    except Exception as exc:
        logger.warning("[SS config] pointer arrows skipped: %s", exc)
        return []


def _layer_features(layers: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Each feature drawn by the layers, once (several layers often style the same collection)."""
    seen, out = set(), []
    for layer in layers:
        data = layer.get("data")
        for f in (data.get("features") or []) if isinstance(data, dict) else []:
            if isinstance(f, dict) and id(f) not in seen:
                seen.add(id(f))
                out.append(f)
    return out


def _get_bounds(geojson: Dict[str, Any]) -> Optional[List[List[float]]]:
    """Extract bounds [[west, south], [east, north]] from GeoJSON."""
    try:
        from shapely.geometry import shape
        from shapely.ops import unary_union

        features = geojson.get("features", [])
        if not features:
            geom = geojson.get("geometry")
            if geom:
                g = shape(geom)
                b = g.bounds
                return [[b[0], b[1]], [b[2], b[3]]]
            return None
        geoms = []
        for f in features:
            g = f.get("geometry")
            if g:
                geoms.append(shape(g))
        if not geoms:
            return None
        union = unary_union(geoms)
        b = union.bounds
        return [[b[0], b[1]], [b[2], b[3]]]
    except Exception:
        return None


def _merge_bounds(bounds_list: List[Optional[List[List[float]]]]) -> Optional[List[List[float]]]:
    """Merge multiple bounds into one [[west,south],[east,north]]."""
    valid = [b for b in bounds_list if b and len(b) == 2]
    if not valid:
        return None
    west = min(b[0][0] for b in valid)
    south = min(b[0][1] for b in valid)
    east = max(b[1][0] for b in valid)
    north = max(b[1][1] for b in valid)
    return [[west, south], [east, north]]


def _get_layer_bounds(layers: List[Dict[str, Any]]) -> Optional[List[List[float]]]:
    """Compute merged bounds from all configured overlay layers."""
    layer_bounds: List[Optional[List[List[float]]]] = []
    for layer in layers:
        if layer.get("regionSource"):
            continue  # national context layers (wind regions) must not widen the view
        data = layer.get("data")
        if isinstance(data, dict):
            layer_bounds.append(_get_bounds(data))
    return _merge_bounds(layer_bounds)


def _get_meaningful_overlay_bounds(layers: List[Dict[str, Any]]) -> Optional[List[List[float]]]:
    """Bounds of overlay features excluding buffer-only rings."""
    bounds_list: List[Optional[List[List[float]]]] = []
    for layer in layers:
        data = layer.get("data")
        if not isinstance(data, dict):
            continue
        features = data.get("features") or []
        meaningful = []
        for feature in features:
            if not isinstance(feature, dict):
                continue
            props = feature.get("properties") or {}
            if props.get("isBuffer") is True:
                continue
            if props.get("bufferType"):
                continue
            geom = feature.get("geometry")
            if geom:
                meaningful.append(feature)
        if meaningful:
            bounds_list.append(_get_bounds({"type": "FeatureCollection", "features": meaningful}))
    return _merge_bounds(bounds_list)


def _bounds_span_km(bounds: Optional[List[List[float]]]) -> float:
    """Approximate max width/height of bounds in km."""
    if not bounds or len(bounds) != 2:
        return 0.0
    west, south = bounds[0][0], bounds[0][1]
    east, north = bounds[1][0], bounds[1][1]
    mid_lat = (south + north) / 2.0
    lng_km = abs(east - west) * 111.32 * max(0.1, math.cos(math.radians(mid_lat)))
    lat_km = abs(north - south) * 110.574
    return max(lng_km, lat_km)


def _bounds_center(bounds: Optional[List[List[float]]]) -> Optional[List[float]]:
    if not bounds or len(bounds) != 2:
        return None
    return [
        (bounds[0][0] + bounds[1][0]) / 2.0,
        (bounds[0][1] + bounds[1][1]) / 2.0,
    ]


def _expand_degenerate_bounds(
    bounds: Optional[List[List[float]]], padding_deg: float = 0.008
) -> Optional[List[List[float]]]:
    """Expand point-like bounds so span heuristics work for isolated features."""
    if not bounds or len(bounds) != 2:
        return bounds
    west, south = bounds[0][0], bounds[0][1]
    east, north = bounds[1][0], bounds[1][1]
    if abs(east - west) < 1e-9 and abs(north - south) < 1e-9:
        return [
            [west - padding_deg, south - padding_deg],
            [east + padding_deg, north + padding_deg],
        ]
    return bounds


INSET_EXCLUDED_SECTIONS = frozenset(
    {
        "land_ownership_details",
        "battery_sizing",
        "zoning",
        "constraint_map_analysis",
        "meteorology_assessment",
    }
)


def _inset_enabled_env() -> bool:
    return os.getenv("SCREENSHOT_INSET_ENABLED", "1").lower() not in ("0", "false", "no")


def compute_inset_config(
    section_id: str,
    layers: List[Dict[str, Any]],
    context_bounds: Optional[List[List[float]]],
) -> Dict[str, Any]:
    """
    Key-map inset when overlay features are present but tiny relative to the main map frame.
    """
    disabled: Dict[str, Any] = {"enabled": False}
    if not _inset_enabled_env():
        return disabled
    if section_id in INSET_EXCLUDED_SECTIONS:
        return disabled
    # Storm tracks already give the hurricane map its context, and the keymap would cover the legend.
    if section_id == "hurricanes" and any(layer.get("vectorSource") for layer in layers):
        return disabled

    overlay_bounds = _expand_degenerate_bounds(_get_meaningful_overlay_bounds(layers))
    if not overlay_bounds or not context_bounds:
        return disabled

    overlay_span = _bounds_span_km(overlay_bounds)
    context_span = _bounds_span_km(context_bounds)
    if context_span <= 0 or overlay_span <= 0:
        return disabled

    ratio = overlay_span / context_span
    threshold = float(os.getenv("SCREENSHOT_INSET_FEATURE_RATIO_THRESHOLD", "0.10"))
    if ratio >= threshold:
        return disabled

    feature_center = _bounds_center(overlay_bounds)
    context_center = _bounds_center(context_bounds)
    leader_line: Optional[List[List[float]]] = None
    if feature_center and context_center:
        leader_line = [context_center, feature_center]

    logger.debug(
        "[SS config] inset enabled section=%s overlay_span_km=%.2f context_span_km=%.2f ratio=%.4f",
        section_id,
        overlay_span,
        context_span,
        ratio,
    )
    inset_bounds = _expand_degenerate_bounds(overlay_bounds, padding_deg=0.012)
    if inset_bounds and overlay_bounds:
        west, south = inset_bounds[0][0], inset_bounds[0][1]
        east, north = inset_bounds[1][0], inset_bounds[1][1]
        pad_lng = (east - west) * 0.15
        pad_lat = (north - south) * 0.15
        inset_bounds = [
            [west - pad_lng, south - pad_lat],
            [east + pad_lng, north + pad_lat],
        ]

    return {
        "enabled": True,
        "featureBounds": inset_bounds or overlay_bounds,
        "contextBounds": context_bounds,
        "leaderLine": leader_line,
    }


def _compute_fit_padding(
    bounds: Optional[List[List[float]]], section_id: str
) -> Dict[str, int]:
    """Compute dynamic fitBounds padding for better framing."""
    padding = {"top": 50, "right": 50, "bottom": 50, "left": 50}
    if not bounds:
        return padding

    lng_span = abs(bounds[1][0] - bounds[0][0])
    lat_span = abs(bounds[1][1] - bounds[0][1])
    if lng_span <= 0 or lat_span <= 0:
        return padding

    data_ratio = lng_span / lat_span
    viewport_ratio = 1280 / 720

    # Wide footprints need more vertical breathing room.
    if data_ratio > viewport_ratio:
        padding["top"] = 70
        padding["bottom"] = 70
    # Tall footprints need more horizontal breathing room.
    elif data_ratio < 1.0:
        padding["left"] = 70
        padding["right"] = 70

    # Wind zone legend is tall; keep the east coast clear of it.
    if section_id == "meteorology_assessment":
        padding["right"] = max(padding["right"], 230)

    # Land ownership has labels and legend; avoid top clipping.
    if section_id == "land_ownership_details":
        padding["top"] = max(padding["top"], 90)
        padding["bottom"] = max(padding["bottom"], 60)

    return padding


def _lonlat_to_mercator(lon: float, lat: float) -> Tuple[float, float]:
    lat = max(-85.0, min(85.0, lat))
    x = math.radians(lon) * 6378137.0
    y = math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) * 6378137.0
    return x, y


def _wind_speed_image_layer(bounds: List[List[float]], category: str = "II") -> Optional[Dict[str, Any]]:
    """
    ASCE 7-22 wind speed raster as a single Mapbox image source.

    GeoServer is only reachable server-side, so the PNG is fetched here (WMS GetMap in
    EPSG:3857, which Mapbox image sources interpolate in) and embedded as a data URL.
    """
    west, south = bounds[0]
    east, north = bounds[1]
    pad_lng = (east - west) * 0.25
    pad_lat = (north - south) * 0.25
    west, east = max(-180.0, west - pad_lng), min(180.0, east + pad_lng)
    south, north = max(-85.0, south - pad_lat), min(85.0, north + pad_lat)
    x0, y0 = _lonlat_to_mercator(west, south)
    x1, y1 = _lonlat_to_mercator(east, north)
    height = max(1, round(WIND_SPEED_IMAGE_WIDTH * (y1 - y0) / (x1 - x0)))
    params = {
        "SERVICE": "WMS",
        "VERSION": "1.1.1",
        "REQUEST": "GetMap",
        "LAYERS": WIND_SPEED_LAYER,
        "STYLES": RISK_CATEGORIES[category].style,
        "SRS": "EPSG:3857",
        "BBOX": f"{x0},{y0},{x1},{y1}",
        "WIDTH": str(WIND_SPEED_IMAGE_WIDTH),
        "HEIGHT": str(height),
        "FORMAT": "image/png",
        "TRANSPARENT": "true",
    }
    image = None
    try:
        response = geoserver_service.get_sync("epsa", "wms", params)
        response.raise_for_status()
        if response.headers.get("content-type", "").startswith("image/"):
            image = response.content
        else:
            logger.warning("[SS config] wind speed GetMap returned %s", response.headers.get("content-type"))
    except Exception as exc:
        logger.warning("[SS config] wind speed GetMap failed: %s", exc)
    if image is None:
        return None
    encoded = base64.b64encode(image).decode("ascii")
    return {
        "imageSource": {
            "url": f"data:image/png;base64,{encoded}",
            "coordinates": [[west, north], [east, north], [east, south], [west, south]],
        },
        "raster": {"raster-opacity": 1, "raster-resampling": "nearest"},
    }


def _extract_aoi_features(geojson: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Extract AOI features (epsaFeatureType=aoi) from geojson for user boundary."""
    features = geojson.get("features", [])
    return [
        f
        for f in features
        if f.get("properties", {}).get("epsaFeatureType") == "aoi" and f.get("geometry")
    ]


def _process_land_ownership(
    data: Dict[str, Any], geojson: Dict[str, Any]
) -> List[Dict[str, Any]]:
    """Process land ownership: parcels (orange) + user boundary (blue).

    User boundary uses only features with epsaFeatureType=aoi (same as frontend
    sectionConfigs). Parcel-only projects store parcels without that flag; a
    previous fallback that treated all GeoJSON as user-defined incorrectly drew
    them in blue.
    """
    parcels = data.get("parcels") or data.get("parcelData") or []
    parcel_features = []
    for i, p in enumerate(parcels if isinstance(parcels, list) else []):
        if not isinstance(p, dict):
            continue
        geom = None
        wkt = p.get("geometry_wkt")
        if wkt:
            geom = _wkt_to_geojson(wkt)
        if not geom and p.get("geometry"):
            g = p.get("geometry")
            if isinstance(g, dict) and g.get("type"):
                geom = g
            elif isinstance(g, str):
                try:
                    import json
                    geom = json.loads(g)
                except Exception:
                    pass
        if geom:
            parcel_features.append(
                {
                    "type": "Feature",
                    "geometry": geom,
                    "properties": {**p, "parcel_number": i + 1},
                }
            )
    user_features = _extract_aoi_features(geojson)
    return [
        {"type": "FeatureCollection", "features": parcel_features},
        {"type": "FeatureCollection", "features": user_features},
    ]


def _process_battery_sizing(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Process battery layout: cores, roads, fence. Returns list of FeatureCollections."""
    layout = data.get("layout_geojson") or data.get("layout") or {}
    features = layout.get("features", []) if isinstance(layout, dict) else []
    cores = [f for f in features if f.get("properties", {}).get("type") == "core"]
    roads = [f for f in features if f.get("properties", {}).get("type") == "roads"]
    fence = [f for f in features if f.get("properties", {}).get("type") == "fence"]
    return [
        {"type": "FeatureCollection", "features": cores},
        {"type": "FeatureCollection", "features": roads},
        {"type": "FeatureCollection", "features": fence},
    ]


# Same per-type styling as the web report (frontend sectionConfigs.ts CONSTRAINT_COLORS); a
# feature with no stored style and no known type stays transparent, never buildable orange.
CONSTRAINT_COLORS: Dict[str, Tuple[str, float, str, float]] = {
    "buildable": ("#FF8C00", 0.5, "#FF8C00", 2),
    "federalWetlands": ("#0066CC", 0.6, "#0066CC", 1),
    "localWetlands": ("#66B2FF", 0.6, "#66B2FF", 1),
    "floodlands": ("#87CEEB", 0.5, "#87CEEB", 1),
    "waterBodies": ("#0E7490", 0.6, "#0A5566", 1),
    "buildings": ("#696969", 0.6, "#696969", 1),
    "roads": ("transparent", 0, "#FFFFFF", 2),
    "transmission": ("transparent", 0, "#FF4500", 2),
    "treeCanopy": ("#228B22", 0.5, "#228B22", 1),
    "exclusion": ("#FF6B6B", 0.5, "#FF6B6B", 1),
    "boundarySetback": ("#FFA500", 0.3, "#FFA500", 1),
}


def _despike_buildable(geometry: Any) -> Any:
    """Constraint maps generated before the spike fix still carry zero-width spikes in the
    buildable polygon; at screenshot zoom they draw as fan-shaped wedges. Clean them on read."""
    if not isinstance(geometry, dict) or geometry.get("type") not in ("Polygon", "MultiPolygon"):
        return geometry
    try:
        from shapely.geometry import mapping, shape

        from app.api.v1.processed_aoi import remove_sliver_spikes

        cleaned = remove_sliver_spikes(shape(geometry))
        return mapping(cleaned) if cleaned is not None and not cleaned.is_empty else geometry
    except Exception as exc:
        logger.debug("[SS config] buildable spike removal skipped: %s", exc)
        return geometry


def _process_constraint_map(data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Process constraint map: per-type styling as on the web, buildable spikes removed."""
    constraint = data.get("constraintMap") or data.get("geojson") or data.get("constraint_map")
    if not constraint:
        return None
    fc = constraint if isinstance(constraint, dict) and constraint.get("type") == "FeatureCollection" else None
    if not fc:
        fc = constraint.get("geojson") if isinstance(constraint, dict) else None
    if not fc or fc.get("type") != "FeatureCollection":
        fc = {"type": "FeatureCollection", "features": []}
    processed = []
    for f in fc.get("features", []):
        props = f.get("properties") or {}
        c_type = props.get("constraintType") or ""
        default_fill, default_opacity, default_stroke, default_width = CONSTRAINT_COLORS.get(
            c_type, ("transparent", 0, "transparent", 0))
        fill_color = props.get("fillColor") or props.get("fill_color") or default_fill
        fill_opacity = props.get("fillOpacity", props.get("fill_opacity"))
        stroke_color = props.get("strokeColor") or props.get("stroke_color") or default_stroke
        stroke_width = props.get("strokeWidth", props.get("stroke_width"))
        geometry = f.get("geometry")
        if c_type == "buildable":
            geometry = _despike_buildable(geometry)
        processed.append(
            {
                "type": "Feature",
                "geometry": geometry,
                "properties": {
                    **props,
                    "fillColor": fill_color,
                    "fillOpacity": default_opacity if fill_opacity is None else fill_opacity,
                    "strokeColor": stroke_color,
                    "strokeWidth": default_width if stroke_width is None else stroke_width,
                },
            }
        )
    return {"type": "FeatureCollection", "features": processed}


def _process_protected_species(data: Dict[str, Any], geojson: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Process protected species: add 25-mile buffer + species features."""
    species_list = data.get("species") or []

    def _area(item: Dict[str, Any]) -> float:
        try:
            from shapely.geometry import shape

            geom = item.get("geometry")
            if not geom:
                return 0.0
            return float(shape(geom).area)
        except Exception:
            return 0.0

    filtered = [s for s in species_list if isinstance(s, dict) and s.get("geometry")]
    # Frontend sorts largest first (smaller features render on top).
    filtered.sort(key=_area, reverse=True)

    def _species_name(props: Dict[str, Any]) -> str:
        return (
            props.get("common_name")
            or props.get("scientific_name")
            or "Unknown Species"
        )

    unique_species = sorted({_species_name((s.get("properties") or {})) for s in filtered})
    species_palette = [
        "#FF0000", "#00FF00", "#0000FF", "#FF00FF", "#00FFFF",
        "#FFFF00", "#FF8800", "#8800FF", "#00FF88", "#FF0088",
        "#88FF00", "#0088FF", "#FF4444", "#44FF44", "#4444FF",
    ]
    color_map: Dict[str, str] = {
        name: species_palette[i % len(species_palette)] for i, name in enumerate(unique_species)
    }

    species_features = []
    for s in filtered:
        props = s.get("properties") or {}
        species_name = _species_name(props)
        assigned_color = color_map.get(species_name, "#CCCCCC")
        species_features.append(
            {
                "type": "Feature",
                "geometry": s.get("geometry"),
                "properties": {
                    **props,
                    "speciesIdentifier": species_name,
                    "assignedColor": assigned_color,
                    "fillColor": assigned_color,
                    "fillOpacity": 0.6,
                    "strokeColor": assigned_color,
                    "strokeWidth": 2,
                    "isBuffer": False,
                },
            }
        )
    buffer_geom = _buffer_miles_geojson(geojson, 25)
    if buffer_geom:
        species_features.append(
            {
                "type": "Feature",
                "geometry": buffer_geom,
                "properties": {"isBuffer": True},
            }
        )
    return [{"type": "FeatureCollection", "features": species_features}]


# Species colours by sorted name, shared with the web table (ProtectedSpeciesAnalysis.tsx) and the PDF table.
SPECIES_PALETTE = [
    "#FF0000", "#00FF00", "#0000FF", "#FF00FF", "#00FFFF",
    "#FFFF00", "#FF8800", "#8800FF", "#00FF88", "#FF0088",
    "#88FF00", "#0088FF", "#FF4444", "#44FF44", "#4444FF",
]


def species_colors(names: List[str]) -> Dict[str, str]:
    """Species name -> map colour, assigned in sorted name order (as the map legend draws them)."""
    return {name: SPECIES_PALETTE[i % len(SPECIES_PALETTE)] for i, name in enumerate(sorted(set(names)))}


def _build_protected_species_legend(data: Dict[str, Any]) -> Dict[str, Any]:
    """Build dynamic protected-species legend similar to frontend."""
    species_list = data.get("species") or []
    names = sorted(
        {
            (s.get("properties") or {}).get("common_name")
            or (s.get("properties") or {}).get("scientific_name")
            or "Unknown Species"
            for s in species_list
            if isinstance(s, dict)
        }
    )
    colors_by_name = species_colors(names)
    items: List[Dict[str, Any]] = [{"color": colors_by_name[name], "label": name} for name in names]
    items.append({"color": "#FFD700", "label": "25-Mile Buffer Zone", "isStroke": True, "isDashed": True})
    return {"title": "Protected Species", "items": items}


def _process_hurricanes(_data: Any, geojson: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Process hurricanes: 30nm buffer around AOI centroid."""
    buffer_geom = _buffer_geojson(geojson, HURRICANE_BUFFER_KM)
    if not buffer_geom:
        return [{"type": "FeatureCollection", "features": []}]
    return [
        {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "geometry": buffer_geom,
                    "properties": {"bufferType": "hurricane-30nm"},
                }
            ],
        }
    ]


def _build_soil_farmland_legend(data: Dict[str, Any], max_items: int = 8) -> Optional[Dict[str, Any]]:
    """Build compact farmland legend using only classes present in current map data."""
    overlay = _extract_generic_overlay("soil_survey", data, "farmland_classification")
    if not overlay or not overlay.get("features"):
        return None

    items: List[Dict[str, Any]] = []
    seen_labels: set = set()
    for feature in overlay.get("features", []):
        props = feature.get("properties") or {}
        raw = props.get("farmlndcl")
        if raw is None:
            raw = props.get("farmland_classification")
        label = str(raw).strip() if raw is not None else "Not rated or not available"
        if not label:
            label = "Not rated or not available"
        if label in seen_labels:
            continue
        seen_labels.add(label)
        items.append({"color": _soil_color(feature, "farmland_classification"), "label": label})

    if not items:
        return None

    if len(items) > max_items:
        remaining = len(items) - max_items
        items = items[:max_items]
        items.append({"color": "#A2A2A2", "label": f"+ {remaining} more classes"})

    return {"title": "Farmland Classification", "items": items}


def _hurricane_tile_url_template() -> str:
    """Vector tile URL for NOAA hurricane segments (proxied through EPSA backend)."""
    base = os.getenv("HURRICANE_TILE_BASE_URL", "https://epsa.app/backend/api/v1").rstrip("/")
    return f"{base}/hurricane/tiles/{{z}}/{{x}}/{{y}}.pbf"


def _get_hurricane_storm_ids(data: Dict[str, Any]) -> List[str]:
    """Extract hurricane storm IDs used to filter NOAA track tiles."""
    storms = data.get("storms") if isinstance(data.get("storms"), list) else []
    if not storms and isinstance(data.get("hurricaneTableData"), list):
        storms = data.get("hurricaneTableData") or []

    storm_ids: List[str] = []
    seen: set = set()
    for storm in storms:
        if not isinstance(storm, dict):
            continue
        sid = None
        for key in ("stormID", "storm_id", "stormId", "stormid", "id"):
            val = storm.get(key)
            if val is not None and str(val).strip():
                sid = str(val).strip()
                break
        if sid and sid not in seen:
            seen.add(sid)
            storm_ids.append(sid)
    return storm_ids


def energy_community_fill_color(symbology: Any, stored_fill: Any = None) -> str:
    """Color an energy-community feature from its status label.

    IRS rows use both "Unlikely to Qualify" and "Unlikely Qualifies".
    A stored gray fill must not hide a recognized status.
    """
    label = str(symbology or "").strip().lower()
    if "unlikely" in label and "qualif" in label:
        return "#FF0000"
    if "potential" in label and "qualif" in label:
        return "#F9E39A"
    if "likely" in label and "qualif" in label:
        return "#99E2C1"
    stored = str(stored_fill or "").strip()
    if stored and stored.lower() not in {"#cccccc", "#ccc"}:
        return stored
    return "#CCCCCC"


_LOW_INCOME_LAYER_NAMES = {
    "Additional Selection Criteria  Geographic Option 2  Persistent Poverty County",
    "Additional Selection Criteria  Geographic Option 1  CEJST Energy",
    "Category_1_Eligibility_from_20240901_through",
}


HURRICANE_CATEGORY_COLORS: Dict[str, str] = {
    "H1": "#ffc309",
    "H2": "#ff7209",
    "H3": "#e83b0c",
    "H4": "#e80cae",
    "H5": "#bd00ff",
    "TS": "#6cc343",
    "TD": "#1c54ff",
    "ET": "#ffffff",
    "NR": "#ffffff",
}

_SEGMENT_SS_SCALE_COLOR_EXPR: List[Any] = [
    "match",
    ["upcase", ["coalesce", ["to-string", ["get", "ss_scale"]], ""]],
    "H1", "#ffc309",
    "H2", "#ff7209",
    "H3", "#e83b0c",
    "H4", "#e80cae",
    "H5", "#bd00ff",
    "TS", "#6cc343",
    "TD", "#1c54ff",
    "ET", "#ffffff",
    "NR", "#ffffff",
    "#ffffff",
]


def _normalize_storm_category(raw: Any) -> Optional[str]:
    if raw is None:
        return None
    category = str(raw).strip().upper()
    if not category:
        return None
    if category in HURRICANE_CATEGORY_COLORS:
        return category
    if len(category) == 2 and category[0] == "H" and category[1].isdigit():
        return category
    return None


def _get_hurricane_storm_categories(data: Dict[str, Any]) -> List[tuple[str, str]]:
    """Return (storm_id, table_category) pairs for map coloring."""
    storms = data.get("storms") if isinstance(data.get("storms"), list) else []
    if not storms and isinstance(data.get("hurricaneTableData"), list):
        storms = data.get("hurricaneTableData") or []

    pairs: List[tuple[str, str]] = []
    seen: set = set()
    for storm in storms:
        if not isinstance(storm, dict):
            continue
        sid = None
        for key in ("stormID", "storm_id", "stormId", "stormid", "id"):
            val = storm.get(key)
            if val is not None and str(val).strip():
                sid = str(val).strip()
                break
        if not sid or sid in seen:
            continue
        category = (
            _normalize_storm_category(storm.get("category"))
            or _normalize_storm_category(storm.get("ss_scale"))
            or _normalize_storm_category(storm.get("max_category"))
        )
        if category:
            pairs.append((sid, category))
            seen.add(sid)
    return pairs


def _hurricane_line_color_expression(data: Dict[str, Any]) -> List[Any]:
    """Color tracks by storm table category; fall back to segment ss_scale."""
    pairs = _get_hurricane_storm_categories(data)
    if not pairs:
        return _SEGMENT_SS_SCALE_COLOR_EXPR

    expr: List[Any] = ["match", ["get", "stormid"]]
    for sid, category in pairs:
        expr.extend([sid, HURRICANE_CATEGORY_COLORS.get(category, "#ffffff")])
    expr.append(_SEGMENT_SS_SCALE_COLOR_EXPR)
    return expr


# Legend data (matches frontend Legend.tsx getLegendData) - section/tab -> {title, items}
# Quality of Life: the AHJ AreaVibes rates, and the unrated AHJ containing or nearest to the site.
QOL_EVALUATED_COLOR = "#8E24AA"
QOL_AHJ_COLOR = "#00897B"

LEGEND_DATA: Dict[Tuple[str, Optional[str]], Dict[str, Any]] = {
    ("land_ownership_details", None): {
        "title": "Map Boundaries",
        "items": [
            {"color": "#FF8C00", "label": "Property Boundaries", "isStroke": True},
            {"color": "#0066CC", "label": "User-Defined Areas", "isStroke": True},
        ],
    },
    ("quality_of_life", None): {"title": "Authority Having Jurisdiction", "items": [
        {"color": QOL_EVALUATED_COLOR, "label": "AHJ Evaluated (AreaVibes)"},
        {"color": QOL_AHJ_COLOR, "label": "AHJ Containing / Nearest to the Site"},
    ]},
    ("executive_summary", None): {"title": "Site Location", "items": [{"color": "#FF8C00", "label": "Project Area", "isStroke": True}]},
    ("topography", None): {"title": "Slope Classes", "items": [{"color": "#32CD32", "label": "< 10 %"}, {"color": "#FFD700", "label": "10–15 %"}, {"color": "#FF0000", "label": "> 15 %"}]},
    ("environmental_due_diligence", "federal-wetlands"): {"title": "Federal Wetlands Types", "items": [{"color": "#007C88", "label": "Estuarine and Marine Deepwater"}, {"color": "#66C2A5", "label": "Estuarine and Marine Wetland"}, {"color": "#7FC31C", "label": "Freshwater Emergent Wetland"}, {"color": "#008837", "label": "Freshwater Forested/Shrub Wetland"}, {"color": "#688CC0", "label": "Freshwater Pond"}, {"color": "#13007C", "label": "Lake"}, {"color": "#B28653", "label": "Other"}, {"color": "#0190BF", "label": "Riverine"}]},
    ("environmental_due_diligence", "state-wetlands"): {"title": "State Wetlands Types", "items": [{"color": "#007C88", "label": "Estuarine and Marine Deepwater"}, {"color": "#66C2A5", "label": "Estuarine and Marine Wetland"}, {"color": "#7FC31C", "label": "Freshwater Emergent Wetland"}, {"color": "#008837", "label": "Freshwater Forested/Shrub Wetland"}, {"color": "#688CC0", "label": "Freshwater Pond"}, {"color": "#13007C", "label": "Lake"}, {"color": "#B28653", "label": "Other"}, {"color": "#0190BF", "label": "Riverine"}]},
    ("environmental_due_diligence", "fema"): {"title": "FEMA Flood Zones", "items": REPORT_LEGEND_ITEMS},
    ("environmental_due_diligence", "te-species"): {"title": "T&E Species Critical Habitats", "items": [{"color": "#FF4444", "label": "Critical Habitat Present"}, {"color": "#FFD700", "label": "5-Mile Buffer Zone", "isStroke": True, "isDashed": True}]},
    ("environmental_due_diligence", "archaeological"): {"title": "National Register of Historic Places", "items": [{"color": "#FF8C00", "label": "Historic Property (NRHP)"}, {"color": "#FFD700", "label": "2-Mile Buffer Zone", "isStroke": True, "isDashed": True}]},
    ("environmental_due_diligence", "archaeological-state"): {"title": "State Historic Inventory", "items": [{"color": "#E53935", "label": "State Historic Property"}, {"color": "#FFD700", "label": "2-Mile Buffer Zone", "isStroke": True, "isDashed": True}]},
    ("environmental_due_diligence", "conservation"): {"title": "Conservation Easements", "items": [{"color": "#4A90E2", "label": "Conservation Easement"}, {"color": "#FFD700", "label": "2-Mile Buffer Zone", "isStroke": True, "isDashed": True}]},
    ("environmental_due_diligence", "land-cover"): {"title": "NLCD Land Cover", "items": [{"color": "#466B9F", "label": "Open Water"}, {"color": "#D1DEF8", "label": "Perennial Ice/Snow"}, {"color": "#DEC5C5", "label": "Developed, Open Space"}, {"color": "#D99282", "label": "Developed, Low Intensity"}, {"color": "#EB0000", "label": "Developed, Medium Intensity"}, {"color": "#AB0000", "label": "Developed, High Intensity"}, {"color": "#B3AC9F", "label": "Barren Land"}, {"color": "#68AB5F", "label": "Deciduous Forest"}, {"color": "#1C5F2C", "label": "Evergreen Forest"}, {"color": "#B5C58F", "label": "Mixed Forest"}, {"color": "#CCB879", "label": "Shrub/Scrub"}, {"color": "#DFDFC2", "label": "Grassland/Herbaceous"}, {"color": "#DCD939", "label": "Pasture/Hay"}, {"color": "#AB6C28", "label": "Cultivated Crops"}, {"color": "#B8D9EB", "label": "Woody Wetlands"}, {"color": "#6C9FB8", "label": "Emergent Herbaceous Wetlands"}]},
    ("soil_survey", "soil-analysis"): {"title": "Soil Map Units", "items": [{"color": "#FFA500", "label": "Map Unit Boundaries", "isStroke": True}]},
    ("soil_survey", "corrosivity"): {"title": "Corrosivity Potential", "items": [{"color": "#FF0000", "label": "High"}, {"color": "#FFFF00", "label": "Moderate"}, {"color": "#00FF00", "label": "Low"}, {"color": "#cccccc", "label": "Not rated or not available"}]},
    ("soil_survey", "ph"): {"title": "Soil pH (1:1 H2O)", "items": [{"color": "#FF0000", "label": "< 3.5 (Ultra acid)"}, {"color": "#FF8000", "label": "3.5-4.5"}, {"color": "#FFA500", "label": "4.5-5.1"}, {"color": "#FFD700", "label": "5.1-5.6"}, {"color": "#FFFF00", "label": "5.6-6.1"}, {"color": "#ADFF2F", "label": "6.1-6.6"}, {"color": "#00FF00", "label": "6.6-7.4"}, {"color": "#00FFFF", "label": "7.4-7.9"}, {"color": "#0080FF", "label": "7.9-8.5"}, {"color": "#0000FF", "label": "8.5-9.1"}, {"color": "#8000FF", "label": ">= 9.1"}, {"color": "#FFFFFF", "label": "Not rated or not available"}]},
    ("soil_survey", "hydric"): {"title": "Hydric Soil Percentage", "items": [{"color": "#FF0000", "label": "100%"}, {"color": "#FFA500", "label": "66-99%"}, {"color": "#FFFF00", "label": "33-65%"}, {"color": "#00FF00", "label": "1-32%"}, {"color": "#00FFFF", "label": "0%"}, {"color": "#FFFFFF", "label": "Not rated or not available"}]},
    ("soil_survey", "kfactor"): {"title": "K-Factor (Soil Erodibility)", "items": [{"color": "#FF0000", "label": "0.02"}, {"color": "#FF4000", "label": "0.05"}, {"color": "#FF8000", "label": "0.10"}, {"color": "#FFA500", "label": "0.15"}, {"color": "#FFD700", "label": "0.17"}, {"color": "#FFFF00", "label": "0.20"}, {"color": "#80FF00", "label": "0.24"}, {"color": "#00FF00", "label": "0.28"}, {"color": "#00FFB0", "label": "0.32"}, {"color": "#00FFFF", "label": "0.37"}, {"color": "#0080FF", "label": "0.43"}, {"color": "#0000FF", "label": "0.49"}, {"color": "#4000FF", "label": "0.55"}, {"color": "#8000FF", "label": "0.64"}, {"color": "#FFFFFF", "label": "Not rated or not available"}]},
    ("soil_survey", "flooding"): {"title": "Flooding Frequency Class", "items": [{"color": "#FF0000", "label": "None"}, {"color": "#FFA500", "label": "Very rare"}, {"color": "#FFFF00", "label": "Rare"}, {"color": "#00FF00", "label": "Occasional"}, {"color": "#00FFFF", "label": "Common"}, {"color": "#0000FF", "label": "Frequent"}, {"color": "#8000FF", "label": "Very frequent"}, {"color": "#FFFFFF", "label": "Not rated or not available"}]},
    ("soil_survey", "hydrologic_group"): {"title": "Hydrologic Soil Group", "items": [{"color": "#f3adf3", "label": "A - High Infiltration / Low Runoff"}, {"color": "#afafe9", "label": "B - Moderate Infiltration"}, {"color": "#afdede", "label": "C - Slow Infiltration"}, {"color": "#fdaaaa", "label": "D - Very Slow Infiltration / High Runoff"}, {"color": "#afd4af", "label": "A/D - High Infiltration (if drained)"}, {"color": "#bfaaaa", "label": "B/D - Moderate Infiltration (if drained)"}, {"color": "#c9c9ad", "label": "C/D - Slow Infiltration (if drained)"}, {"color": "#ededed", "label": "Not rated or not available"}]},
    ("soil_survey", "water_table"): {"title": "Depth to Water Table (cm)", "items": [{"color": "#fc7e7f", "label": "0 - 25"}, {"color": "#fcd77e", "label": "25 - 50"}, {"color": "#f4fdae", "label": "50 - 100"}, {"color": "#c3f9eb", "label": "100 - 150"}, {"color": "#adcbff", "label": "150 - 200"}, {"color": "#807ffe", "label": "> 200"}, {"color": "#ededed", "label": "Not rated or not available"}]},
    ("soil_survey", "bedrock_depth"): {"title": "Depth to Bedrock (cm)", "items": [{"color": "#fc7e7f", "label": "0 - 25"}, {"color": "#fcd77e", "label": "25 - 50"}, {"color": "#f4fdae", "label": "50 - 100"}, {"color": "#c3f9eb", "label": "100 - 150"}, {"color": "#adcbff", "label": "150 - 200"}, {"color": "#807ffe", "label": "> 200"}, {"color": "#ededed", "label": "Not rated or not available"}]},
    ("soil_survey", "farmland_classification"): {"title": "Farmland Classification", "items": [{"color": "#98e598", "label": "All areas are prime farmland"}, {"color": "#a2c0d9", "label": "Farmland of local importance"}, {"color": "#ffb280", "label": "Farmland of local importance, if irrigated"}, {"color": "#80ffff", "label": "Farmland of statewide importance"}, {"color": "#99b2ff", "label": "Farmland of statewide importance, if drained"}, {"color": "#d5ff82", "label": "Farmland of statewide importance, if drained and protected/not frequently flooded"}, {"color": "#ffcc80", "label": "Farmland of statewide importance, if irrigated"}, {"color": "#80bf80", "label": "Farmland of statewide importance, if irrigated and drained"}, {"color": "#bf8080", "label": "Farmland of statewide importance, if irrigated and protected/not frequently flooded"}, {"color": "#b2b2cc", "label": "Farmland of statewide importance, if irrigated and reclaimed of salts/sodium"}, {"color": "#ffcce5", "label": "Farmland of statewide importance, if irrigated and IxC <= 60"}, {"color": "#ff80ff", "label": "Farmland of statewide importance, if protected/not frequently flooded"}, {"color": "#ccb280", "label": "Farmland of statewide importance, if warm enough"}, {"color": "#80c3bb", "label": "Farmland of statewide importance, if warm enough and drained/protected"}, {"color": "#80dfff", "label": "Farmland of unique importance"}, {"color": "#ff8080", "label": "Not prime farmland"}, {"color": "#80fccc", "label": "Prime farmland if drained"}, {"color": "#ffeb80", "label": "Prime farmland if drained and protected/not frequently flooded"}, {"color": "#ffff80", "label": "Prime farmland if irrigated"}, {"color": "#d29494", "label": "Prime farmland if irrigated and drained"}, {"color": "#dbd9b8", "label": "Prime farmland if irrigated and protected/not frequently flooded"}, {"color": "#80c5c5", "label": "Prime farmland if irrigated and reclaimed of salts/sodium"}, {"color": "#8fd8d4", "label": "Prime farmland if irrigated and IxC <= 60"}, {"color": "#bfff80", "label": "Prime farmland if protected/not frequently flooded"}, {"color": "#ffecdc", "label": "Prime farmland if subsoiled removing root-inhibiting layer"}, {"color": "#ededed", "label": "Not rated or not available"}]},
    ("financial_incentives", "low-income"): {"title": "Low-Income Community Analysis", "items": [{"color": "#84b69a", "label": "Category 1 Eligibility"}, {"color": "#d3c3dd", "label": "Additional Selection Criteria Geographic Option 1 CEJST Energy"}, {"color": "#814b94", "label": "Additional Selection Criteria Geographic Option 2 Persistent Poverty County"}]},
    ("financial_incentives", "energy-community"): {"title": "Energy Community", "items": [{"color": "#99E2C1", "label": "Likely Qualifies"}, {"color": "#F9E39A", "label": "Potentially Qualifies"}, {"color": "#FF0000", "label": "Unlikely to Qualify"}]},
    ("hurricanes", None): {"title": "Hurricane Track Categories", "items": [{"color": "#bd00ff", "label": "Category 5 (H5)", "isStroke": True}, {"color": "#e80cae", "label": "Category 4 (H4)", "isStroke": True}, {"color": "#e83b0c", "label": "Category 3 (H3)", "isStroke": True}, {"color": "#ff7209", "label": "Category 2 (H2)", "isStroke": True}, {"color": "#ffc309", "label": "Category 1 (H1)", "isStroke": True}, {"color": "#6cc343", "label": "Tropical Storm (TS)", "isStroke": True}, {"color": "#1c54ff", "label": "Tropical Depression (TD)", "isStroke": True}, {"color": "#ffffff", "label": "Extratropical (ET)", "isStroke": True}, {"color": "#ffffff", "label": "N/A", "isStroke": True}, {"color": "#FFD700", "label": "Analysis Buffer", "isStroke": True, "isDashed": True}]},
    ("constraint_map_analysis", None): {"title": "Constraint Map Layers", "items": [{"color": "#0066CC", "label": "Wetlands"}, {"color": "#87CEEB", "label": "Floodlands"}, {"color": "#FF8C00", "label": "Buildable Areas"}]},
    ("electrical", "service-territory"): {"title": "Service Territories", "items": [{"color": "#FF0000", "label": "Service Territory 1"}, {"color": "#00FF00", "label": "Service Territory 2"}, {"color": "#0000FF", "label": "Service Territory 3"}]},
    ("electrical", "distribution"): {"title": "Distribution Infrastructure", "items": [{"color": "#00FF00", "label": "Hosting Capacity Available"}, {"color": "#FF0000", "label": "No Hosting Capacity"}, {"color": "#FFD700", "label": "1-Mile Buffer Zone", "isStroke": True, "isDashed": True}]},
    ("electrical", "distribution-bess"): {"title": "BESS Distribution Lines", "items": [{"color": "#7C3AED", "label": "BESS (lines and areas)", "isStroke": True}, {"color": "#FFD700", "label": "1-Mile Buffer Zone", "isStroke": True, "isDashed": True}]},
    ("electrical", "distribution-bess-charging"): {"title": "BESS Distribution Lines", "items": [{"color": "#7C3AED", "label": "BESS (lines and areas)", "isStroke": True}, {"color": "#FFD700", "label": "1-Mile Buffer Zone", "isStroke": True, "isDashed": True}]},
    ("electrical", "distribution-bess-discharging"): {"title": "BESS Distribution Lines", "items": [{"color": "#7C3AED", "label": "BESS (lines and areas)", "isStroke": True}, {"color": "#FFD700", "label": "1-Mile Buffer Zone", "isStroke": True, "isDashed": True}]},
    ("electrical", "transmission"): {"title": "Transmission Infrastructure", "items": [{"color": "#00FF00", "label": "Transmission Lines (within 5 mi)", "isStroke": True}, {"color": "#FFD700", "label": "5-Mile Buffer Zone", "isStroke": True, "isDashed": True}]},
    ("electrical", "substations"): {"title": "Electrical Substations", "items": [{"color": "#FFD700", "label": "Electrical Substations"}, {"color": "#FFD700", "label": "5-Mile Buffer Zone", "isStroke": True, "isDashed": True}]},
    ("power_plants", None): {"title": "Power Plants", "items": [
        {"color": "#1E90FF", "label": "Power Plant"},
        {"icon": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABMAAAATCAMAAABFjsb+AAAAOVBMVEUBYElHcEwBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYElS3IOjAAAAE3RSTlPZANfDHD2XqU5XMioFsrjOhHdrPOtUOgAAAJJJREFUGNNN0FESgCAIBNAVNdE0q/sfNkWo+HLe7ICzqHxF981+54DocfBHifoNJoLnl0A4ETYiUhQ6ItzElVRyGE9NGk3T5GUkVmUnSElsJccsUnPcZ/KsPytJcj5/VsZ66oJVrbRxseXNECuFFtehidBUtOsDsScj+zxLL80aFDxRGqXy9he27jNqyfuv58CxPgpOBXYrrVrcAAAAAElFTkSuQmCC", "label": "Wind Turbine"},
        {"color": "#FFD700", "label": "Search Radius", "isStroke": True, "isDashed": True},
    ]},
    ("gas_pipelines", None): {"title": "Gas Pipelines", "items": [{"color": "#1E3A8A", "label": "Interstate"}, {"color": "#3B82F6", "label": "Intrastate"}, {"color": "#FFD700", "label": "Search Radius", "isStroke": True, "isDashed": True}]},
    ("existing_datacenters", None): {"title": "Existing Datacenters", "items": [{"color": "#9B59B6", "label": "Datacenter"}, {"color": "#FFD700", "label": "Search Radius", "isStroke": True, "isDashed": True}]},
    ("waterbodies", None): {"title": "Waterbodies", "items": [{"color": "#0066CC", "label": "Waterbody"}, {"color": "#FFD700", "label": "Search Radius", "isStroke": True, "isDashed": True}]},
    ("aviation_communication_compliance", None): {"title": "Aviation & Communication", "items": [{"color": "#FFD700", "label": "Search Radius", "isStroke": True, "isDashed": True}]},
    ("aviation_communication_compliance", "fcc"): {"title": "FCC Stations", "items": [{"color": "#9B59B6", "label": "TV Station"}, {"color": "#42F5B3", "label": "FM Station"}, {"color": "#FFA500", "label": "AM Station"}, {"color": "#FF1493", "label": "ASR Tower"}, {"color": "#FFD700", "label": "Search Radius (2 miles)", "isStroke": True, "isDashed": True}]},
}


# Layer group configs: list of (geojson_source, layer_style)
# Each item: {"data": GeoJSON, "paint": {...}, "line": {...}, "symbol": {...}}
LAND_OWNERSHIP_LAYERS = [
    {"paint": {"fill-color": "#FF8C00", "fill-opacity": 0.2}, "line": {"line-color": "#FF8C00", "line-width": 3}, "symbol": {"layout": {"text-field": ["concat", "P", ["get", "parcel_number"]], "text-size": 12, "text-anchor": "center", "symbol-placement": "point"}, "paint": {"text-color": "#333333", "text-halo-color": "#FFFFFF", "text-halo-width": 2}}},
    {"paint": {"fill-color": "#0066CC", "fill-opacity": 0.2}, "line": {"line-color": "#0066CC", "line-width": 3}},
]

# Highlight color for the selected parcel in per-parcel land-ownership screenshots
PARCEL_HIGHLIGHT_COLOR = "#E11D48"


def _land_ownership_parcel_style(highlight_parcel_number: Optional[int]) -> Dict[str, Any]:
    """Parcel layer style for land ownership.

    Without a highlight, returns the default orange style (unchanged behavior).
    With a highlight, the selected parcel (by parcel_number) is emphasized in red
    while the others are dimmed, keeping full-AOI context.
    """
    if not highlight_parcel_number:
        return LAND_OWNERSHIP_LAYERS[0]

    n = int(highlight_parcel_number)
    is_target = ["==", ["get", "parcel_number"], n]
    return {
        "paint": {
            "fill-color": ["case", is_target, PARCEL_HIGHLIGHT_COLOR, "#FF8C00"],
            "fill-opacity": ["case", is_target, 0.4, 0.08],
        },
        "line": {
            "line-color": ["case", is_target, PARCEL_HIGHLIGHT_COLOR, "#FF8C00"],
            "line-width": ["case", is_target, 5, 1.5],
            "line-opacity": ["case", is_target, 1.0, 0.5],
        },
        "symbol": {
            "layout": {
                "text-field": ["concat", "P", ["get", "parcel_number"]],
                "text-size": ["case", is_target, 16, 11],
                "text-anchor": "center",
                "symbol-placement": "point",
            },
            "paint": {
                "text-color": ["case", is_target, PARCEL_HIGHLIGHT_COLOR, "#666666"],
                "text-halo-color": "#FFFFFF",
                "text-halo-width": 2,
            },
        },
    }


def _build_land_ownership_highlight_legend(highlight_parcel_number: int) -> Dict[str, Any]:
    """Legend for a per-parcel land-ownership screenshot (selected parcel emphasized)."""
    return {
        "title": "Map Boundaries",
        "items": [
            {"color": PARCEL_HIGHLIGHT_COLOR, "label": f"Selected Parcel (P{int(highlight_parcel_number)})", "isStroke": True},
            {"color": "#FF8C00", "label": "Other Property Boundaries", "isStroke": True},
            {"color": "#0066CC", "label": "User-Defined Areas", "isStroke": True},
        ],
    }
BATTERY_LAYERS = [
    {"paint": {"fill-color": "#2563EB", "fill-opacity": 0.4}, "line": {"line-color": "#1E40AF", "line-width": 1.5}},
    {"paint": {"fill-color": "#9CA3AF", "fill-opacity": 0.35}},
    {"line": {"line-color": "#10B981", "line-width": 2}},
]
PROTECTED_SPECIES_LAYERS = [
    {"line": {"line-color": "#FFD700", "line-width": 4, "line-dasharray": [2, 2], "line-opacity": 0.8}, "filter": ["==", ["get", "isBuffer"], True]},
    {"paint": {"fill-color": ["get", "fillColor"], "fill-opacity": ["get", "fillOpacity"]}, "line": {"line-color": ["get", "strokeColor"], "line-width": ["get", "strokeWidth"]}, "filter": ["!=", ["get", "isBuffer"], True]},
    {"symbol": {"layout": {"text-field": ["coalesce", ["get", "common_name"], ["get", "scientific_name"], "Unknown Species"], "text-size": 13, "text-anchor": "center", "symbol-placement": "point", "text-max-width": 12, "text-allow-overlap": False}, "paint": {"text-color": "#000000", "text-halo-color": "#FFFFFF", "text-halo-width": 3}}, "filter": ["!=", ["get", "isBuffer"], True]},
]
HURRICANE_LAYERS = [
    {"line": {"line-color": "#FFFF00", "line-width": 2, "line-opacity": 0.8, "line-dasharray": [2, 2]}},
]


def build_map_config(
    section_id: str,
    tab_id: Optional[str],
    geojson: Dict[str, Any],
    section_data: Optional[Dict[str, Any]],
    token: str,
    style_url: str,
    highlight_parcel_number: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Build map config for screenshot capture. Matches frontend useSectionLayers/sectionConfigs.
    Returns config dict for MAP_CAPTURE_HTML template.

    highlight_parcel_number: when set (land_ownership_details), the parcel with this
    parcel_number is emphasized while others are dimmed, for per-parcel screenshots.
    """
    data = (section_data or {}).get("data") if isinstance(section_data, dict) else (section_data or {})
    if not isinstance(data, dict):
        data = {}

    logger.debug(f"[SS config] section={section_id} tab={tab_id} data_keys={list(data.keys()) if data else []}")

    bounds = _get_bounds(geojson)
    center = [-98, 39]
    zoom = 10
    buffer_miles = 0

    # Resolve buffer for fitting
    if section_id == "hurricanes":
        buffer_geom = _buffer_geojson(geojson, HURRICANE_BUFFER_KM)
        if buffer_geom:
            bounds = _get_bounds({"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": buffer_geom, "properties": {}}]})
    elif section_id == "protected_species_analysis":
        buffer_miles = 25
    elif is_dataset_tab(section_id, tab_id):
        buffer_miles = _dataset_tab_buffer(data, tab_id, BUFFER_MILES["environmental_due_diligence"].get(tab_id, 0))
    elif section_id == "waterbodies":
        buffer_miles = float(data.get("search_radius_miles") or 2)
    elif section_id == "fiber_optics":
        buffer_miles = 0  # no buffer
    elif tab_id and section_id in BUFFER_MILES:
        buffer_miles = BUFFER_MILES[section_id].get(tab_id, 0)
    elif section_id in ("power_plants", "existing_datacenters", "gas_pipelines", "aviation_communication_compliance"):
        buffer_miles = float(data.get("search_radius_miles") or 0)
    if section_id == "aviation_communication_compliance" and tab_id == "fcc":
        fcc_data = (section_data or {}).get("data") if isinstance(section_data, dict) else {}
        buffer_miles = float((fcc_data or {}).get("search_radius_miles") or 0)
    if section_id == "aviation_communication_compliance" and tab_id == "faa-notice-criteria":
        buffer_miles = notice_criteria_radius_miles(notice_criteria_of(data))

    if bounds:
        center = [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2]
        zoom = 12

    if buffer_miles > 0:
        buffer_fc = _resolve_buffer_geom_for_section(geojson, buffer_miles, section_id, tab_id)
        if buffer_fc:
            buf_bounds = _get_bounds({"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": buffer_fc, "properties": {}}]})
            if buf_bounds:
                bounds = buf_bounds

    layers: List[Dict[str, Any]] = []

    if section_id == "land_ownership_details":
        collections = _process_land_ownership(data, geojson)
        for i, fc in enumerate(collections):
            if not fc.get("features"):
                continue
            if i == 0:
                # Parcels layer: apply per-parcel highlight styling when requested.
                style = _land_ownership_parcel_style(highlight_parcel_number)
            else:
                style = LAND_OWNERSHIP_LAYERS[i] if i < len(LAND_OWNERSHIP_LAYERS) else {}
            layers.append({
                "data": fc,
                "paint": style.get("paint"),
                "line": style.get("line"),
                "symbol": style.get("symbol"),
            })
    elif section_id == "battery_sizing":
        collections = _process_battery_sizing(data)
        for i, fc in enumerate(collections):
            if not fc.get("features"):
                continue
            style = BATTERY_LAYERS[i] if i < len(BATTERY_LAYERS) else {}
            layers.append({
                "data": fc,
                "paint": style.get("paint"),
                "line": style.get("line"),
            })
    elif section_id == "constraint_map_analysis":
        constraint_fc = _process_constraint_map(data)
        if constraint_fc and constraint_fc.get("features"):
            layers.append({
                "data": constraint_fc,
                "paint": {"fill-color": ["get", "fillColor"], "fill-opacity": ["get", "fillOpacity"]},
                "line": {"line-color": ["get", "strokeColor"], "line-width": ["get", "strokeWidth"]},
            })
    elif section_id == "protected_species_analysis":
        collections = _process_protected_species(data, geojson)
        fc = collections[0] if collections else {"type": "FeatureCollection", "features": []}
        if fc.get("features"):
            for style in PROTECTED_SPECIES_LAYERS:
                layers.append({
                    "data": fc,
                    "paint": style.get("paint"),
                    "line": style.get("line"),
                    "symbol": style.get("symbol"),
                    "filter": style.get("filter"),
                })
    elif section_id == "hurricanes":
        # Hurricanes: NOAA vector-tile tracks filtered by storm IDs + 30nm analysis buffer.
        storm_ids = _get_hurricane_storm_ids(data)
        if storm_ids:
            layers.append(
                {
                    "vectorSource": {
                        "tiles": [_hurricane_tile_url_template()],
                        "scheme": "xyz",
                    },
                    "sourceLayer": "spatial.segments",
                    "filter": ["in", ["get", "stormid"], ["literal", storm_ids]],
                    "line": {
                        "line-width": 4,
                        "line-color": _hurricane_line_color_expression(data),
                    },
                }
            )

        collections = _process_hurricanes(data, geojson)
        for fc in collections:
            if fc.get("features"):
                layers.append(
                    {
                        "data": fc,
                        "line": {"line-color": "#FFD700", "line-width": 2, "line-opacity": 0.8, "line-dasharray": [2, 2]},
                    }
                )
    elif section_id == "topography":
        # Slope-based colors + labels (matches frontend sectionConfigs slope-fill + slope-labels)
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            layers.append({
                "data": overlay,
                "paint": {
                    "fill-color": [
                        "match", ["get", "slopeType"],
                        "lt10", "#32CD32",
                        "gt10to15", "#FFD700",
                        "gt15", "#FF0000",
                        "#808080"
                    ],
                    "fill-opacity": 1,
                },
                "symbol": {
                    "layout": {
                        "text-field": [
                            "match", ["get", "slopeType"],
                            "lt10", "< 10%",
                            "gt10to15", "10-15%",
                            "gt15", "> 15%",
                            ""
                        ],
                        "text-size": 12,
                        "text-anchor": "center",
                        "symbol-placement": "point",
                        "text-allow-overlap": False,
                        "text-ignore-placement": False,
                    },
                    "paint": {
                        "text-color": "#333333",
                        "text-halo-color": "#FFFFFF",
                        "text-halo-width": 2,
                    },
                },
            })
    elif section_id == "environmental_due_diligence" and tab_id in ("federal-wetlands", "state-wetlands"):
        # Wetland-type-based colors + labels (PEM1E etc from attribute/wetland_id)
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            wetland_paint = _build_wetland_paint()
            wetland_symbol = {
                "layout": {
                    "text-field": ["coalesce", ["get", "attribute"], ["get", "ATTRIBUTE"], ["get", "wetland_id"], ["get", "WETLAND_ID"], ["get", "wetland_code"], ""],
                    "text-size": 12,
                    "text-anchor": "center",
                    "symbol-placement": "point",
                    "text-allow-overlap": False,
                },
                "paint": {"text-color": "#FFFFFF", "text-halo-color": "#000000", "text-halo-width": 2},
            }
            layers.append({"data": overlay, "paint": wetland_paint, "symbol": wetland_symbol})
    elif section_id == "environmental_due_diligence" and tab_id == "land-cover":
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            layers.append({
                "data": overlay,
                "paint": {
                    "fill-color": ["coalesce", ["get", "fillColor"], "#808080"],
                    "fill-opacity": ["coalesce", ["get", "fillOpacity"], 0.85],
                },
            })
    elif section_id == "environmental_due_diligence" and tab_id == "fema":
        # FEMA flood zones: coloured by floodland SLD rule (matches frontend)
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            features = [
                {
                    **f,
                    "properties": {
                        **(f.get("properties") or {}),
                        "fillColor": flood_zone_report_color(
                            (f.get("properties") or {}).get("fld_zone"),
                            (f.get("properties") or {}).get("zone_subty"),
                        ),
                    },
                }
                for f in overlay["features"]
            ]
            layers.append({
                "data": {**overlay, "features": features},
                "paint": {
                    "fill-color": ["get", "fillColor"],
                    "fill-opacity": FLOOD_ZONE_FILL_OPACITY,
                },
            })
    elif section_id == "environmental_due_diligence" and tab_id == "te-species":
        # T&E species: yellow dashed 5-mi buffer + red habitat polygons (matches frontend)
        buffer_geom = _buffer_miles_geojson(geojson, 5)
        if buffer_geom:
            buffer_fc = {
                "type": "FeatureCollection",
                "features": [{"type": "Feature", "geometry": buffer_geom, "properties": {"isBuffer": True}}],
            }
            layers.append(
                {
                    "data": buffer_fc,
                    "line": {
                        "line-color": "#FFD700",
                        "line-width": 3,
                        "line-dasharray": [2, 2],
                        "line-opacity": 0.8,
                    },
                }
            )
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            layers.append({"data": overlay, "paint": {"fill-color": "#FF4444", "fill-opacity": 0.6}})
            layers.append({"data": overlay, "line": {"line-color": "#AA0000", "line-width": 2}})
    elif section_id == "environmental_due_diligence" and tab_id in (
        "archaeological",
        "archaeological-state",
    ):
        # National (orange) and state (green) maps share the 2-mi buffer.
        feature_color = "#E53935" if tab_id == "archaeological-state" else "#FF8C00"
        buffer_geom = _buffer_miles_geojson(geojson, 2)
        if buffer_geom:
            buffer_fc = {
                "type": "FeatureCollection",
                "features": [{"type": "Feature", "geometry": buffer_geom, "properties": {"isBuffer": True}}],
            }
            layers.append(
                {
                    "data": buffer_fc,
                    "line": {
                        "line-color": "#FFD700",
                        "line-width": 3,
                        "line-dasharray": [2, 2],
                        "line-opacity": 0.8,
                    },
                }
            )
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            layers.append(
                {
                    "data": overlay,
                    "paint": {"fill-color": feature_color, "fill-opacity": 0.6},
                    "filter": ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], True, False],
                }
            )
            layers.append(
                {
                    "data": overlay,
                    "line": {"line-color": feature_color, "line-width": 2},
                    "filter": ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], True, False],
                }
            )
            layers.append(
                {
                    "data": overlay,
                    "circle": {
                        "circle-color": feature_color,
                        "circle-radius": 8,
                        "circle-stroke-color": feature_color,
                        "circle-stroke-width": 2,
                        "circle-opacity": 0.8,
                    },
                    "filter": ["match", ["geometry-type"], ["Point", "MultiPoint"], True, False],
                }
            )
    elif is_dataset_tab(section_id, tab_id):
        features = env_dataset_tab_features(data, tab_id)
        if features:
            layers.extend(_env_dataset_tab_layers(features, tab_id))
    elif section_id == "environmental_due_diligence" and tab_id == "conservation":
        # Conservation: yellow dashed 2-mi buffer + blue features (matches frontend)
        buffer_geom = _buffer_miles_geojson(geojson, 2)
        if buffer_geom:
            buffer_fc = {
                "type": "FeatureCollection",
                "features": [{"type": "Feature", "geometry": buffer_geom, "properties": {"isBuffer": True}}],
            }
            layers.append(
                {
                    "data": buffer_fc,
                    "line": {
                        "line-color": "#FFD700",
                        "line-width": 3,
                        "line-dasharray": [2, 2],
                        "line-opacity": 0.8,
                    },
                }
            )
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            layers.append(
                {
                    "data": overlay,
                    "paint": {"fill-color": "#4A90E2", "fill-opacity": 0.6},
                    "filter": ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], True, False],
                }
            )
            layers.append(
                {
                    "data": overlay,
                    "line": {"line-color": "#2E5BB8", "line-width": 2},
                    "filter": ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], True, False],
                }
            )
            layers.append(
                {
                    "data": overlay,
                    "circle": {
                        "circle-color": "#4A90E2",
                        "circle-radius": 8,
                        "circle-stroke-color": "#2E5BB8",
                        "circle-stroke-width": 2,
                        "circle-opacity": 0.8,
                    },
                    "filter": ["match", ["geometry-type"], ["Point", "MultiPoint"], True, False],
                }
            )
    elif section_id == "soil_survey" and tab_id:
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            if tab_id == "soil-analysis":
                layers.append({"data": overlay, "paint": {"fill-color": "#FFA500", "fill-opacity": 0.0}})
                layers.append({"data": overlay, "line": {"line-color": "#FFA500", "line-width": 2}})
                layers.append(
                    {
                        "data": overlay,
                        "symbol": {
                            "layout": {
                                "text-field": ["coalesce", ["get", "musym"], ""],
                                "text-size": 14,
                                "text-anchor": "top",
                                "text-offset": [0, 0.6],
                                "text-allow-overlap": True,
                            },
                            "paint": {"text-color": "#000000", "text-halo-color": "#ffffff", "text-halo-width": 1.5},
                        },
                    }
                )
            else:
                processed_features = []
                for f in overlay.get("features", []):
                    processed_features.append(
                        {
                            "type": "Feature",
                            "geometry": f.get("geometry"),
                            "properties": {
                                **(f.get("properties") or {}),
                                "fillColor": _soil_color(f, tab_id),
                                "fillOpacity": 0.5,
                                "strokeColor": "#000000",
                                "strokeWidth": 1,
                            },
                        }
                    )
                soil_fc = {"type": "FeatureCollection", "features": processed_features}
                layers.append({"data": soil_fc, "paint": {"fill-color": ["get", "fillColor"], "fill-opacity": ["get", "fillOpacity"]}})
                layers.append({"data": soil_fc, "line": {"line-color": ["get", "strokeColor"], "line-width": ["get", "strokeWidth"]}})
                layers.append(
                    {
                        "data": soil_fc,
                        "symbol": {
                            "layout": {
                                "text-field": ["coalesce", ["get", "musym"], ""],
                                "text-size": 14,
                                "text-anchor": "top",
                                "text-offset": [0, 0.6],
                                "text-allow-overlap": True,
                            },
                            "paint": {"text-color": "#000000", "text-halo-color": "#ffffff", "text-halo-width": 1.5},
                        },
                    }
                )
    elif section_id == "financial_incentives" and tab_id:
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            processed_features: List[Dict[str, Any]] = []

            if tab_id == "low-income":
                low_income_color_map = {
                    "Additional Selection Criteria  Geographic Option 2  Persistent Poverty County": "#814b94",
                    "Additional Selection Criteria  Geographic Option 1  CEJST Energy": "#d3c3dd",
                    "Category_1_Eligibility_from_20240901_through": "#84b69a",
                }
                for f in overlay.get("features", []):
                    props = f.get("properties") or {}
                    if props.get("layer_name") not in _LOW_INCOME_LAYER_NAMES:
                        continue
                    processed_features.append(
                        {
                            "type": "Feature",
                            "geometry": f.get("geometry"),
                            "properties": {
                                **props,
                                "fillColor": low_income_color_map.get(props.get("layer_name"), "#CCCCCC"),
                                "fillOpacity": 0.7,
                                "strokeColor": "#000000",
                                "strokeWidth": 1,
                            },
                        }
                    )
            elif tab_id == "energy-community":
                for f in overlay.get("features", []):
                    props = f.get("properties") or {}
                    processed_features.append(
                        {
                            "type": "Feature",
                            "geometry": f.get("geometry"),
                            "properties": {
                                **props,
                                "fillColor": energy_community_fill_color(
                                    props.get("symbology") or props.get("status"),
                                    props.get("fillColor"),
                                ),
                                "fillOpacity": props.get("fillOpacity", 0.7),
                                "strokeColor": props.get("strokeColor", "#000000"),
                                "strokeWidth": props.get("strokeWidth", 1),
                            },
                        }
                    )
            elif tab_id == "opportunity-zones":
                for f in overlay.get("features", []):
                    props = f.get("properties") or {}
                    processed_features.append(
                        {
                            "type": "Feature",
                            "geometry": f.get("geometry"),
                            "properties": {
                                **props,
                                "fillColor": props.get("fillColor", "#6DE1D2"),
                                "fillOpacity": props.get("fillOpacity", 0.6),
                                "strokeColor": props.get("strokeColor", "#000000"),
                                "strokeWidth": props.get("strokeWidth", 2),
                            },
                        }
                    )

            if processed_features:
                fi_fc = {"type": "FeatureCollection", "features": processed_features}
                layers.append({"data": fi_fc, "paint": {"fill-color": ["get", "fillColor"], "fill-opacity": ["get", "fillOpacity"]}})
                layers.append({"data": fi_fc, "line": {"line-color": ["get", "strokeColor"], "line-width": ["get", "strokeWidth"]}})
    elif section_id == "meteorology_assessment" and tab_id in WIND_ZONE_TABS:
        # National view of the ASCE 7-22 wind speed map with the project marker.
        bounds = _merge_bounds([CONUS_BOUNDS, bounds])
        category = wind_zone_tab_category(data, tab_id)
        if category:
            wind_layer = _wind_speed_image_layer(bounds, category)
            if wind_layer:
                layers.append(wind_layer)
            layers.extend(_wind_special_region_layers(bounds, category))
    elif section_id == "executive_summary":
        # Keep this section branch for parity with old flow; marker is added globally below.
        pass
    elif section_id == "electrical" and tab_id == "service-territory":
        # Service territory colors: red, green, blue by territory name (matches frontend)
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            territory_overlay = _build_service_territory_overlay(overlay) or overlay
            territory_paint = _build_service_territory_paint(territory_overlay)
            if territory_paint:
                layers.append({"data": territory_overlay, "paint": territory_paint})
                layers.append({"data": territory_overlay, "line": {"line-color": ["get", "assignedColor"], "line-width": 4, "line-opacity": 1.0}})
                layers.append({
                    "data": territory_overlay,
                    "symbol": {
                        "layout": {
                            "text-field": ["coalesce", ["get", "service_territory_name"], "Unknown"],
                            "text-size": 14,
                            "text-anchor": "center",
                            "text-allow-overlap": False,
                        },
                        "paint": {"text-color": "#000000", "text-halo-color": "#FFFFFF", "text-halo-width": 2.5},
                    },
                })
            else:
                layers.append({"data": overlay, "paint": {"fill-color": "#FF8C00", "fill-opacity": 0.25}})
            service_bounds = _get_bounds(territory_overlay)
            if service_bounds:
                bounds = service_bounds
    elif section_id == "electrical" and tab_id == "distribution":
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            cap_expr = ["case", [">", ["coalesce", ["get", "hosting_capacity_kw"], 0], 0], "#00FF00", "#FF0000"]
            layers.append({"data": overlay, "line": {"line-color": cap_expr, "line-width": 3, "line-opacity": 1}, "filter": ["match", ["geometry-type"], ["LineString", "MultiLineString"], True, False]})
            layers.append({"data": overlay, "circle": {"circle-radius": 6, "circle-color": cap_expr, "circle-stroke-color": "#000000", "circle-stroke-width": 1}, "filter": ["match", ["geometry-type"], ["Point", "MultiPoint"], True, False]})
            layers.append({"data": overlay, "paint": {"fill-color": cap_expr, "fill-opacity": 0.5}})
    elif section_id == "electrical" and tab_id in (
        "distribution-bess",
        "distribution-bess-charging",
        "distribution-bess-discharging",
    ):
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            # Keep selected BESS features clearly visible in the static report image
            # (same purple as interactive map; higher weight so they survive screenshot compression).
            line_color = "#7C3AED"
            layers.append({
                "data": overlay,
                "line": {"line-color": line_color, "line-width": 4.5, "line-opacity": 1},
                "filter": ["match", ["geometry-type"], ["LineString", "MultiLineString"], True, False],
            })
            layers.append({
                "data": overlay,
                "paint": {"fill-color": line_color, "fill-opacity": 0.55},
                "filter": ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], True, False],
            })
            layers.append({
                "data": overlay,
                "line": {"line-color": line_color, "line-width": 2, "line-opacity": 0.9},
                "filter": ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], True, False],
            })
    elif section_id == "electrical" and tab_id == "transmission":
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            layers.append({"data": overlay, "line": {"line-color": "#00FF00", "line-width": 3, "line-opacity": 1}})
            layers.append({
                "data": overlay,
                "symbol": {
                    "layout": {
                        "text-field": ["concat", ["coalesce", ["get", "owner"], ["get", "owner_name"], "Unknown"], "_", ["coalesce", ["get", "voltage"], ["get", "volt_class"], "0"], "kV"],
                        "text-size": 11,
                        "text-anchor": "center",
                        "symbol-placement": "line",
                        "text-allow-overlap": False,
                    },
                    "paint": {"text-color": "#000000", "text-halo-color": "#FFFFFF", "text-halo-width": 2},
                },
            })
    elif section_id == "electrical" and tab_id == "substations":
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            layers.append({"data": overlay, "paint": {"fill-color": "#FFD700", "fill-opacity": 0.6}})
            layers.append({"data": overlay, "line": {"line-color": "#000000", "line-width": 1.5, "line-opacity": 0.9}})
            layers.append({
                "data": overlay,
                "symbol": {
                    "layout": {"text-field": "●", "text-size": 12, "text-allow-overlap": True, "text-ignore-placement": True},
                    "paint": {"text-color": "#FFD700", "text-halo-color": "#000000", "text-halo-width": 1},
                },
            })
            layers.append({
                "data": overlay,
                "symbol": {
                    "layout": {
                        "text-field": ["coalesce", ["get", "name"], ["get", "sub_name"], "Unnamed"],
                        "text-size": 12,
                        "text-anchor": "top",
                        "text-offset": [0, 0.4],
                        "text-allow-overlap": False,
                    },
                    "paint": {"text-color": "#000000", "text-halo-color": "#FFFFFF", "text-halo-width": 2},
                },
            })
    elif section_id == "aviation_communication_compliance" and tab_id == "fcc":
        layers.extend(_build_fcc_layers(data))
    elif section_id == "aviation_communication_compliance" and tab_id == "faa-notice-criteria":
        layers.extend(_notice_criteria_layers(notice_criteria_of(data)))
    elif section_id == "gas_pipelines":
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            layers.append({
                "data": overlay,
                "line": {
                    "line-color": [
                        "case",
                        ["==", ["get", "typepipe"], "Interstate"], "#1E3A8A",
                        ["==", ["get", "typepipe"], "Intrastate"], "#3B82F6",
                        ["==", ["downcase", ["coalesce", ["get", "typepipe"], ""]], "interstate"], "#1E3A8A",
                        ["==", ["downcase", ["coalesce", ["get", "typepipe"], ""]], "intrastate"], "#3B82F6",
                        "#808080",
                    ],
                    "line-width": 3,
                    "line-opacity": 0.9,
                },
                "filter": ["match", ["geometry-type"], ["LineString", "MultiLineString"], True, False],
            })
            layers.append({
                "data": overlay,
                "symbol": {
                    "layout": {
                        "text-field": ["concat", ["coalesce", ["get", "operator"], "Unknown"], " — ", ["coalesce", ["get", "typepipe"], ""]],
                        "text-size": 11,
                        "text-anchor": "center",
                        "symbol-placement": "line",
                        "text-allow-overlap": False,
                    },
                    "paint": {"text-color": "#000000", "text-halo-color": "#FFFFFF", "text-halo-width": 2},
                },
                "filter": ["match", ["geometry-type"], ["LineString", "MultiLineString"], True, False],
            })
    elif section_id == "existing_datacenters":
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            layers.append({
                "data": overlay,
                "circle": {"circle-radius": 7, "circle-color": "#9B59B6", "circle-opacity": 0.9, "circle-stroke-color": "#000000", "circle-stroke-width": 1.5},
                "filter": ["match", ["geometry-type"], ["Point", "MultiPoint"], True, False],
            })
            layers.append({
                "data": overlay,
                "symbol": {
                    "layout": {
                        "text-field": ["concat", ["coalesce", ["get", "name"], "Unnamed"], " — ", ["coalesce", ["get", "companyname"], ""]],
                        "text-size": 12,
                        "text-anchor": "top",
                        "text-offset": [0, 1.2],
                        "text-allow-overlap": False,
                    },
                    "paint": {"text-color": "#000000", "text-halo-color": "#FFFFFF", "text-halo-width": 2},
                },
                "filter": ["match", ["geometry-type"], ["Point", "MultiPoint"], True, False],
            })
    elif section_id == "quality_of_life":
        places = data.get("places_geojson")
        if isinstance(places, dict) and places.get("features"):
            color = ["match", ["get", "role"], "evaluated", QOL_EVALUATED_COLOR, QOL_AHJ_COLOR]
            layers.append({"data": places, "paint": {"fill-color": color, "fill-opacity": 0.25}})
            layers.append({"data": places, "line": {"line-color": color, "line-width": 2.5}})
            layers.append({"data": places, "symbol": {
                "layout": {"text-field": ["get", "name"], "text-size": 13, "text-allow-overlap": False},
                "paint": {"text-color": "#000000", "text-halo-color": "#FFFFFF", "text-halo-width": 2},
            }})
    elif section_id == "waterbodies":
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            layers.append({"data": overlay, "paint": {"fill-color": "#0066CC", "fill-opacity": 0.35}})
            layers.append({"data": overlay, "line": {"line-color": "#004499", "line-width": 2, "line-opacity": 0.9}})
    elif section_id == "power_plants":
        # Power plants: search radius buffer (red dashed) + plant points (blue circles + labels)
        radius = float(data.get("search_radius_miles") or 0)
        if radius > 0:
            buffer_geom = _buffer_miles_geojson(geojson, radius)
            if buffer_geom:
                buffer_fc = {"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": buffer_geom, "properties": {}}]}
                layers.append({
                    "data": buffer_fc,
                    "line": {"line-color": "#FFD700", "line-width": 2.5, "line-opacity": 0.8, "line-dasharray": [5, 5]},
                })
        powerplants = data.get("powerplants") or {}
        features = powerplants.get("features", []) if isinstance(powerplants, dict) else []
        if features:
            pp_fc = {"type": "FeatureCollection", "features": features}
            layers.append({
                "data": pp_fc,
                "circle": {"circle-radius": 9, "circle-color": "#1E90FF", "circle-opacity": 0.9, "circle-stroke-color": "#000000", "circle-stroke-width": 1.5},
                "symbol": {
                    "layout": {
                        "text-field": ["concat", ["coalesce", ["get", "name"], "Unnamed"], " — ", ["coalesce", ["get", "capacity_mw"], "0"], " MW"],
                        "text-size": 12,
                        "text-anchor": "top",
                        "text-offset": [0, 1.2],
                        "text-allow-overlap": False,
                    },
                    "paint": {"text-color": "#000000", "text-halo-color": "#FFFFFF", "text-halo-width": 2},
                },
            })
        wind_turbines = data.get("wind_turbines") or {}
        turbine_features = wind_turbines.get("features", []) if isinstance(wind_turbines, dict) else []
        if turbine_features:
            layers.append({
                "data": {"type": "FeatureCollection", "features": turbine_features},
                "symbol": {
                    "layout": {
                        "icon-image": "power_windTurbine",
                        "icon-size": 2.0,
                        "icon-allow-overlap": True,
                        "icon-ignore-placement": True,
                    },
                },
            })
    else:
        # Generic overlay for other sections (zoning, soil, financial, environmental non-wetland, electrical non-service-territory)
        overlay = _extract_generic_overlay(section_id, data, tab_id)
        if overlay and overlay.get("features"):
            layers.extend(_build_geometry_aware_layers(overlay))

    # Show buffer (search radius) for all sections that have one, even when no data
    skip_generic_buffer = (
        section_id in ("power_plants", "protected_species_analysis", "hurricanes")
        or (section_id == "environmental_due_diligence" and tab_id in ("te-species", "archaeological", "archaeological-state", "conservation"))
    )
    if buffer_miles > 0 and not skip_generic_buffer:
        buffer_geom = _resolve_buffer_geom_for_section(geojson, buffer_miles, section_id, tab_id)
        if buffer_geom:
            buffer_fc = {"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": buffer_geom, "properties": {}}]}
            layers.insert(0, {
                "data": buffer_fc,
                "line": {"line-color": "#FFD700", "line-width": 2.5, "line-opacity": 0.8, "line-dasharray": [5, 5]},
            })

    # Search-radius maps (small scale): point at the features outside the site.
    if buffer_miles > 0:
        layers.extend(_pointer_arrow_layers(geojson, _layer_features(layers), buffer_miles))

    # Project location marker should be visible across map screenshots (old behavior),
    # except zoning which uses external API screenshot flow.
    if section_id != "zoning":
        project_location_layer = _build_project_location_layer(geojson, include_label=True)
        if project_location_layer:
            layers.append(project_location_layer)

    # Fit using all rendered data (AOI + overlays), not just AOI.
    bounds = _merge_bounds([bounds, _get_layer_bounds(layers)])

    if not layers:
        logger.warning(f"[SS config] No overlay layers for section={section_id} tab={tab_id} (only AOI will show)")
    else:
        layer_counts = [len(l.get("data", {}).get("features", [])) for l in layers]
        logger.debug(f"[SS config] section={section_id} layers={len(layers)} features={layer_counts}")

    legend = get_legend_for_section(section_id, tab_id)
    if section_id == "meteorology_assessment" and tab_id in WIND_ZONE_TABS and wind_zone_tab_category(data, tab_id):
        legend = _wind_zone_legend(
            wind_zone_tab_category(data, tab_id), {l["regionSource"] for l in layers if l.get("regionSource")}
        )
    if is_dataset_tab(section_id, tab_id):
        legend = _env_dataset_tab_legend(tab_id, buffer_miles)
    if section_id == "aviation_communication_compliance" and tab_id == "faa-notice-criteria":
        legend = _notice_criteria_legend(notice_criteria_of(data), buffer_miles)
    if section_id == "land_ownership_details" and highlight_parcel_number is not None:
        legend = _build_land_ownership_highlight_legend(highlight_parcel_number)
    if section_id == "protected_species_analysis":
        legend = _build_protected_species_legend(data)
    if section_id == "soil_survey" and tab_id == "farmland_classification":
        legend = _build_soil_farmland_legend(data) or legend
    aoi_fill_opacity = AOI_FILL_OPACITY

    config = {
        "sectionId": section_id,
        "token": token,
        "style": style_url,
        "aoi": geojson,
        "aoiColor": AOI_COLOR,
        "aoiFillOpacity": aoi_fill_opacity,
        "aoiLineWidth": AOI_LINE_WIDTH,
        "center": center,
        "zoom": zoom,
        "bounds": bounds,
        "fitPadding": _compute_fit_padding(bounds, section_id),
        "layers": layers,
        "legend": legend,
        "inset": compute_inset_config(section_id, layers, bounds),
    }
    return config


def get_legend_for_section(section_id: str, tab_id: Optional[str]) -> Optional[Dict[str, Any]]:
    """Return legend data for section/tab (matches frontend Legend.tsx getLegendData)."""
    key = (section_id, tab_id)
    if key in LEGEND_DATA:
        return LEGEND_DATA[key]
    if (section_id, None) in LEGEND_DATA:
        return LEGEND_DATA[(section_id, None)]
    return None


# Wetland type color mapping (matches geoprocessing get_wetland_color)
WETLAND_COLORS: Dict[str, str] = {
    "Estuarine and Marine Deepwater": "#007C88",
    "Estuarine and Marine Wetland": "#66C2A5",
    "Freshwater Emergent Wetland": "#7FC31C",
    "Freshwater Forested/Shrub Wetland": "#008837",
    "Freshwater Pond": "#688CC0",
    "Lake": "#13007C",
    "Other": "#B28653",
    "Riverine": "#0190BF",
}


def _build_wetland_paint() -> Dict[str, Any]:
    """Build Mapbox match expression for wetland_type -> fill color."""
    # Match by wetland_type (supports uppercase variant), with feature fillColor fallback.
    wetland_type_expr: List[Any] = ["coalesce", ["get", "wetland_type"], ["get", "WETLAND_TYPE"]]
    expr: List[Any] = ["match", wetland_type_expr]
    for wtype, color in WETLAND_COLORS.items():
        expr.append(wtype)
        expr.append(color)
    expr.append("#0066CC")  # default
    return {"fill-color": ["coalesce", ["get", "fillColor"], expr], "fill-opacity": 0.8}


def _build_service_territory_paint(overlay: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Build Mapbox case expression for service_territory_name -> red/green/blue (matches frontend)."""
    features = overlay.get("features", [])
    if not features:
        return None
    territory_names: List[str] = []
    seen: set = set()
    for f in features:
        name = (f.get("properties") or {}).get("service_territory_name") or "Unknown"
        if name not in seen:
            seen.add(name)
            territory_names.append(name)
    simple_colors = ["#FF0000", "#00FF00", "#0000FF"]  # Red, Green, Blue
    # ["case", ["==", ["get", "service_territory_name"], "Name1"], "#FF0000", ...]
    case_parts: List[Any] = ["case"]
    for i, name in enumerate(territory_names):
        case_parts.append(["==", ["get", "service_territory_name"], name])
        case_parts.append(simple_colors[i % len(simple_colors)])
    case_parts.append("#CCCCCC")  # default
    return {"fill-color": case_parts, "fill-opacity": 0.4}


def _build_service_territory_overlay(overlay: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Match frontend service-territory prep: area ordering + assignedColor property."""
    features = overlay.get("features", [])
    if not features:
        return None

    def _feature_area(feature: Dict[str, Any]) -> float:
        try:
            from shapely.geometry import shape

            geom = feature.get("geometry")
            if not geom:
                return 0.0
            return float(shape(geom).area)
        except Exception:
            return 0.0

    # Frontend sorts large -> small so smaller areas render on top.
    sorted_features = sorted(features, key=_feature_area, reverse=True)

    territory_names: List[str] = []
    seen: set = set()
    for f in sorted_features:
        name = (f.get("properties") or {}).get("service_territory_name") or "Unknown"
        if name not in seen:
            seen.add(name)
            territory_names.append(name)

    simple_colors = ["#FF0000", "#00FF00", "#0000FF"]
    territory_colors: Dict[str, str] = {
        name: simple_colors[i % len(simple_colors)] for i, name in enumerate(territory_names)
    }

    enhanced_features: List[Dict[str, Any]] = []
    for f in sorted_features:
        props = f.get("properties") or {}
        name = props.get("service_territory_name") or "Unknown"
        enhanced_features.append(
            {
                "type": "Feature",
                "geometry": f.get("geometry"),
                "properties": {**props, "assignedColor": territory_colors.get(name, "#CCCCCC")},
            }
        )

    return {"type": "FeatureCollection", "features": enhanced_features}


def _build_project_location_layer(
    geojson: Dict[str, Any], include_label: bool = False
) -> Optional[Dict[str, Any]]:
    """Add project-location marker at AOI centroid."""
    centroid = _get_centroid(geojson)
    if not centroid:
        return None
    point_fc = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [centroid[0], centroid[1]]},
                "properties": {"label": "Project Location"},
            }
        ],
    }
    symbol_layout: Dict[str, Any] = {
        "icon-image": "parcel-icon",
        "icon-size": 1.2,
        "icon-allow-overlap": True,
        "icon-ignore-placement": True,
    }
    symbol_paint: Dict[str, Any] = {}
    if include_label:
        symbol_layout.update(
            {
                "text-field": ["get", "label"],
                "text-size": 12,
                "text-anchor": "top",
                "text-offset": [0, 2.5],
                "text-allow-overlap": True,
                "text-ignore-placement": True,
                "text-transform": "uppercase",
                "text-letter-spacing": 0.1,
            }
        )
        symbol_paint = {"text-color": "#FFFFFF", "text-halo-color": "#2563EB", "text-halo-width": 2}

    return {
        "data": point_fc,
        "symbol": {"layout": symbol_layout, "paint": symbol_paint} if include_label else None,
        "filter": ["match", ["geometry-type"], ["Point", "MultiPoint"], True, False],
    }


def _build_fcc_layers(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Build FCC station layers (TV/FM/AM/ASR) to match frontend behavior."""
    result: List[Dict[str, Any]] = []
    station_sets = [
        ("tv_stations", "#9B59B6", ["concat", ["coalesce", ["get", "name"], "Unnamed"], " — ", ["coalesce", ["get", "call_sign"], ""], " Ch.", ["coalesce", ["to-string", ["get", "channel_number"]], ""]]),
        ("fm_stations", "#42F5B3", ["concat", ["coalesce", ["get", "name"], "Unnamed"], " — ", ["coalesce", ["get", "call_sign"], ""], " ", ["coalesce", ["to-string", ["get", "frequency_mhz"]], ""], " MHz"]),
        ("am_stations", "#FFA500", ["concat", ["coalesce", ["get", "name"], "Unnamed"], " — ", ["coalesce", ["get", "call_sign"], ""], " ", ["coalesce", ["to-string", ["get", "frequency_khz"]], ""], " kHz"]),
        ("asr_towers", "#FF1493", ["concat", ["coalesce", ["get", "asr_id"], "ASR Tower"], " — ", ["coalesce", ["get", "registration_number"], ""], " ", ["coalesce", ["to-string", ["get", "overall_height_agl_m"]], ""], " m AGL"]),
    ]
    for key, color, label_expr in station_sets:
        fc = data.get(key)
        if not isinstance(fc, dict) or not fc.get("features"):
            continue
        result.append(
            {
                "data": fc,
                "circle": {
                    "circle-radius": 7,
                    "circle-color": color,
                    "circle-opacity": 0.9,
                    "circle-stroke-color": "#000000",
                    "circle-stroke-width": 1.5,
                },
                "filter": ["==", ["geometry-type"], "Point"],
            }
        )
        result.append(
            {
                "data": fc,
                "symbol": {
                    "layout": {
                        "text-field": label_expr,
                        "text-size": 12,
                        "text-anchor": "top",
                        "text-offset": [0, 1.2],
                        "text-allow-overlap": False,
                    },
                    "paint": {"text-color": "#000000", "text-halo-color": "#FFFFFF", "text-halo-width": 2},
                },
                "filter": ["==", ["geometry-type"], "Point"],
            }
        )
    return result


def _build_geometry_aware_layers(overlay: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Fallback renderer that shows polygons, lines, and points appropriately."""
    features = overlay.get("features", []) if isinstance(overlay, dict) else []
    if not features:
        return []
    has_poly = False
    has_line = False
    has_point = False
    for f in features:
        gtype = (f.get("geometry") or {}).get("type", "")
        if gtype in ("Polygon", "MultiPolygon"):
            has_poly = True
        elif gtype in ("LineString", "MultiLineString"):
            has_line = True
        elif gtype in ("Point", "MultiPoint"):
            has_point = True

    out: List[Dict[str, Any]] = []
    if has_poly:
        out.append({"data": overlay, "paint": {"fill-color": "#FF8C00", "fill-opacity": 0.25}, "filter": ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], True, False]})
    if has_line:
        out.append({"data": overlay, "line": {"line-color": "#FF8C00", "line-width": 2.5, "line-opacity": 0.9}, "filter": ["match", ["geometry-type"], ["LineString", "MultiLineString"], True, False]})
    if has_point:
        out.append({"data": overlay, "circle": {"circle-radius": 6, "circle-color": "#1E90FF", "circle-opacity": 0.9, "circle-stroke-color": "#000000", "circle-stroke-width": 1.2}, "filter": ["match", ["geometry-type"], ["Point", "MultiPoint"], True, False]})
    return out


def _soil_color(feature: Dict[str, Any], tab_id: str) -> str:
    """Mirror frontend soil color logic for tab-specific soil screenshots."""
    props = feature.get("properties") or {}

    def _to_float(v: Any) -> Optional[float]:
        try:
            if v is None:
                return None
            if isinstance(v, str):
                s = v.strip()
                if not s:
                    return None
                if s.startswith(">"):
                    return float(s[1:]) + 1
                return float(s)
            return float(v)
        except Exception:
            return None

    if tab_id == "corrosivity":
        corrosivity = str(props.get("corsteel_rating") or props.get("corrosivity") or "N/A").lower()
        return {"high": "#FF0000", "moderate": "#FFFF00", "low": "#00FF00"}.get(corrosivity, "#cccccc")

    if tab_id == "ph":
        p_h = _to_float(props.get("ph1to1h2o_r") if props.get("ph1to1h2o_r") is not None else props.get("ph"))
        if p_h is None:
            return "#FFFFFF"
        if p_h < 3.5: return "#FF0000"
        if p_h < 4.5: return "#FF8000"
        if p_h < 5.1: return "#FFA500"
        if p_h < 5.6: return "#FFD700"
        if p_h < 6.1: return "#FFFF00"
        if p_h < 6.6: return "#ADFF2F"
        if p_h < 7.4: return "#00FF00"
        if p_h < 7.9: return "#00FFFF"
        if p_h < 8.5: return "#0080FF"
        if p_h < 9.1: return "#0000FF"
        return "#8000FF"

    if tab_id == "hydric":
        hydric = _to_float(props.get("hydric_value"))
        if hydric is None:
            return "#FFFFFF"
        if hydric == 100: return "#FF0000"
        if hydric >= 66: return "#FFA500"
        if hydric >= 33: return "#FFFF00"
        if hydric >= 1: return "#00FF00"
        if hydric == 0: return "#00FFFF"
        return "#FFFFFF"

    if tab_id == "kfactor":
        kv = _to_float(props.get("kwfact") if props.get("kwfact") is not None else props.get("k_factor"))
        if kv is None:
            return "#FFFFFF"
        exact = {
            0.02: "#FF0000", 0.05: "#FF4000", 0.10: "#FF8000", 0.15: "#FFA500",
            0.17: "#FFD700", 0.20: "#FFFF00", 0.24: "#80FF00", 0.28: "#00FF00",
            0.32: "#00FFB0", 0.37: "#00FFFF", 0.43: "#0080FF", 0.49: "#0000FF",
            0.55: "#4000FF", 0.64: "#8000FF",
        }
        return exact.get(round(kv, 2), "#FFFFFF")

    if tab_id == "flooding":
        flood = str(props.get("flood_class") or props.get("flooding") or "").lower()
        return {
            "none": "#FF0000",
            "very rare": "#FFA500",
            "rare": "#FFFF00",
            "occasional": "#00FF00",
            "common": "#00FFFF",
            "frequent": "#0000FF",
            "very frequent": "#8000FF",
        }.get(flood, "#FFFFFF")

    if tab_id == "hydrologic_group":
        raw = props.get("hydgrpdcd")
        if raw is None:
            raw = props.get("HYDGRPDCD")
        if raw is None:
            raw = props.get("hydgrp")
        if raw is None:
            return "#ededed"
        code = str(raw).strip().upper().replace("-", "/")
        return {
            "A": "#f3adf3", "A/D": "#afd4af", "B": "#afafe9", "B/D": "#bfaaaa",
            "C": "#afdede", "C/D": "#c9c9ad", "D": "#fdaaaa",
        }.get(code, "#ededed")

    if tab_id in ("water_table", "bedrock_depth"):
        key = "wtdepannmin" if tab_id == "water_table" else "brockdepmin"
        val = _to_float(props.get(key))
        if val is None:
            return "#ededed"
        if val < 25: return "#fc7e7f"
        if val < 50: return "#fcd77e"
        if val < 100: return "#f4fdae"
        if val < 150: return "#c3f9eb"
        if val < 200: return "#adcbff"
        return "#807ffe"

    if tab_id == "farmland_classification":
        raw = str(props.get("farmlndcl") or "").strip()
        if not raw:
            return "#ededed"
        color_map = {
            "All areas are prime farmland": "#98e598",
            "Farmland of local importance": "#a2c0d9",
            "Farmland of local importance, if irrigated": "#ffb280",
            "Farmland of statewide importance": "#80ffff",
            "Farmland of statewide importance, if drained": "#99b2ff",
            "Farmland of statewide importance, if drained and either protected from flooding or not frequently flooded during the growing season": "#d5ff82",
            "Farmland of statewide importance, if irrigated": "#ffcc80",
            "Farmland of statewide importance, if irrigated and drained": "#80bf80",
            "Farmland of statewide importance, if irrigated and either protected from flooding or not frequently flooded during the growing season": "#bf8080",
            "Farmland of statewide importance, if irrigated and reclaimed of excess salts and sodium": "#b2b2cc",
            "Farmland of statewide importance, if irrigated and the product of I (soil erodibility) x C (climate factor) does not exceed 60": "#ffcce5",
            "Farmland of statewide importance, if protected from flooding or not frequently flooded during the growing season": "#ff80ff",
            "Farmland of statewide importance, if warm enough": "#ccb280",
            "Farmland of statewide importance, if warm enough, and either drained or either protected from flooding or not frequently flooded during the growing season": "#80c3bb",
            "Farmland of unique importance": "#80dfff",
            "Not prime farmland": "#ff8080",
            "Prime farmland if drained": "#80fccc",
            "Prime farmland if drained and either protected from flooding or not frequently flooded during the growing season": "#ffeb80",
            "Prime farmland if irrigated": "#ffff80",
        }
        return color_map.get(raw, "#ededed")

    return "#FFFFFF"


def _extract_generic_overlay(
    section_id: str, data: Dict[str, Any], tab_id: Optional[str] = None
) -> Optional[Dict[str, Any]]:
    """Extract overlay GeoJSON for sections without special processing."""
    if section_id == "topography":
        lt10 = data.get("lt10") or {}
        gt10 = data.get("gt10to15") or {}
        gt15 = data.get("gt15") or {}
        features = []
        for fc, slope in [(lt10, "lt10"), (gt10, "gt10to15"), (gt15, "gt15")]:
            for f in (fc.get("features", []) if isinstance(fc, dict) else []):
                features.append({"type": "Feature", "geometry": f.get("geometry"), "properties": {**f.get("properties", {}), "slopeType": slope}})
        if features:
            return {"type": "FeatureCollection", "features": features}
    if section_id == "zoning":
        z = data.get("geojson") or {}
        return z if z.get("features") else None
    if section_id == "gas_pipelines":
        fc = data.get("pipelines")
        if isinstance(fc, dict) and fc.get("features"):
            return fc
    if section_id == "existing_datacenters":
        fc = data.get("datacenters")
        if isinstance(fc, dict) and fc.get("features"):
            return fc
    if section_id == "waterbodies":
        fc = data.get("waterbodies")
        if isinstance(fc, dict) and fc.get("features"):
            return fc
    if section_id == "fiber_optics":
        fc = data.get("fiber_optics")
        if isinstance(fc, dict) and fc.get("features"):
            return fc
    if section_id == "aviation_communication_compliance":
        fc = data.get("obstacles")
        if isinstance(fc, dict) and fc.get("features"):
            return fc
    if section_id == "soil_survey" and isinstance(data.get("geojson"), dict):
        return data["geojson"]
    if section_id == "financial_incentives":
        key_map = {"low-income": "lowIncome", "energy-community": "energyCommunity", "opportunity-zones": "opportunityZones"}
        key = key_map.get(tab_id or "")
        if not key:
            return None
        fc = data.get(key)
        if isinstance(fc, dict) and fc.get("features"):
            return fc
        return None
    if section_id == "environmental_due_diligence" and tab_id:
        key_map = {
            "federal-wetlands": "federal_wetlands_analysis",
            "state-wetlands": "state_wetlands_analysis",
            "fema": "fema_analysis",
            "te-species": "te_species_analysis",
            "archaeological": "archaeological_analysis",
            "archaeological-state": "archaeological_analysis",
            "conservation": "conservation_analysis",
            "land-cover": "land_cover_analysis",
        }
        key = key_map.get(tab_id) or "wetlands_analysis"
        analysis = data.get(key) or data.get("wetlands_analysis")
        if isinstance(analysis, dict) and isinstance(analysis.get("features"), list):
            normalized_features: List[Dict[str, Any]] = []
            for feature in analysis.get("features", []):
                if not isinstance(feature, dict):
                    continue
                geom = feature.get("geometry")
                if isinstance(geom, str):
                    try:
                        geom = json.loads(geom)
                    except Exception:
                        geom = None
                if not isinstance(geom, dict):
                    continue
                normalized_features.append(
                    {
                        "type": "Feature",
                        "geometry": geom,
                        "properties": feature.get("properties") or {},
                    }
                )
            if normalized_features:
                return {"type": "FeatureCollection", "features": normalized_features}
        if isinstance(analysis, dict) and isinstance(analysis.get("geojson"), dict):
            geojson = analysis.get("geojson") or {}
            if geojson.get("features"):
                return geojson
        # Some payloads can be wrapped under tab-specific keys inside parent analysis object.
        if tab_id == "federal-wetlands":
            nested = data.get("federal_wetlands_analysis") or data.get("wetlands_analysis")
            if isinstance(nested, dict):
                nested_fc = nested.get("federal_wetlands_analysis") or nested.get("geojson")
                if isinstance(nested_fc, dict) and nested_fc.get("features"):
                    return nested_fc
        if tab_id == "state-wetlands":
            nested = data.get("state_wetlands_analysis") or data.get("wetlands_analysis")
            if isinstance(nested, dict):
                nested_fc = nested.get("state_wetlands_analysis") or nested.get("geojson")
                if isinstance(nested_fc, dict) and nested_fc.get("features"):
                    return nested_fc
        if isinstance(analysis, dict) and "critical_habitats" in analysis:
            return {"type": "FeatureCollection", "features": analysis.get("critical_habitats", [])}
        if isinstance(analysis, dict) and "site_features" in analysis:
            features = list(analysis.get("site_features") or [])
            if tab_id == "archaeological-state":
                features = [
                    f for f in features
                    if isinstance(f, dict)
                    and (f.get("properties") or {}).get("constraintType") == "state_historic_site"
                ]
            elif tab_id == "archaeological":
                features = [
                    f for f in features
                    if isinstance(f, dict)
                    and (f.get("properties") or {}).get("constraintType") != "state_historic_site"
                ]
            return {"type": "FeatureCollection", "features": features}
        if isinstance(analysis, dict) and "conservation_features" in analysis:
            return {"type": "FeatureCollection", "features": analysis.get("conservation_features", [])}
    if section_id == "electrical" and tab_id:
        # Option B: unified tab returns all BESS features. Legacy charging/discharging
        # tab ids still filter for old screenshot jobs.
        if tab_id in (
            "distribution-bess",
            "distribution-bess-charging",
            "distribution-bess-discharging",
        ):
            val = data.get("bess_distribution_1mi")
            if isinstance(val, dict) and isinstance(val.get("features"), list):
                features = [f for f in val.get("features") or [] if isinstance(f, dict)]
                if tab_id != "distribution-bess":
                    want = (
                        "charging"
                        if tab_id == "distribution-bess-charging"
                        else "discharging"
                    )

                    def _bess_cat(props: dict) -> str:
                        if not isinstance(props, dict):
                            return ""
                        direct = props.get("category") or props.get("Category") or props.get("CATEGORY")
                        if direct:
                            low = str(direct).lower()
                            if "discharg" in low:
                                return "discharging"
                            if "charg" in low:
                                return "charging"
                            return low
                        sub = str(props.get("sub_category") or "").lower()
                        if "discharg" in sub:
                            return "discharging"
                        if "charg" in sub:
                            return "charging"
                        return ""

                    features = [
                        f
                        for f in features
                        if _bess_cat(f.get("properties") or {}) == want
                    ]
                joined = any(
                    isinstance(f, dict)
                    and (f.get("properties") or {}).get("segment_count") not in (None, "")
                    for f in features
                )
                return {
                    "type": "FeatureCollection",
                    "features": features if joined else _limit_bess_distribution_features(features),
                }
        key_map = {
            "service-territory": "service_territories",
            "distribution": "distribution_1mi",
            "transmission": "transmission_5mi",
            "substations": "substations_5mi",
        }
        key = key_map.get(tab_id)
        if key:
            val = data.get(key)
            if isinstance(val, dict) and val.get("features"):
                if tab_id == "distribution":
                    raw = val.get("features") or []
                    return {
                        "type": "FeatureCollection",
                        "features": _limit_electrical_distribution_features(raw),
                    }
                return val
    return None
