"""
Build ReportRequest from stored report JSON format for PDF/DOCX export.
Converts { sections, screenshots } from async job output to ReportRequest.
Resolves screenshot paths (Firebase Storage) to base64 for PDF generation.
"""

import base64
import json
import logging
from typing import Any, Dict, List, Optional

from app.api.v1.endpoints.pdf.pdf_models import (
    ReportFormat,
    ReportRequest,
    Section,
)
from app.services.archaeological_site_analysis import display_source_name
from app.services.environmental_report_data import build_env_subsection_environmental_data
from app.services.electrical_distribution_payload import bess_bucket_totals, collection_total
from app.services.project_types import has_project_type, project_types

logger = logging.getLogger(__name__)


def normalize_empty_strings_to_na(obj: Any) -> Any:
    """Recursively replace empty or whitespace-only strings with 'NA'."""
    if isinstance(obj, str):
        return "NA" if not obj.strip() else obj
    if isinstance(obj, dict):
        return {k: normalize_empty_strings_to_na(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [normalize_empty_strings_to_na(v) for v in obj]
    if isinstance(obj, tuple):
        return tuple(normalize_empty_strings_to_na(v) for v in obj)
    return obj


def scalar_blank_to_na(value: Any) -> str:
    """Single report header field: None, empty, or whitespace-only -> 'NA'."""
    if value is None:
        return "NA"
    if isinstance(value, str):
        return "NA" if not value.strip() else value
    return str(value)


def _resolve_screenshot_to_base64(val: Any) -> Any:
    """If val is a storage path, fetch and return base64 data URL. Else return as-is."""
    if val is None:
        return val
    if isinstance(val, list):
        return [_resolve_screenshot_to_base64(v) for v in val]
    if not isinstance(val, str):
        return val
    if val.startswith("data:"):
        return val
    if val.startswith("projects/"):
        try:
            from app.services.storage_service import storage_service
            raw = storage_service.get_file_by_path(val)
            b64 = base64.b64encode(raw).decode("ascii")
            return f"data:image/png;base64,{b64}"
        except Exception as e:
            logger.warning(f"Failed to resolve screenshot path: {e}")
    return val


def _get_data(section: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Extract data from section - handles both { data: X } and raw X."""
    if not section:
        return None
    if "data" in section:
        return section["data"]
    return section


def _to_str(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    try:
        return json.dumps(value, ensure_ascii=False)
    except Exception:
        return str(value)


def _safe_float(value: Any, default: float = 0.0) -> float:
    try:
        if value is None or value == "":
            return default
        return float(value)
    except (TypeError, ValueError):
        return default


def _format_us_state_label(raw: Any) -> str:
    """Turn values like 'new_york' into 'New York'; keep 2-letter codes uppercase."""
    if raw is None:
        return "-"
    s = str(raw).strip()
    if not s or s == "-":
        return "-"
    if len(s) == 2 and s.isalpha():
        return s.upper()
    cleaned = s.replace("_", " ").strip()
    return " ".join(part.capitalize() for part in cleaned.split())


def _coalesce_nonempty_str(row: Dict[str, Any], *keys: str) -> Optional[str]:
    """First non-empty string value among row keys."""
    for k in keys:
        v = row.get(k)
        if v is None:
            continue
        s = str(v).strip()
        if s and s != "-":
            return s
    return None


def _normalize_transmission_line_table_row(row: Dict[str, Any]) -> Dict[str, Any]:
    """Map GeoJSON / API property names to TransmissionLineTableRow fields for PDF export."""
    r = dict(row)
    line_type = _coalesce_nonempty_str(
        r,
        "line_type",
        "type",
        "lineType",
        "TYPE",
        "Type",
    )
    r["line_type"] = line_type if line_type is not None else "-"

    if r.get("voltage_kv") in (None, ""):
        r["voltage_kv"] = _safe_float(r.get("voltage"), 0.0)
    else:
        r["voltage_kv"] = _safe_float(r.get("voltage_kv"), 0.0)

    vclass = _coalesce_nonempty_str(r, "voltage_class", "volt_class", "VOLT_CLASS")
    r["voltage_class"] = vclass if vclass is not None else "-"

    if "id" in r and r.get("id") is not None:
        r["id"] = _to_str(r.get("id"))
    return r


def _normalize_interconnection_queue_row(row: Dict[str, Any]) -> Dict[str, Any]:
    """Align API/DB keys (mw_capacity) with PDF expectations (capacity_mw); fill service_type fallbacks."""
    out = dict(row)
    cap = out.get("capacity_mw")
    if cap is None or cap == "":
        cap = out.get("mw_capacity")
    try:
        out["capacity_mw"] = float(cap) if cap not in (None, "") else 0.0
    except (TypeError, ValueError):
        out["capacity_mw"] = 0.0

    st = out.get("service_type")
    if st is None or (isinstance(st, str) and not st.strip()):
        for alt in (
            "iso_service_type",
            "project_service",
            "svc_type",
            "service",
            "queue_service_type",
        ):
            v = out.get(alt)
            if v is not None and str(v).strip():
                out["service_type"] = str(v).strip()
                break
    return out


def _normalize_wetland_table_row(row: Dict[str, Any]) -> Dict[str, Any]:
    r = dict(row)
    if "state" in r:
        r["state"] = _format_us_state_label(r.get("state"))
    return r


def _normalize_fema_flood_table_row(row: Dict[str, Any], boundary_total_acres: float) -> Dict[str, Any]:
    """Match frontend report PDF: acres to 2 decimals; percent of land from boundary acres when possible."""
    r = dict(row)
    acres_val = _safe_float(r.get("acres"), 0.0)

    r["acres"] = f"{acres_val:.2f}"

    pct_raw = r.get("percentage")
    pct_s = _to_str(pct_raw).strip() if pct_raw is not None else ""
    if pct_s and pct_s != "-":
        pct_s = pct_s.rstrip()
        if pct_s.endswith("%"):
            try:
                num = float(pct_s[:-1].strip())
                r["percentage"] = f"{num:.1f}%"
            except (TypeError, ValueError):
                r["percentage"] = pct_s
        else:
            try:
                num = float(pct_s)
                r["percentage"] = f"{num:.1f}%"
            except (TypeError, ValueError):
                r["percentage"] = pct_s if "%" in pct_s else f"{pct_s}%"
    elif boundary_total_acres > 0 and acres_val > 0:
        r["percentage"] = f"{(acres_val / boundary_total_acres * 100):.1f}%"
    else:
        r["percentage"] = "-"
    return r


def _normalize_archaeological_table_row(row: Dict[str, Any]) -> Dict[str, Any]:
    """Keep the shared report columns filled for national and state rows."""
    r = dict(row)
    for key in (
        "property_name",
        "address",
        "resource_type",
        "class",
        "site_number",
        "inventory_class",
        "property_id",
        "city",
        "county",
        "state",
        "source",
    ):
        v = r.get(key)
        if v is None or v == "":
            r[key] = "-"
        elif key == "source":
            r[key] = _to_str(display_source_name(v) or "-")
        else:
            r[key] = _to_str(v)
    if r.get("property_name") in {None, "", "-"}:
        r["property_name"] = "Unnamed Property"
    return r


def _get_boundary_total_acres_from_sections(sections_raw: Dict[str, Any]) -> float:
    """Total AOI/boundary acres from constraint map (same as frontend areasAcres.boundary)."""
    raw = sections_raw.get("constraint_map_analysis")
    if not raw:
        return 0.0
    data = _get_data(raw)
    if not isinstance(data, dict):
        return 0.0
    inner = data.get("constraintMapData") if isinstance(data.get("constraintMapData"), dict) else data
    areas = inner.get("areasAcres") or inner.get("areas_acres") or {}
    if isinstance(areas, dict):
        return _safe_float(areas.get("boundary"), 0.0)
    return 0.0


def _apply_environmental_table_normalizations(
    sub_name: str,
    sub_obj: Dict[str, Any],
    field_map: Dict[str, str],
    boundary_total_acres: float,
) -> None:
    """Normalize env subsection table rows in-place for PDF parity with the web report."""
    key = field_map.get(sub_name)
    if not key:
        return
    rows = sub_obj.get(key)
    if not isinstance(rows, list) or not rows:
        return
    if sub_name == "fema-flood":
        sub_obj[key] = [
            _normalize_fema_flood_table_row(r, boundary_total_acres) if isinstance(r, dict) else r
            for r in rows
        ]
    elif sub_name in ("federal-wetlands", "state-wetlands"):
        sub_obj[key] = [
            _normalize_wetland_table_row(r) if isinstance(r, dict) else r for r in rows
        ]
    elif sub_name == "archaeological":
        sub_obj[key] = [
            _normalize_archaeological_table_row(r) if isinstance(r, dict) else r for r in rows
        ]


def _normalize_county_entry(entry: Dict[str, Any]) -> Dict[str, Any]:
    """Normalize county sentiment item to PDF model shape."""
    return {
        "county": _to_str(entry.get("county") or entry.get("county_name") or "Unknown County"),
        "state": _to_str(entry.get("state") or entry.get("state_code") or entry.get("stateCode") or "Unknown"),
        "explanation": _to_str(entry.get("explanation") or ""),
        "sentiment_analysis": _to_str(entry.get("sentiment_analysis") or ""),
        "overall_sentiment": _to_str(entry.get("overall_sentiment") or "Unknown"),
        # Which technology the sentiment is about; the observations name it per entry.
        "module_used": _to_str(entry.get("module_used") or "") or None,
    }


def _normalize_county_payload(data: Any, project_types: Optional[List[str]] = None) -> Optional[Dict[str, Any]]:
    """
    Convert various county sentiment payloads into:
      - multiCountySentimentData: { counties: [...] }
      - countySentimentData: first county (legacy compatibility)

    For a hybrid, the entries cover every technology of the project (from all_modules), not only
    the primary type the section's `counties` list holds.
    """
    if not isinstance(data, dict):
        return None

    all_modules = data.get("all_modules")
    if project_types and isinstance(all_modules, dict):
        entries = [
            {**c, "module_used": c.get("module_used") or t}
            for t in project_types
            for c in (all_modules.get(t) or [])
            if isinstance(c, dict)
        ]
        if entries:
            counties = [_normalize_county_entry(c) for c in entries]
            return {
                "multiCountySentimentData": {"counties": counties},
                "countySentimentData": counties[0],
            }

    counties_raw = data.get("counties")
    if isinstance(counties_raw, list):
        counties = [_normalize_county_entry(c) for c in counties_raw if isinstance(c, dict)]
        if counties:
            return {
                "multiCountySentimentData": {"counties": counties},
                "countySentimentData": counties[0],
            }

    # Fallback: single-county object payload
    if any(k in data for k in ("county", "county_name", "state", "state_code", "sentiment_analysis", "explanation")):
        single = _normalize_county_entry(data)
        return {
            "countySentimentData": single,
            "multiCountySentimentData": {"counties": [single]},
        }
    return None


def _extract_props_list(container: Any, *keys: str) -> List[Dict[str, Any]]:
    """Extract feature.properties[] from the first available key in container."""
    if not isinstance(container, dict):
        return []
    for key in keys:
        block = container.get(key)
        if not isinstance(block, dict):
            continue
        feats = block.get("features")
        if not isinstance(feats, list):
            continue
        out: List[Dict[str, Any]] = []
        for f in feats:
            if isinstance(f, dict):
                props = f.get("properties")
                if isinstance(props, dict):
                    out.append(props)
        if out:
            return out
    return []


def _normalize_meteorology_payload(data: Any) -> Any:
    """Frontend stores meteorology under data.meteorologyData; PDF expects the inner object."""
    if isinstance(data, dict) and isinstance(data.get("meteorologyData"), dict):
        return data["meteorologyData"]
    return data


def _normalize_permitting_payload(data: Any) -> Optional[Dict[str, Any]]:
    """Ensure PDF PermittingProcessor receives federal/state/county/AHJ permit list dict shape."""
    if not isinstance(data, dict):
        return None
    src: Dict[str, Any] = data
    inner = data.get("data")
    if isinstance(inner, dict) and ("federal_permits" in inner or "state_permits" in inner):
        src = inner
    if "federal_permits" not in src and "state_permits" not in src:
        return None
    out = dict(src)
    fed = src.get("federal_permits")
    st = src.get("state_permits")
    county_p = src.get("county_permits")
    ahj_p = src.get("ahj_permits")
    out["federal_permits"] = list(fed) if isinstance(fed, list) else []
    out["state_permits"] = list(st) if isinstance(st, list) else []
    out["county_permits"] = list(county_p) if isinstance(county_p, list) else []
    out["ahj_permits"] = list(ahj_p) if isinstance(ahj_p, list) else []
    return out


def _geojson_feature_count(src: dict, key: str) -> int:
    val = src.get(key) if isinstance(src, dict) else None
    # Bounded collections store how many lines were found; len(features) is only the shown subset.
    stored_total = collection_total(val)
    if stored_total is not None:
        return stored_total
    if isinstance(val, dict) and isinstance(val.get("features"), list):
        return len(val["features"])
    return 0


def _bess_report_totals(src: dict) -> Dict[str, Any]:
    """Full-set BESS totals for the PDF summary and category headings; empty for older reports."""
    collection = src.get("bess_distribution_1mi") if isinstance(src, dict) else None
    buckets = bess_bucket_totals(collection)
    if buckets is None:
        return {}
    segments, lines = buckets
    out: Dict[str, Any] = {
        "bess_distribution_joined": bool(collection.get("joined")),
        "bess_distribution_segment_count": collection.get("segment_count"),
        "bess_distribution_line_count": collection.get("line_count"),
        "bess_distribution_table_line_count": collection.get("table_line_count"),
    }
    for bucket in ("charging", "discharging", "other"):
        out[f"bess_distribution_{bucket}_segments"] = segments[bucket]
        out[f"bess_distribution_{bucket}_lines"] = lines[bucket]
        out[f"bess_distribution_{bucket}_table_lines"] = collection.get(f"{bucket}_table_lines")
    return out


def _normalize_electrical_payload(
    data: Any,
    project_type_list: Optional[List[str]] = None,
) -> Optional[Dict[str, Any]]:
    """Normalize electrical payload from map-view format to PDF model format."""
    if not isinstance(data, dict):
        return None
    src = data.get("electricalInfrastructureData") if isinstance(data.get("electricalInfrastructureData"), dict) else data
    service_territories = _extract_props_list(src, "service_territories")
    distribution_lines = _extract_props_list(src, "distribution_1mi", "distribution_2mi", "distribution_5mi")
    if not distribution_lines and isinstance(src.get("distribution_lines"), list):
        distribution_lines = [r for r in src.get("distribution_lines") if isinstance(r, dict)]
    bess_distribution_lines = _extract_props_list(src, "bess_distribution_1mi")
    if not bess_distribution_lines and isinstance(src.get("bess_distribution_lines"), list):
        bess_distribution_lines = [r for r in src.get("bess_distribution_lines") if isinstance(r, dict)]

    # Gate solar / BESS distribution by project technologies (mirrors web report tabs).
    types = list(project_type_list or [])
    if types:
        if not has_project_type(types, "solar"):
            distribution_lines = []
        if not has_project_type(types, "bess"):
            bess_distribution_lines = []

    transmission_lines = _extract_props_list(src, "transmission_2mi", "transmission_5mi", "transmission_10mi")
    substations = _extract_props_list(src, "substations_5mi")
    qraw = src.get("interconnection_queue") if isinstance(src.get("interconnection_queue"), list) else []
    queue = [_normalize_interconnection_queue_row(r) for r in qraw if isinstance(r, dict)]
    # Electricity price is displayed on the web report and should be preserved for PDF export.
    electricity_price_data = src.get("electricity_price_data") if isinstance(src.get("electricity_price_data"), dict) else None

    # Do not drop the entire Electrical section when feature lists are empty.
    # The PDF processor can still render subsection summaries (and empty-state tables if desired).
    state = None
    county = None
    for row in service_territories + distribution_lines + transmission_lines + substations:
        if not county:
            county = row.get("county")
        if not state:
            state = row.get("state") or row.get("state_code")
    # Ensure schema-compatible scalar types for pydantic models
    transmission_lines = [
        _normalize_transmission_line_table_row(r) if isinstance(r, dict) else r for r in transmission_lines
    ]
    for row in distribution_lines:
        if "id" in row and row.get("id") is not None:
            row["id"] = _to_str(row.get("id"))
        if "feeder_id" in row and row.get("feeder_id") is not None:
            row["feeder_id"] = _to_str(row.get("feeder_id"))

    try:
        from app.api.v1.endpoints.pdf.bess_mandatory_fields import filter_bess_properties_for_report
    except ImportError:
        filter_bess_properties_for_report = None  # type: ignore[assignment,misc]

    filtered_bess_lines: List[Dict[str, Any]] = []
    for row in bess_distribution_lines:
        if not isinstance(row, dict):
            continue
        if row.get("feeder_id") is not None:
            row["feeder_id"] = _to_str(row.get("feeder_id"))
        if filter_bess_properties_for_report is not None:
            row = filter_bess_properties_for_report(row)
        filtered_bess_lines.append(row)
    bess_distribution_lines = filtered_bess_lines

    return {
        "county": county,
        "state": state,
        "service_territories": service_territories or None,
        "electricity_price_data": electricity_price_data,
        "distribution_lines": distribution_lines or None,
        "bess_distribution_lines": bess_distribution_lines or None,
        "transmission_lines": transmission_lines or None,
        "substations": substations or None,
        "interconnection_queue": queue or None,
        "analysis_summary": _to_str(src.get("analysis_summary") or ""),
        "total_service_territories": len(service_territories),
        "total_distribution_lines": (
            (_geojson_feature_count(src, "distribution_1mi") or len(distribution_lines))
            if (not types or has_project_type(types, "solar"))
            else 0
        ),
        "total_bess_distribution_lines": (
            (_geojson_feature_count(src, "bess_distribution_1mi") or len(bess_distribution_lines))
            if (not types or has_project_type(types, "bess"))
            else 0
        ),
        "total_transmission_lines": len(transmission_lines),
        "total_substations": len(substations),
        **(_bess_report_totals(src) if (not types or has_project_type(types, "bess")) else {}),
    }


def _get_first_list(data: Dict[str, Any], keys: List[str]) -> List[Dict[str, Any]]:
    for k in keys:
        v = data.get(k)
        if isinstance(v, list):
            return [x for x in v if isinstance(x, dict)]
    return []


def _normalize_power_plants_payload(data: Any) -> Optional[Dict[str, Any]]:
    """Normalize power plants payload to PDF processor shape."""
    if not isinstance(data, dict):
        return None
    src = data.get("powerPlantsData") if isinstance(data.get("powerPlantsData"), dict) else data

    rows: List[Dict[str, Any]] = []
    if isinstance(src.get("tableData"), list):
        rows = [r for r in src.get("tableData", []) if isinstance(r, dict)]
    elif isinstance(src.get("powerplants"), dict):
        feats = src["powerplants"].get("features")
        if isinstance(feats, list):
            for f in feats:
                if isinstance(f, dict) and isinstance(f.get("properties"), dict):
                    p = f["properties"]
                    rows.append(
                        {
                            "name": p.get("name"),
                            "fuel": p.get("fuel"),
                            "owner": p.get("owner") or p.get("company_name"),
                            "capacity_mw": p.get("capacity_mw"),
                            "started_year": p.get("started_year") or p.get("operational_year"),
                            "retired_year": p.get("retired_year"),
                            "distance_miles": p.get("distance_miles") or p.get("distance_from_edge"),
                        }
                    )
    elif isinstance(src.get("powerplants"), list):
        rows = [r for r in src.get("powerplants", []) if isinstance(r, dict)]

    return {
        "total_powerplants": src.get("total_powerplants") if src.get("total_powerplants") is not None else len(rows),
        "search_radius_miles": src.get("search_radius_miles", 10),
        "tableData": rows,
    }


def _normalize_gas_pipelines_payload(data: Any) -> Optional[Dict[str, Any]]:
    """Normalize gas pipelines payload to PDF processor shape."""
    if not isinstance(data, dict):
        return None
    src = data.get("gasPipelinesData") if isinstance(data.get("gasPipelinesData"), dict) else data

    rows: List[Dict[str, Any]] = []
    if isinstance(src.get("tableData"), list):
        rows = [r for r in src.get("tableData", []) if isinstance(r, dict)]
    elif isinstance(src.get("pipelines"), dict):
        feats = src["pipelines"].get("features")
        if isinstance(feats, list):
            for f in feats:
                if isinstance(f, dict) and isinstance(f.get("properties"), dict):
                    p = f["properties"]
                    rows.append(
                        {
                            "operator": p.get("operator"),
                            "status": p.get("status"),
                            "typepipe": p.get("typepipe") or p.get("type"),
                            "distance_miles": p.get("distance_miles") or p.get("distance_from_edge"),
                        }
                    )
    elif isinstance(src.get("pipelines"), list):
        rows = [r for r in src.get("pipelines", []) if isinstance(r, dict)]

    return {
        "total_pipelines": src.get("total_pipelines") if src.get("total_pipelines") is not None else len(rows),
        "search_radius_miles": src.get("search_radius_miles", 10),
        "tableData": rows,
    }


def _zoning_row_from_properties(props: Any) -> Dict[str, str]:
    """Map GIS/API zoning properties to PDF table row fields."""
    if not isinstance(props, dict):
        props = {}
    zone_code = props.get("zone_code") or props.get("z") or "-"
    return {
        "zone_code": str(zone_code) if zone_code not in (None, "") else "-",
        "zone_name": str(props.get("zone_name") or "-"),
        "zone_type": str(props.get("zone_type") or "-"),
        "zone_sub_type": str(props.get("zone_sub_type") or "-"),
    }


def _zoning_rows_from_geojson(geojson_obj: Any) -> List[Dict[str, str]]:
    if not isinstance(geojson_obj, dict):
        return []
    feats = geojson_obj.get("features")
    if not isinstance(feats, list):
        return []
    rows: List[Dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for feat in feats:
        if not isinstance(feat, dict):
            continue
        row = _zoning_row_from_properties(feat.get("properties"))
        key = (row.get("zone_code", ""), row.get("zone_name", ""))
        if key in seen:
            continue
        seen.add(key)
        rows.append(row)
    return rows


def _sanitize_ahj_info(raw: Any) -> Optional[Dict[str, Any]]:
    """Return AHJ info only when required PDF model fields are present."""
    if not isinstance(raw, dict):
        return None
    name = (raw.get("name") or "").strip()
    if not name:
        return None
    coords = raw.get("coordinates") if isinstance(raw.get("coordinates"), dict) else {}
    try:
        latitude = float(coords.get("latitude", coords.get("lat", 0)) or 0)
        longitude = float(coords.get("longitude", coords.get("lon", coords.get("lng", 0))) or 0)
    except (TypeError, ValueError):
        latitude, longitude = 0.0, 0.0
    return {
        "name": name,
        "type": (raw.get("type") or "Unknown").strip() or "Unknown",
        "source": (raw.get("source") or "Unknown").strip() or "Unknown",
        "coordinates": {"latitude": latitude, "longitude": longitude},
        "distance_miles": raw.get("distance_miles"),
    }


def _normalize_zoning_payload(data: Any) -> Dict[str, Any]:
    """Normalize zoning payloads to zoningTableData/zoneResourcesData lists."""
    # Zoning section payload has had multiple shapes over time:
    # - dict with `geojson.features` (GIS zones)
    # - dict with `zoningTableData` list (already-normalized)
    # - dict with `tableData` / `zoning_data`
    # - dict with nested `zoning_details.zoning_data`
    # - dict with nested `zoning_analysis.geojson`
    if isinstance(data, list):
        rows = [_zoning_row_from_properties(r) for r in data if isinstance(r, dict)]
        return {"zoningTableData": rows}
    if not isinstance(data, dict):
        return {"zoningTableData": []}

    src: Dict[str, Any] = data
    rows: List[Dict[str, str]] = []

    if isinstance(src.get("zoningTableData"), list):
        rows = [_zoning_row_from_properties(r) for r in src.get("zoningTableData", []) if isinstance(r, dict)]

    details = src.get("zoning_details")
    if not rows and isinstance(details, dict) and isinstance(details.get("zoning_data"), list):
        rows = [_zoning_row_from_properties(r) for r in details.get("zoning_data", []) if isinstance(r, dict)]
    if not rows and isinstance(src.get("zoning_data"), list):
        rows = [_zoning_row_from_properties(r) for r in src.get("zoning_data", []) if isinstance(r, dict)]
    if not rows and isinstance(src.get("tableData"), list):
        rows = [_zoning_row_from_properties(r) for r in src.get("tableData", []) if isinstance(r, dict)]
    if not rows:
        rows = _zoning_rows_from_geojson(src.get("geojson"))
    if not rows and isinstance(src.get("zoning_analysis"), dict):
        rows = _zoning_rows_from_geojson(src.get("zoning_analysis", {}).get("geojson"))

    zone_resources: List[Dict[str, Any]] = []
    if isinstance(src.get("zone_resources"), list):
        zone_resources = [z for z in src.get("zone_resources", []) if isinstance(z, dict)]
    elif isinstance(details, dict) and isinstance(details.get("zoning"), dict):
        zone_resources = [details.get("zoning")]

    energy_project_uses = None
    epu = details.get("energy_project_uses") if isinstance(details, dict) else src.get("energy_project_uses")
    if isinstance(epu, dict):
        energy_project_uses = {
            "as_of_right": epu.get("as_of_right") or [],
            "conditional_uses": epu.get("conditional_uses") or [],
            "prohibited": epu.get("prohibited") or [],
            "has_energy_uses": bool(epu.get("has_energy_uses")),
            "fallback_message": epu.get("fallback_message"),
        }

    out: Dict[str, Any] = {
        "zoningTableData": rows,
        "zoneResourcesData": zone_resources or rows,
    }
    ahj = _sanitize_ahj_info(src.get("ahjInfo")) or _sanitize_ahj_info(src.get("ahj_info"))
    if ahj:
        out["ahjInfo"] = ahj
    if energy_project_uses:
        out["energyProjectUses"] = energy_project_uses
    return out


def _normalize_topography_payload(data: Any) -> Optional[Dict[str, Any]]:
    """Normalize topography payload to {description, tableData}."""
    if not isinstance(data, dict):
        return None
    src = data.get("topographyData") if isinstance(data.get("topographyData"), dict) else data
    if isinstance(src.get("tableData"), list):
        return {
            "description": _to_str(src.get("description") or src.get("analysis_summary") or ""),
            "tableData": [r for r in src.get("tableData", []) if isinstance(r, dict)],
        }

    def _block_area(block: Any) -> float:
        if not isinstance(block, dict):
            return 0.0
        feats = block.get("features")
        if not isinstance(feats, list) or not feats:
            return 0.0
        props = feats[0].get("properties") if isinstance(feats[0], dict) else {}
        try:
            return float(
                (props or {}).get("areaAcreage")
                or (props or {}).get("acres")
                or (props or {}).get("area_acres")
                or 0.0
            )
        except Exception:
            return 0.0

    area_lt10 = _block_area(src.get("lt10"))
    area_10_15 = _block_area(src.get("gt10to15"))
    area_gt15 = _block_area(src.get("gt15"))
    total = area_lt10 + area_10_15 + area_gt15
    if total <= 0:
        return None
    table = [
        {"range": "< 10%", "area": f"{area_lt10:.2f}", "percentage": f"{(area_lt10 / total) * 100:.1f}"},
        {"range": "10-15%", "area": f"{area_10_15:.2f}", "percentage": f"{(area_10_15 / total) * 100:.1f}"},
        {"range": "> 15%", "area": f"{area_gt15:.2f}", "percentage": f"{(area_gt15 / total) * 100:.1f}"},
    ]
    return {
        "description": _to_str(src.get("description") or src.get("analysis_summary") or ""),
        "tableData": table,
    }


def _normalize_protected_species_payload(data: Any) -> Optional[Dict[str, Any]]:
    """Normalize protected species payload to table rows + summary."""
    if not isinstance(data, dict):
        return None
    src = data.get("protectedSpeciesData") if isinstance(data.get("protectedSpeciesData"), dict) else data

    rows: List[Dict[str, Any]] = []
    if isinstance(src.get("protectedSpeciesTableData"), list):
        rows = [r for r in src.get("protectedSpeciesTableData", []) if isinstance(r, dict)]
    elif isinstance(src.get("species"), list):
        for feat in src.get("species", []):
            if not isinstance(feat, dict):
                continue
            p = feat.get("properties") if isinstance(feat.get("properties"), dict) else feat
            if not isinstance(p, dict):
                continue
            rows.append(
                {
                    "common_name": _to_str(p.get("common_name") or "Unknown Species"),
                    "scientific_name": _to_str(p.get("scientific_name") or "-"),
                    "color": _to_str(p.get("color") or "#CCCCCC"),
                    "distance_miles": p.get("distance_miles"),
                    "survey_phase": _to_str(p.get("survey_phase") or "-"),
                    "preferred_habitat": _to_str(p.get("preferred_habitat") or "-"),
                    "geographic_range": _to_str(p.get("geographic_range") or "-"),
                    "federal_status": _to_str(p.get("federal_status") or p.get("esa_listing_status") or "-"),
                    "state_status": _to_str(p.get("state_status") or "-"),
                    "listing_category": _to_str(p.get("listing_category") or p.get("status_category") or "-"),
                    "location": _to_str(p.get("location") or p.get("address_city") or "-"),
                    "image_url": p.get("image_url"),
                }
            )
    elif isinstance(src.get("species"), dict) and isinstance(src.get("species", {}).get("features"), list):
        for feat in src.get("species", {}).get("features", []):
            if not isinstance(feat, dict):
                continue
            p = feat.get("properties") if isinstance(feat.get("properties"), dict) else {}
            rows.append(
                {
                    "common_name": _to_str(p.get("common_name") or "Unknown Species"),
                    "scientific_name": _to_str(p.get("scientific_name") or "-"),
                    "color": _to_str(p.get("color") or "#CCCCCC"),
                    "distance_miles": p.get("distance_miles"),
                    "survey_phase": _to_str(p.get("survey_phase") or "-"),
                    "preferred_habitat": _to_str(p.get("preferred_habitat") or "-"),
                    "geographic_range": _to_str(p.get("geographic_range") or "-"),
                    "federal_status": _to_str(p.get("federal_status") or p.get("esa_listing_status") or "-"),
                    "state_status": _to_str(p.get("state_status") or "-"),
                    "listing_category": _to_str(p.get("listing_category") or p.get("status_category") or "-"),
                    "location": _to_str(p.get("location") or p.get("address_city") or "-"),
                    "image_url": p.get("image_url"),
                }
            )

    if isinstance(src.get("species"), (list, dict)):
        # The colour the map legend gives each species (features carry none of their own).
        from app.services.screenshot_section_config import species_colors

        def species_name(feat: Any) -> str:
            p = (feat.get("properties") if isinstance(feat, dict) else None) or {}
            return p.get("common_name") or p.get("scientific_name") or "Unknown Species"

        species = src["species"] if isinstance(src["species"], list) else src["species"].get("features") or []
        colors_by_name = species_colors([species_name(f) for f in species if isinstance(f, dict)])
        for feat, row in zip([f for f in species if isinstance(f, dict)], rows):
            row["color"] = colors_by_name.get(species_name(feat), row["color"])

    summary = _to_str(src.get("analysis_summary") or "")
    return {
        "protectedSpeciesTableData": rows,
        "protectedSpeciesData": {
            "protected_species_count": len(rows),
            "analysis_summary": summary,
        },
        "environmentalData": {"analysis_summary": summary},
    }


_LOW_INCOME_DISPLAY_NAMES = {
    "Category_1_Eligibility_from_20240901_through": "Category 1 Eligibility",
}


def _low_income_display_name(layer_name: str) -> str:
    """Map a ReportAll/IRS layer id to the label used in the report."""
    cleaned = (layer_name or "").strip()
    if not cleaned:
        return ""
    return _LOW_INCOME_DISPLAY_NAMES.get(cleaned, cleaned.replace("_", " "))


def _energy_community_label(properties: Dict[str, Any]) -> str:
    """Qualification status, not the county name stored on the feature."""
    for key in ("symbology", "status"):
        label = _to_str(properties.get(key)).strip()
        if label:
            return label
    return _to_str(properties.get("layer_name") or properties.get("name")).strip()


def _meets_energy_community_criteria(label: str) -> bool:
    normalized = (label or "").strip().lower()
    if "unlikely" in normalized:
        return False
    return "likely" in normalized and "qualif" in normalized


def _opportunity_zones_payload(src: Dict[str, Any]) -> Dict[str, Any]:
    """Census-tract rows the observations section can name."""
    fc = src.get("opportunityZones") if isinstance(src, dict) else None
    features = fc.get("features") if isinstance(fc, dict) else None
    if not isinstance(features, list):
        return {}
    tracts: List[Dict[str, Any]] = []
    for feat in features:
        props = feat.get("properties") if isinstance(feat, dict) else None
        if not isinstance(props, dict):
            props = feat if isinstance(feat, dict) else {}
        name = _to_str(props.get("name")).strip()
        if not name or name == "-":
            continue
        tracts.append({"name": name})
    if not tracts:
        return {}
    return {
        "opportunityZonesData": {
            "opportunityZones": {"features": tracts},
            "tableData": tracts,
        }
    }


def _normalize_financial_payload(data: Any) -> Dict[str, Any]:
    """Normalize financial incentives payload to list rows + screenshots."""
    if not isinstance(data, dict):
        return {"financialIncentivesData": []}
    src = data.get("financialIncentivesData") if isinstance(data.get("financialIncentivesData"), dict) else data
    if not isinstance(src, dict):
        src = data

    if isinstance(data.get("financialIncentivesData"), list):
        rows = [r for r in data.get("financialIncentivesData", []) if isinstance(r, dict)]
        payload = {"financialIncentivesData": rows}
        payload.update(_opportunity_zones_payload(src))
        return payload
    if isinstance(data.get("tableData"), list):
        rows = [r for r in data.get("tableData", []) if isinstance(r, dict)]
        payload = {"financialIncentivesData": rows}
        payload.update(_opportunity_zones_payload(src))
        return payload

    rows: List[Dict[str, Any]] = []
    mapping = [
        ("lowIncome", "Low-Income Community"),
        ("energyCommunity", "Energy Community"),
        ("opportunityZones", "Opportunity Zones"),
    ]
    for key, layer_type in mapping:
        fc = src.get(key)
        if isinstance(fc, dict) and isinstance(fc.get("features"), list):
            for feat in fc.get("features", []):
                if isinstance(feat, dict) and isinstance(feat.get("properties"), dict):
                    p = feat["properties"]
                    if key == "energyCommunity":
                        layer_name = _energy_community_label(p) or "Energy Community"
                        eligibility = (
                            "Meets IRS Energy Community criteria"
                            if _meets_energy_community_criteria(layer_name)
                            else _to_str(p.get("eligibility_criteria") or p.get("criteria") or "")
                        )
                    elif key == "lowIncome":
                        layer_name = _low_income_display_name(_to_str(p.get("layer_name") or p.get("name") or "")) or key
                        eligibility = _to_str(p.get("eligibility_criteria") or p.get("criteria") or "")
                    else:
                        layer_name = _to_str(p.get("name") or p.get("layer_name") or key)
                        eligibility = _to_str(p.get("eligibility_criteria") or p.get("criteria") or "")
                    rows.append(
                        {
                            "layer_name": layer_name,
                            "layer_type": layer_type,
                            "description": _to_str(p.get("description") or ""),
                            "eligibility_criteria": eligibility,
                            "incentive_type": _to_str(p.get("incentive_type") or ""),
                        }
                    )
    payload = {"financialIncentivesData": rows}
    payload.update(_opportunity_zones_payload(src))
    return payload


def _normalize_hurricane_payload(data: Any) -> Dict[str, Any]:
    """Normalize hurricane payload to hurricaneTableData list and summary."""
    if not isinstance(data, dict):
        return {"hurricaneTableData": []}
    src = data.get("hurricaneTableData") if isinstance(data.get("hurricaneTableData"), dict) else data

    storms = src.get("storms") if isinstance(src.get("storms"), list) else src.get("hurricaneTableData")
    rows: List[Dict[str, Any]] = []
    if isinstance(storms, list):
        for s in storms:
            if not isinstance(s, dict):
                continue
            rows.append(
                {
                    "storm_id": _to_str(s.get("storm_id") or s.get("stormID") or ""),
                    "name": _to_str(s.get("name") or ""),
                    "category": _to_str(s.get("category") or ""),
                    "max_wind_speed": _to_str(s.get("max_wind_speed") or s.get("maxWindSpeed") or "-"),
                    "date_range": _to_str(s.get("date_range") or s.get("dateRange") or "-"),
                }
            )
    summary = _to_str(src.get("analysis_summary") or src.get("summary") or "")
    return {
        "hurricaneTableData": rows,
        "environmentalData": {"analysis_summary": summary},
    }


def _fc_to_props_list(val: Any) -> List[Dict[str, Any]]:
    if isinstance(val, list):
        return [x for x in val if isinstance(x, dict)]
    if isinstance(val, dict) and isinstance(val.get("features"), list):
        out: List[Dict[str, Any]] = []
        for f in val.get("features", []):
            if isinstance(f, dict) and isinstance(f.get("properties"), dict):
                out.append(f.get("properties"))
        return out
    return []


DATACENTER_SECTION_KEYS = frozenset({"existing_datacenters", "waterbodies", "water_wells", "fiber_optics"})


def resolve_export_project_type(raw_type: Any, sections_raw: Optional[Dict[str, Any]] = None) -> str:
    """Prefer an explicit module type, but never treat a datacenter payload as solar/BESS."""
    explicit = str(raw_type or "").strip().lower()
    if explicit in {"na", "n/a", "none", "null"}:
        explicit = ""
    has_datacenter_sections = bool(
        sections_raw and any(key in sections_raw for key in DATACENTER_SECTION_KEYS)
    )
    if has_datacenter_sections:
        return "datacenter"
    if explicit in {"solar", "bess", "datacenter"}:
        return explicit
    return explicit or "solar"


def _pick_screenshot(screenshots: Dict[str, Any], *keys: str) -> Optional[str]:
    """Pick first available screenshot key and resolve storage path to base64."""
    for key in keys:
        if not key:
            continue
        val = screenshots.get(key)
        if val:
            resolved = _resolve_screenshot_to_base64(val)
            if isinstance(resolved, str):
                return resolved
    return None


# DDR dataset tabs: (tab / subsection name, analysis block, title). Order = PDF order.
_ENV_DATASET_SUBSECTIONS = (
    ("state-species", "state_species_analysis", "State Threatened & Endangered Species"),
    ("mining", "mining_analysis", "Mine & Mineral Review"),
    ("oil-gas-wells", "oil_gas_wells_analysis", "Oil & Gas Wells"),
    # Reports generated before wells moved to Water Availability carry them here.
    ("water-wells", "water_wells_analysis", "Water Wells"),
)


def _env_dataset_subsections(env_src: Any, screenshots: Dict[str, Any]) -> List[Dict[str, Any]]:
    """PDF subsections for the DDR dataset tabs present in the environmental payload."""
    out: List[Dict[str, Any]] = []
    if not isinstance(env_src, dict):
        return out
    for name, block_key, title in _ENV_DATASET_SUBSECTIONS:
        block = env_src.get(block_key)
        if not isinstance(block, dict) or "datasets" not in block:
            continue
        datasets = [d for d in block.get("datasets") or [] if isinstance(d, dict)]
        out.append({
            "name": name,
            "title": title,
            "environmentalData": {
                "analysis_summary": _to_str(block.get("analysis_summary") or ""),
                "features_count": sum(int(d.get("count") or 0) for d in datasets),
            },
            "screenshot": _pick_screenshot(screenshots, name),
            "datasetTables": [
                {
                    "key": d.get("key"),
                    "title": d.get("title"),
                    "status": d.get("status"),
                    "columns": d.get("columns") or [],
                    "table_data": d.get("table_data") or [],
                    "count": d.get("count") or 0,
                }
                for d in datasets
            ],
        })
    return out


def _canonical_subsection_name(name: str) -> str:
    raw = (name or "").strip().lower().replace("_", "-")
    aliases = {
        "fema": "fema-flood",
        "fema-flood": "fema-flood",
        "federal-wetlands": "federal-wetlands",
        "state-wetlands": "state-wetlands",
        "te-species": "te-species",
        "archaeological": "archaeological",
        "conservation": "conservation",
        "land-cover": "land-cover",
    }
    return aliases.get(raw, raw)


def _enrich_soil_table_rows(rows: List[Dict[str, Any]], subsection_name: str) -> List[Dict[str, Any]]:
    """
    Canonical map unit keys + corrosivity rating fallbacks.

    Stored JSON often has corrosivity only on corsteel_rating/corrosivity while the PDF reads `rating`.
    Blank or placeholder rating is filled from those fields before display/export.
    """

    def _rating_needs_fallback(rt: Any) -> bool:
        if rt is None:
            return True
        if isinstance(rt, str):
            s = rt.strip()
            if not s:
                return True
            if s.upper() in ("NA", "N/A"):
                return True
        return False

    enriched: List[Dict[str, Any]] = []
    for r in rows:
        if not isinstance(r, dict):
            continue
        row = dict(r)

        sym = row.get("mapUnitSymbol")
        if sym is None or (isinstance(sym, str) and not sym.strip()):
            sym = row.get("map_unit_symbol") or row.get("musym")
        name_col = row.get("mapUnitName")
        if name_col is None or (isinstance(name_col, str) and not name_col.strip()):
            name_col = row.get("map_unit_name") or row.get("muname")
        row["mapUnitSymbol"] = _to_str(sym).strip() if sym is not None else ""
        row["mapUnitName"] = _to_str(name_col).strip() if name_col is not None else ""

        if (subsection_name or "").strip().lower() == "corrosivity" and _rating_needs_fallback(row.get("rating")):
            fb = row.get("corsteel_rating") or row.get("corrosivity")
            if fb is not None and str(fb).strip():
                row["rating"] = _to_str(fb).strip()
            else:
                row["rating"] = "NA"

        enriched.append(row)
    return enriched


def _normalize_soil_payload(data: Any, screenshots: Dict[str, Any]) -> Dict[str, Any]:
    """
    Normalize soil survey payload to subsection format expected by SoilSurveyProcessor.
    Supports both flat and nested naming conventions.
    """
    if not isinstance(data, dict):
        return {}

    src = data.get("soilSurveyData") if isinstance(data.get("soilSurveyData"), dict) else data

    # Pass through already-shaped subsection payloads from API responses.
    if isinstance(src.get("subsections"), list):
        passthrough_subsections: List[Dict[str, Any]] = []
        for sub in src.get("subsections", []):
            if not isinstance(sub, dict):
                continue
            name = _to_str(sub.get("name") or sub.get("id") or "").strip() or "soil-analysis"
            title = _to_str(sub.get("title") or name.replace("-", " ").replace("_", " ").title())

            table_data = None
            if isinstance(sub.get("tableData"), list):
                table_data = [r for r in sub.get("tableData", []) if isinstance(r, dict)]
            elif isinstance(sub.get("rows"), list):
                table_data = [r for r in sub.get("rows", []) if isinstance(r, dict)]
            elif isinstance(sub.get("data"), list):
                table_data = [r for r in sub.get("data", []) if isinstance(r, dict)]
            elif isinstance(sub.get("soilSurveyData"), list):
                table_data = [r for r in sub.get("soilSurveyData", []) if isinstance(r, dict)]

            sub_obj: Dict[str, Any] = {"name": name, "title": title}
            if table_data:
                sub_obj["tableData"] = _enrich_soil_table_rows(table_data, name)

            shot = sub.get("screenshot")
            if shot:
                sub_obj["screenshot"] = _resolve_screenshot_to_base64(shot)
            elif screenshots.get(name):
                sub_obj["screenshot"] = _resolve_screenshot_to_base64(screenshots.get(name))

            if isinstance(sub.get("aiSummary"), dict):
                sub_obj["aiSummary"] = sub.get("aiSummary")
            elif isinstance(sub.get("summary"), str):
                sub_obj["aiSummary"] = {"intro_summary": _to_str(sub.get("summary"))}

            if any(k in sub_obj for k in ("tableData", "screenshot", "aiSummary")):
                passthrough_subsections.append(sub_obj)

        if passthrough_subsections:
            return {"subsections": passthrough_subsections}

    # Legacy API shape: { geojson: {features: [...]}, summary: {...} }
    if isinstance(src.get("geojson"), dict) and isinstance(src.get("geojson", {}).get("features"), list):
        features = [f for f in src.get("geojson", {}).get("features", []) if isinstance(f, dict)]
        ai_summaries = src.get("summary") if isinstance(src.get("summary"), dict) else {}

        def _soil_rows(tab_id: str) -> List[Dict[str, Any]]:
            out: List[Dict[str, Any]] = []
            for f in features:
                p = f.get("properties") if isinstance(f.get("properties"), dict) else {}
                try:
                    acres = float(p.get("Acres_in_AOI") or p.get("acres_in_aoi") or 0)
                except Exception:
                    acres = 0.0
                try:
                    pct = float(p.get("Percent_of_AOI") or p.get("percent_of_aoi") or 0)
                except Exception:
                    pct = 0.0
                row = {
                    "mapUnitSymbol": _to_str(p.get("musym") or p.get("map_unit_symbol") or ""),
                    "mapUnitName": _to_str(p.get("muname") or p.get("map_unit_name") or ""),
                    "acresInAOI": acres,
                    "percentOfAOI": pct,
                    "rating": "N/A",
                }
                if tab_id == "corrosivity":
                    raw_r = p.get("corsteel_rating") or p.get("corrosivity")
                    if raw_r is not None and str(raw_r).strip():
                        row["rating"] = _to_str(raw_r).strip()
                    else:
                        row["rating"] = "NA"
                elif tab_id == "ph":
                    row["rating"] = _to_str(p.get("ph1to1h2o_r") or p.get("ph") or "N/A")
                elif tab_id == "hydric":
                    row["rating"] = _to_str(p.get("hydric_value") if p.get("hydric_value") is not None else "N/A")
                elif tab_id == "hydrologic_group":
                    row["rating"] = _to_str(p.get("hydgrpdcd") or p.get("HYDGRPDCD") or p.get("hydgrp") or "N/A")
                elif tab_id == "kfactor":
                    row["rating"] = _to_str(p.get("kwfact") or p.get("k_factor") or "N/A")
                elif tab_id == "flooding":
                    row["rating"] = _to_str(p.get("flood_class") or p.get("flooding") or "N/A")
                elif tab_id == "water_table":
                    row["rating"] = _to_str(p.get("wtdepannmin") if p.get("wtdepannmin") is not None else "N/A")
                elif tab_id == "bedrock_depth":
                    row["rating"] = _to_str(p.get("brockdepmin") if p.get("brockdepmin") is not None else "N/A")
                elif tab_id == "farmland_classification":
                    row["rating"] = _to_str(p.get("farmlndcl") or "N/A")
                out.append(row)
            return out

        built_subsections: List[Dict[str, Any]] = []
        for nm, title in [
            ("soil-analysis", "Soil Analysis"),
            ("corrosivity", "Corrosivity"),
            ("ph", "pH Analysis"),
            ("hydric", "Hydric Analysis"),
            ("hydrologic_group", "Hydrologic Soil Group"),
            ("kfactor", "K-Factor Analysis"),
            ("flooding", "Flooding Frequency"),
            ("water_table", "Depth to Water Table"),
            ("bedrock_depth", "Depth to Bedrock"),
            ("farmland_classification", "Farmland Classification"),
        ]:
            rows = _soil_rows(nm)
            if not rows:
                continue
            sub_obj: Dict[str, Any] = {"name": nm, "title": title, "tableData": rows}
            ai = ai_summaries.get(nm) if isinstance(ai_summaries.get(nm), dict) else None
            if ai:
                sub_obj["aiSummary"] = ai
            shot = _pick_screenshot(screenshots, nm, f"soil-survey-{nm}", f"soil_{nm}")
            if shot:
                sub_obj["screenshot"] = shot
            built_subsections.append(sub_obj)
        if built_subsections:
            return {"subsections": built_subsections}

    subsection_defs = [
        ("soil-analysis", "Soil Analysis", ["soilAnalysis", "soil_analysis", "soil-analysis"]),
        ("corrosivity", "Corrosivity", ["corrosivity"]),
        ("ph", "pH Analysis", ["ph", "phAnalysis", "ph-analysis"]),
        ("hydric", "Hydric Analysis", ["hydric", "hydricAnalysis", "hydric-analysis"]),
        ("hydrologic_group", "Hydrologic Soil Group", ["hydrologic_group", "hydrologicGroup", "hydrologic-group"]),
        ("water_table", "Water Table Depth", ["waterTable", "water_table", "water-table"]),
        ("kfactor", "K-Factor Analysis", ["kfactor", "kFactor", "k-factor"]),
        ("flooding", "Flooding Frequency", ["flooding", "floodingFrequency", "flooding-frequency"]),
        ("bedrock_depth", "Depth to Bedrock", ["bedrockDepth", "bedrock_depth", "bedrock-depth"]),
        ("farmland_classification", "Farmland Classification", ["farmlandClassification", "farmland_classification", "farmland-classification"]),
    ]

    subsections: List[Dict[str, Any]] = []
    for name, title, keys in subsection_defs:
        block: Optional[Dict[str, Any]] = None
        for key in keys:
            cand = src.get(key)
            if isinstance(cand, dict):
                block = cand
                break
        if block is None:
            continue

        table_data = None
        if isinstance(block.get("tableData"), list):
            table_data = [r for r in block.get("tableData", []) if isinstance(r, dict)]
        elif isinstance(block.get("rows"), list):
            table_data = [r for r in block.get("rows", []) if isinstance(r, dict)]
        elif isinstance(block.get("data"), list):
            table_data = [r for r in block.get("data", []) if isinstance(r, dict)]

        if not table_data:
            continue

        table_data = _enrich_soil_table_rows(table_data, name)

        screenshot_val = None
        shot_keys = [
            f"soil_survey_{name}",
            f"soil-survey-{name}",
            f"soil_{name}",
            name,
        ]
        for sk in shot_keys:
            if screenshots.get(sk):
                screenshot_val = _resolve_screenshot_to_base64(screenshots.get(sk))
                break

        sub_obj: Dict[str, Any] = {
            "name": name,
            "title": title,
            "tableData": table_data,
        }
        if screenshot_val:
            sub_obj["screenshot"] = screenshot_val
        if isinstance(block.get("aiSummary"), dict):
            sub_obj["aiSummary"] = block.get("aiSummary")
        elif isinstance(block.get("summary"), str):
            sub_obj["aiSummary"] = {"intro_summary": _to_str(block.get("summary"))}

        subsections.append(sub_obj)

    if subsections:
        return {"subsections": subsections}
    return {}


def _safe_float(val: Any, default: float = 0.0) -> float:
    if val is None:
        return default
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _normalize_constraint_map_payload(data: Dict[str, Any]) -> Dict[str, Any]:
    """
    Map stored constraint-map API shape (areasAcres, setbacks, …) to ConstraintMapData for PDF/DOCX.
    Mirrors EPSA-Web-Client reportGenerator.ts constraint-map-analysis block.
    If payload is already PDF-shaped (no areasAcres), pass through unchanged.
    """
    if not isinstance(data, dict):
        return {}
    areas = data.get("areasAcres")
    if not isinstance(areas, dict):
        return dict(data)

    total_area = _safe_float(areas.get("boundary"))
    buildable_area = _safe_float(areas.get("buildable"))
    total_constraints = _safe_float(areas.get("totalExclusions"))

    buildable_pct = (buildable_area / total_area * 100.0) if total_area > 0 else 0.0
    constraints_pct = (total_constraints / total_area * 100.0) if total_area > 0 else 0.0

    setbacks: Dict[str, Any] = data["setbacks"] if isinstance(data.get("setbacks"), dict) else {}

    def _sb(key: str, default: float = 0.0) -> float:
        return _safe_float(setbacks.get(key), default)

    breakdown: List[Dict[str, Any]] = []

    def _add_breakdown_row(
        label: str,
        area_key: str,
        setback_key: str,
        default_setback: float = 0.0,
    ) -> None:
        area = _safe_float(areas.get(area_key))
        if area <= 0:
            return
        pct = (area / total_area * 100.0) if total_area > 0 else 0.0
        breakdown.append(
            {
                "constraint_type": label,
                "area_acres": area,
                "percentage_of_total": pct,
                "setback_distance": _sb(setback_key, default_setback),
                "status": "Included",
            }
        )

    _add_breakdown_row("Federal Wetlands", "federalWetlands", "federalWetland")
    _add_breakdown_row("Local Wetlands", "localWetlands", "localWetland")
    _add_breakdown_row("Floodlands", "floodlands", "floodland")
    _add_breakdown_row("Water Bodies", "waterBodies", "waterBody")
    _add_breakdown_row("Buildings", "buildings", "building", 10.0)
    _add_breakdown_row("Tree Canopy", "treeCanopy", "treeCanopy")
    _add_breakdown_row("Roads", "roads", "road", 10.0)
    _add_breakdown_row("Transmission Lines", "transmission", "transmission", 50.0)
    _add_breakdown_row("Boundary Setback", "boundarySetback", "boundary")

    constraint_types = data.get("constraintTypes")
    if not isinstance(constraint_types, dict):
        constraint_types = data.get("constraint_selections")
    if not isinstance(constraint_types, dict):
        constraint_types = {}

    generated = data.get("generatedAt") or data.get("generated_at") or ""

    return {
        "total_area_acres": total_area,
        "buildable_area_acres": buildable_area,
        "buildable_percentage": buildable_pct,
        "total_constraints_acres": total_constraints,
        "constraints_percentage": constraints_pct,
        "analysis_summary": _to_str(data.get("analysis_summary") or ""),
        "constraint_breakdown": breakdown,
        "generated_at": _to_str(generated) if generated else "",
        "constraint_selections": constraint_types,
        "setback_distances": {
            "federalWetlands": _sb("federalWetland"),
            "localWetlands": _sb("localWetland"),
            "floodlands": _sb("floodland"),
            "waterBodies": _sb("waterBody"),
            "buildings": _sb("building", 10.0),
            "roads": _sb("road", 10.0),
            "transmission": _sb("transmission", 50.0),
            "boundary": _sb("boundary"),
            "treeCanopy": _sb("treeCanopy"),
        },
    }


def build_report_request(
    report_json: Dict[str, Any],
    project_name: str,
    location: str,
    format: str = "pdf",
    company_logo: Optional[str] = None,
    company_logo_name: Optional[str] = None,
) -> ReportRequest:
    """
    Convert stored report JSON to ReportRequest for PDF/DOCX generation.
    report_json: { sections: {...}, screenshots: {...}, project_id, project_type }
    company_logo: optional base64/data-URL logo drawn on the cover page.
    """
    report_json = normalize_empty_strings_to_na(report_json)
    sections_raw = report_json.get("sections") or {}
    # Reports generated before Water Wells became its own section carry the wells in Nearby Water Body.
    waterbodies_raw = _get_data(sections_raw.get("waterbodies") or {})
    if "water_wells" not in sections_raw and isinstance(waterbodies_raw, dict)             and isinstance(waterbodies_raw.get("water_wells_analysis"), dict):
        sections_raw = {**sections_raw, "water_wells": {
            "data": {"water_wells_analysis": waterbodies_raw["water_wells_analysis"]}}}
    screenshots = report_json.get("screenshots") or {}
    project_id = report_json.get("project_id", "")
    project_type = resolve_export_project_type(report_json.get("project_type"), sections_raw)

    # Map backend section keys to frontend section names and Section structure
    section_mappings: List[tuple[str, str, Optional[str]]] = [
        ("executive_summary", "executive-summary", "executiveSummaryData"),
        ("feasibility_matrix", "feasibility-matrix", "feasibilityMatrixData"),
        ("county_sentiment_analysis", "county-sentiment-analysis", "countySentimentData"),
        ("bess_technology_overview", "technology-overview", "technologyOverviewData"),
        ("site_access", "site-access", "siteAccessData"),
        ("land_ownership_details", "land-ownership-details", "parcelData"),
        ("solar_resource", "solar-resource", "solarResourceData"),
        ("meteorology_assessment", "meteorology-assessment", "meteorologyData"),
        ("constraint_map_analysis", "constraint-map-analysis", "constraintMapData"),
        ("iso_procedure_timeline", "iso-procedure-timeline", "isoProcedureTimelineData"),
        ("system_design_equipment", "system-design-equipment", "pvSystemData"),
        ("energy_yield_analysis", "energy-yield-analysis", "energyYieldData"),
        ("battery_sizing", "battery-sizing", "batterySizingData"),
        ("electrical", "electrical-infrastructure", "electricalInfrastructureData"),
        ("power_plants", "power-plants", "powerPlantsData"),
        ("gas_pipelines", "gas-pipelines", "gasPipelinesData"),
        ("waterbodies", "nearby-water-body", "waterbodiesData"),
        ("water_wells", "water-wells", "waterWellsData"),
        ("fiber_optics", "fiber-optics", "fiberOpticsData"),
        ("existing_datacenters", "existing-datacenters", "existingDatacentersData"),
        # DDR 3.7: Quality of Life closes the infrastructure block.
        ("quality_of_life", "quality-of-life", "qualityOfLifeData"),
        ("environmental_due_diligence", "environmental-due-diligence", "environmentalData"),
        ("protected_species_analysis", "protected-species-analysis", "protectedSpeciesData"),
        ("topography", "topography-analysis", "topographyData"),
        ("soil_survey", "soil-survey", "soilSurveyData"),
        ("permitting", "permitting", "permittingData"),
        ("zoning", "zoning", "zoningTableData"),
        ("financial_incentives", "financial-incentives", "financialIncentivesData"),
        ("hurricanes", "hurricanes", "hurricaneTableData"),
        ("fema_nri_analysis", "fema-nri", "femaNriData"),
        ("fcc", "fcc", None),
        ("aviation_communication_compliance", "aviation-communication-compliance", None),
    ]

    section_titles = {
        "executive-summary": "Executive Summary",
        "county-sentiment-analysis": "County Sentiment Analysis",
        "technology-overview": "Technology Overview",
        "site-access": "Site Access",
        "quality-of-life": "Quality of Life",
        "feasibility-matrix": "Feasibility Score Matrix",
        "land-ownership-details": "Land & Ownership Details",
        "solar-resource": "Solar Resource Assessment",
        "meteorology-assessment": "Meteorology Assessment",
        "constraint-map-analysis": "Constraint Map Analysis",
        "iso-procedure-timeline": "ISO Procedure and Timeline",
        "system-design-equipment": "PV System Design & Equipment",
        "energy-yield-analysis": "Energy Yield Analysis",
        "battery-sizing": "Battery Sizing",
        "electrical-infrastructure": "Electrical Infrastructure",
        "power-plants": "Nearby Power Plants",
        "gas-pipelines": "Nearby Gas Pipelines",
        "nearby-water-body": "Nearby Water Body",
        "water-wells": "Water Wells",
        "fiber-optics": "Fiber Optics",
        "existing-datacenters": "Existing Datacenters",
        "environmental-due-diligence": "Environmental Due Diligence",
        "protected-species-analysis": "Protected Species",
        "topography-analysis": "Topography Analysis",
        "soil-survey": "Soil Survey",
        "permitting": "Permitting",
        "zoning": "Zoning",
        "financial-incentives": "Financial Incentives",
        "hurricanes": "Hurricane Analysis",
    }

    sections: List[Section] = []
    for backend_key, section_name, data_field in section_mappings:
        # PDF meteorology processor expects femaNriData on the meteorology section, not a standalone section.
        if backend_key == "fema_nri_analysis" and sections_raw.get("meteorology_assessment"):
            continue
        raw = sections_raw.get(backend_key)
        if not raw:
            continue
        data = _get_data(raw)
        screenshot = screenshots.get(backend_key) or screenshots.get(section_name)
        if screenshot:
            screenshot = _resolve_screenshot_to_base64(screenshot)
        title = section_titles.get(section_name, section_name.replace("-", " ").title())

        section_dict: Dict[str, Any] = {
            "sectionName": section_name,
            "title": title,
        }
        if screenshot:
            section_dict["screenshot"] = screenshot
        if section_name == "county-sentiment-analysis" and data is not None:
            normalized_county = _normalize_county_payload(
                data, [t for t in [project_type, *(report_json.get("project_components") or [])] if t]
            )
            if normalized_county:
                section_dict.update(normalized_county)
            elif data_field:
                # Last-resort fallback (legacy behavior)
                section_dict[data_field] = data
        elif section_name == "meteorology-assessment" and data is not None:
            section_dict["meteorologyData"] = _normalize_meteorology_payload(data)
            section_dict["windZoneScreenshot"] = _pick_screenshot(screenshots, "wind-zone")
            section_dict["windZoneAltScreenshot"] = _pick_screenshot(screenshots, "wind-zone-alt")
            nri_raw = sections_raw.get("fema_nri_analysis")
            nri_payload = _get_data(nri_raw) if nri_raw else None
            if isinstance(nri_payload, dict):
                section_dict["femaNriData"] = nri_payload
        elif section_name == "constraint-map-analysis" and isinstance(data, dict):
            section_dict["constraintMapData"] = _normalize_constraint_map_payload(data)
        elif section_name == "electrical-infrastructure" and data is not None:
            hybrid_types = project_types(
                project_type,
                report_json.get("project_components") if isinstance(report_json, dict) else None,
            )
            includes_solar = has_project_type(hybrid_types, "solar")
            includes_bess = has_project_type(hybrid_types, "bess")
            normalized_electrical = _normalize_electrical_payload(data, hybrid_types)
            if normalized_electrical:
                section_dict["electricalInfrastructureData"] = normalized_electrical
                section_dict["serviceTerritoriesScreenshot"] = _pick_screenshot(
                    screenshots,
                    "service-territory",
                    "service_territory",
                    "electrical-service-territory",
                    "electrical",
                )
                if isinstance(data, dict) and isinstance(data.get("serviceTerritoriesScreenshot"), str):
                    section_dict["serviceTerritoriesScreenshot"] = _resolve_screenshot_to_base64(data.get("serviceTerritoriesScreenshot"))
                if includes_solar:
                    section_dict["distributionLinesScreenshot"] = _pick_screenshot(
                        screenshots, "distribution", "electrical-distribution"
                    )
                    if isinstance(data, dict) and isinstance(data.get("distributionLinesScreenshot"), str):
                        section_dict["distributionLinesScreenshot"] = _resolve_screenshot_to_base64(data.get("distributionLinesScreenshot"))
                if includes_bess:
                    section_dict["bessDistributionLinesScreenshot"] = _pick_screenshot(
                        screenshots,
                        "distribution-bess",
                        "electrical-distribution-bess",
                        "distribution-bess-charging",
                        "distribution-bess-discharging",
                        "electrical-distribution-bess-charging",
                        "electrical-distribution-bess-discharging",
                    )
                    # Legacy dual screenshot fields: prefer the unified BESS capture.
                    section_dict["bessDistributionChargingScreenshot"] = _pick_screenshot(
                        screenshots,
                        "distribution-bess",
                        "electrical-distribution-bess",
                        "distribution-bess-charging",
                        "electrical-distribution-bess-charging",
                    )
                    section_dict["bessDistributionDischargingScreenshot"] = _pick_screenshot(
                        screenshots,
                        "distribution-bess",
                        "electrical-distribution-bess",
                        "distribution-bess-discharging",
                        "electrical-distribution-bess-discharging",
                    )
                    if isinstance(data, dict) and isinstance(data.get("bessDistributionChargingScreenshot"), str):
                        section_dict["bessDistributionChargingScreenshot"] = _resolve_screenshot_to_base64(
                            data.get("bessDistributionChargingScreenshot")
                        )
                    if isinstance(data, dict) and isinstance(data.get("bessDistributionDischargingScreenshot"), str):
                        section_dict["bessDistributionDischargingScreenshot"] = _resolve_screenshot_to_base64(
                            data.get("bessDistributionDischargingScreenshot")
                        )
                    if isinstance(data, dict) and isinstance(data.get("bessDistributionLinesScreenshot"), str):
                        section_dict["bessDistributionLinesScreenshot"] = _resolve_screenshot_to_base64(
                            data.get("bessDistributionLinesScreenshot")
                        )
                section_dict["transmissionLinesScreenshot"] = _pick_screenshot(
                    screenshots, "transmission", "electrical-transmission"
                )
                if isinstance(data, dict) and isinstance(data.get("transmissionLinesScreenshot"), str):
                    section_dict["transmissionLinesScreenshot"] = _resolve_screenshot_to_base64(data.get("transmissionLinesScreenshot"))
                section_dict["substationsScreenshot"] = _pick_screenshot(
                    screenshots, "substations", "electrical-substations"
                )
                if isinstance(data, dict) and isinstance(data.get("substationsScreenshot"), str):
                    section_dict["substationsScreenshot"] = _resolve_screenshot_to_base64(data.get("substationsScreenshot"))
        elif section_name == "environmental-due-diligence" and isinstance(data, dict):
            # PDF environmental processor expects subsection entries.
            env_src = data.get("environmentalData") if isinstance(data.get("environmentalData"), dict) else data
            boundary_total_acres = _get_boundary_total_acres_from_sections(sections_raw)
            env_subsections = []
            field_map = {
                "federal-wetlands": "federalWetlandsTableData",
                "state-wetlands": "stateWetlandsTableData",
                "fema-flood": "femaFloodTableData",
                "te-species": "teSpeciesTableData",
                "archaeological": "archaeologicalTableData",
                "conservation": "conservationTableData",
                "land-cover": "landCoverTableData",
            }
            title_map = {
                "federal-wetlands": "Federal Wetlands",
                "state-wetlands": "State Wetlands",
                "fema-flood": "FEMA Flood Hazards",
                "te-species": "Threatened & Endangered Species",
                "archaeological": "Archaeological Sites",
                "conservation": "Conservation Easements",
                "land-cover": "Land Cover",
            }
            screenshot_key_map = {
                "federal-wetlands": ("federal-wetlands", "federal_wetlands"),
                "state-wetlands": ("state-wetlands", "state_wetlands"),
                "fema-flood": ("fema-flood", "fema_flood", "fema"),
                "te-species": ("te-species", "te_species"),
                "archaeological": ("archaeological",),
                "conservation": ("conservation",),
                "land-cover": ("land-cover",),
            }

            # Newer report payloads may already provide subsection list.
            if isinstance(env_src.get("subsections"), list):
                for sub in env_src.get("subsections", []):
                    if not isinstance(sub, dict):
                        continue
                    sub_name = _canonical_subsection_name(_to_str(sub.get("name") or sub.get("id") or ""))
                    if sub_name not in field_map:
                        continue
                    table_rows = _get_first_list(
                        sub,
                        [field_map[sub_name], "tableData", "rows", "data"],
                    )
                    analysis_summary = (
                        _to_str((sub.get("environmentalData") or {}).get("analysis_summary") if isinstance(sub.get("environmentalData"), dict) else "")
                        or _to_str(sub.get("analysis_summary") or env_src.get("analysis_summary") or "")
                    )
                    sub_obj: Dict[str, Any] = {
                        "name": sub_name,
                        "title": _to_str(sub.get("title") or title_map[sub_name]),
                        "environmentalData": build_env_subsection_environmental_data(
                            env_src, sub_name, analysis_summary
                        ),
                    }
                    if table_rows:
                        sub_obj[field_map[sub_name]] = table_rows
                    _apply_environmental_table_normalizations(
                        sub_name, sub_obj, field_map, boundary_total_acres
                    )
                    sub_obj["screenshot"] = (
                        _resolve_screenshot_to_base64(sub.get("screenshot"))
                        if sub.get("screenshot")
                        else _pick_screenshot(screenshots, *screenshot_key_map[sub_name])
                    )
                    if sub_name == "archaeological":
                        block = env_src.get("archaeological_analysis") if isinstance(env_src, dict) else None
                        if isinstance(block, dict) and block.get("state_dataset") == "covered":
                            sub_obj["secondaryScreenshot"] = (
                                _resolve_screenshot_to_base64(sub.get("secondaryScreenshot"))
                                if sub.get("secondaryScreenshot")
                                else _pick_screenshot(screenshots, "archaeological-state", "archaeological_state")
                            )
                    env_subsections.append(sub_obj)
            else:
                subsection_defs = [
                    ("federal-wetlands", "Federal Wetlands", ["federalWetlandsTableData", "federal_wetlands_table_data"]),
                    ("state-wetlands", "State Wetlands", ["stateWetlandsTableData", "state_wetlands_table_data"]),
                    ("fema-flood", "FEMA Flood Hazards", ["femaFloodTableData", "fema_flood_table_data"]),
                    ("te-species", "Threatened & Endangered Species", ["teSpeciesTableData", "te_species_table_data"]),
                    ("archaeological", "Archaeological Sites", ["archaeologicalTableData", "archaeological_table_data"]),
                    ("conservation", "Conservation Easements", ["conservationTableData", "conservation_table_data"]),
                    ("land-cover", "Land Cover", ["landCoverTableData", "land_cover_table_data"]),
                ]
                for sub_name, sub_title, candidates in subsection_defs:
                    table_rows = _get_first_list(env_src, candidates)
                    # Handle older raw API shapes (federal_wetlands_analysis, etc.)
                    if not table_rows and isinstance(env_src, dict):
                        if sub_name == "federal-wetlands":
                            block = env_src.get("federal_wetlands_analysis")
                            feats = block.get("features") if isinstance(block, dict) else None
                            if isinstance(feats, list):
                                table_rows = [
                                    {
                                        "wetland_code": _to_str((f.get("properties") or {}).get("attribute") or (f.get("properties") or {}).get("wetland_code") or "-"),
                                        "wetland_type": _to_str((f.get("properties") or {}).get("wetland_type") or "-"),
                                        "state": _to_str((f.get("properties") or {}).get("state") or "-"),
                                    }
                                    for f in feats if isinstance(f, dict)
                                ]
                        elif sub_name == "state-wetlands":
                            block = env_src.get("state_wetlands_analysis")
                            feats = block.get("features") if isinstance(block, dict) else None
                            if isinstance(feats, list):
                                table_rows = [
                                    {
                                        "wetland_code": _to_str((f.get("properties") or {}).get("wetland_code") or "-"),
                                        "wetland_type": _to_str((f.get("properties") or {}).get("wetland_type") or "-"),
                                        "state": _to_str((f.get("properties") or {}).get("state") or "-"),
                                    }
                                    for f in feats if isinstance(f, dict)
                                ]
                        elif sub_name == "fema-flood":
                            block = env_src.get("fema_analysis")
                            feats = block.get("features") if isinstance(block, dict) else None
                            if isinstance(feats, list):
                                table_rows = [
                                    _normalize_fema_flood_table_row(
                                        {
                                            "fld_zone": _to_str((f.get("properties") or {}).get("fld_zone") or "-"),
                                            "zone_subty": _to_str((f.get("properties") or {}).get("zone_subty") or "-"),
                                            "acres": (f.get("properties") or {}).get("areaAcres"),
                                            "percentage": (f.get("properties") or {}).get("percentage"),
                                        },
                                        boundary_total_acres,
                                    )
                                    for f in feats
                                    if isinstance(f, dict)
                                ]
                        elif sub_name == "te-species":
                            block = env_src.get("te_species_analysis")
                            feats = block.get("critical_habitats") if isinstance(block, dict) else None
                            if isinstance(feats, list):
                                table_rows = [
                                    {
                                        "common_name": _to_str((f.get("properties") or {}).get("species") or "Unknown Species"),
                                        "scientific_name": _to_str((f.get("properties") or {}).get("scientific_name") or "-"),
                                        "species_code": _to_str((f.get("properties") or {}).get("spcode") or "-"),
                                        "vip_code": _to_str((f.get("properties") or {}).get("vipcode") or "-"),
                                        "distance_miles": (f.get("properties") or {}).get("distance_miles"),
                                    }
                                    for f in feats if isinstance(f, dict)
                                ]
                        elif sub_name == "archaeological":
                            block = env_src.get("archaeological_analysis")
                            feats = block.get("site_features") if isinstance(block, dict) else None
                            if isinstance(feats, list):
                                table_rows = []
                                for f in feats:
                                    if not isinstance(f, dict):
                                        continue
                                    p = f.get("properties") if isinstance(f.get("properties"), dict) else {}
                                    table_rows.append(
                                        _normalize_archaeological_table_row(
                                            {
                                                "property_name": _to_str(p.get("resource_name") or "Unnamed Property"),
                                                "address": _to_str(p.get("address") or "-"),
                                                "resource_type": _to_str(p.get("resource_type") or "-"),
                                                "class": _to_str(p.get("site_number") or p.get("class") or "-"),
                                                "site_number": _to_str(p.get("site_number") or p.get("class") or "-"),
                                                "inventory_class": _to_str(p.get("site_number") or p.get("class") or "-"),
                                                "distance_miles": p.get("distance_miles"),
                                                "status": _to_str(p.get("status") or "Unknown"),
                                                "certification_date": p.get("certification_date"),
                                                "city": p.get("city"),
                                                "county": p.get("county"),
                                                "state": p.get("state"),
                                                "property_id": p.get("property_id"),
                                                "vicinity": p.get("vicinity"),
                                                "is_nhl": p.get("is_nhl"),
                                                "num_of_contri_bldg": p.get("num_of_contri_bldg", 0),
                                                "num_of_contri_obj": p.get("num_of_contri_obj", 0),
                                                "num_of_contri_sites": p.get("num_of_contri_sites", 0),
                                                "num_of_contri_struct": p.get("num_of_contri_struct", 0),
                                                "nara_url": _to_str(p.get("nara_url") or "-"),
                                                "source": _to_str(display_source_name(p.get("source") or "") or "-"),
                                            }
                                        )
                                    )
                        elif sub_name == "land-cover":
                            block = env_src.get("land_cover_analysis")
                            rows = block.get("classes") if isinstance(block, dict) else None
                            if isinstance(rows, list):
                                table_rows = [
                                    {
                                        "class_name": _to_str(r.get("class_name") or "-"),
                                        "acres": f"{_safe_float(r.get('acres')):.2f}",
                                        "percentage": f"{_safe_float(r.get('percentage')):.1f}%",
                                    }
                                    for r in rows if isinstance(r, dict)
                                ]
                        elif sub_name == "conservation":
                            block = env_src.get("conservation_analysis")
                            feats = block.get("conservation_features") if isinstance(block, dict) else None
                            if isinstance(feats, list):
                                table_rows = []
                                for f in feats:
                                    if not isinstance(f, dict):
                                        continue
                                    p = f.get("properties") if isinstance(f.get("properties"), dict) else {}
                                    table_rows.append(
                                        {
                                            "site_name": _to_str(p.get("site_name") or "Unknown Site"),
                                            "esmt_holder_name": _to_str(p.get("esmt_holder_name") or "-"),
                                            "esmt_purpose": _to_str(p.get("esmt_purpose") or "UNK"),
                                            "distance_miles": p.get("distance_miles"),
                                            "co_esmt_holder1": _to_str(p.get("co_esmt_holder1") or "-"),
                                            "co_esmt_holder2": _to_str(p.get("co_esmt_holder2") or "-"),
                                            "constraintType": _to_str(p.get("constraintType") or "-"),
                                            "county": _to_str(p.get("county") or "-"),
                                            "state": _to_str(p.get("state") or "-"),
                                            "data_agg": _to_str(p.get("data_agg") or "-"),
                                            "data_provider": _to_str(p.get("data_provider") or "-"),
                                            "data_source": _to_str(p.get("data_source") or "-"),
                                            "esmt_acres": p.get("esmt_acres"),
                                            "esmt_duration": _to_str(p.get("esmt_duration") or "-"),
                                            "esmt_holder_type": _to_str(p.get("esmt_holder_type") or "-"),
                                            "esmt_term": _to_str(p.get("esmt_term") or "-"),
                                            "gap_code": _to_str(p.get("gap_code") or "-"),
                                            "iucn_code": _to_str(p.get("iucn_code") or "-"),
                                            "own_type": _to_str(p.get("own_type") or "-"),
                                            "public_access": _to_str(p.get("public_access") or "-"),
                                            "year_est": _to_str(p.get("year_est") if p.get("year_est") is not None else "-"),
                                        }
                                    )
                    sub_obj: Dict[str, Any] = {
                        "name": sub_name,
                        "title": sub_title,
                        "environmentalData": build_env_subsection_environmental_data(env_src, sub_name),
                        "screenshot": _pick_screenshot(screenshots, *screenshot_key_map[sub_name]),
                    }
                    if table_rows:
                        sub_obj[field_map[sub_name]] = table_rows
                    _apply_environmental_table_normalizations(
                        sub_name, sub_obj, field_map, boundary_total_acres
                    )
                    if sub_name == "archaeological":
                        block = env_src.get("archaeological_analysis") if isinstance(env_src, dict) else None
                        if isinstance(block, dict) and block.get("state_dataset") == "covered":
                            sub_obj["secondaryScreenshot"] = _pick_screenshot(
                                screenshots, "archaeological-state", "archaeological_state"
                            )
                    env_subsections.append(sub_obj)
            env_subsections.extend(_env_dataset_subsections(env_src, screenshots))
            section_dict["subsections"] = env_subsections
        elif section_name == "aviation-communication-compliance":
            # PDF aviation processor expects FAA/FCC subsections.
            faa_data = data if isinstance(data, dict) else {}
            fcc_raw = sections_raw.get("fcc")
            fcc_data = _get_data(fcc_raw) if isinstance(fcc_raw, dict) else None
            aviation_subsections: List[Dict[str, Any]] = []
            if isinstance(faa_data, dict) and isinstance(faa_data.get("subsections"), list):
                for sub in faa_data.get("subsections", []):
                    if not isinstance(sub, dict):
                        continue
                    name = _to_str(sub.get("name") or "").strip().lower()
                    if name == "fcc":
                        fcc_payload = sub.get("fccTvStationsData")
                        if isinstance(fcc_payload, dict):
                            fcc_payload = {
                                **fcc_payload,
                                "tv_stations": _fc_to_props_list(fcc_payload.get("tv_stations")),
                                "fm_stations": _fc_to_props_list(fcc_payload.get("fm_stations")),
                                "am_stations": _fc_to_props_list(fcc_payload.get("am_stations")),
                                "asr_towers": _fc_to_props_list(fcc_payload.get("asr_towers")),
                            }
                        aviation_subsections.append({
                            "name": "fcc",
                            "title": _to_str(sub.get("title") or "FCC Compliance"),
                            "fccTvStationsData": fcc_payload,
                            "screenshot": _resolve_screenshot_to_base64(sub.get("screenshot")) if sub.get("screenshot") else _pick_screenshot(screenshots, "fcc"),
                        })
                    elif name == "faa":
                        faa_payload = sub.get("faaObstaclesData")
                        if isinstance(faa_payload, dict):
                            faa_payload = {
                                **faa_payload,
                                "obstacles": _fc_to_props_list(faa_payload.get("obstacles")),
                            }
                        aviation_subsections.append({
                            "name": "faa",
                            "title": _to_str(sub.get("title") or "FAA Compliance"),
                            "faaObstaclesData": faa_payload,
                            "screenshot": _resolve_screenshot_to_base64(sub.get("screenshot")) if sub.get("screenshot") else _pick_screenshot(screenshots, "aviation-communication-compliance", "aviation_communication_compliance", "faa"),
                        })
            has_fcc = any(isinstance(s, dict) and s.get("name") == "fcc" for s in aviation_subsections)
            has_faa = any(isinstance(s, dict) and s.get("name") == "faa" for s in aviation_subsections)

            if isinstance(fcc_data, dict) and not has_fcc:
                fcc_payload = fcc_data.get("fccTvStationsData", fcc_data)
                if isinstance(fcc_payload, dict):
                    fcc_payload = {
                        **fcc_payload,
                        "tv_stations": _fc_to_props_list(fcc_payload.get("tv_stations")),
                        "fm_stations": _fc_to_props_list(fcc_payload.get("fm_stations")),
                        "am_stations": _fc_to_props_list(fcc_payload.get("am_stations")),
                        "asr_towers": _fc_to_props_list(fcc_payload.get("asr_towers")),
                    }
                aviation_subsections.append({
                    "name": "fcc",
                    "title": "FCC Compliance",
                    "fccTvStationsData": fcc_payload,
                    "screenshot": _resolve_screenshot_to_base64(screenshots.get("fcc")),
                })
            if isinstance(faa_data, dict) and not has_faa:
                faa_payload = faa_data.get("faaObstaclesData", faa_data)
                if isinstance(faa_payload, dict):
                    faa_payload = {
                        **faa_payload,
                        "obstacles": _fc_to_props_list(faa_payload.get("obstacles")),
                    }
                aviation_subsections.append({
                    "name": "faa",
                    "title": "FAA Compliance",
                    "faaObstaclesData": faa_payload,
                    "screenshot": _pick_screenshot(
                        screenshots,
                        "aviation-communication-compliance",
                        "aviation_communication_compliance",
                        "faa",
                    ),
                })
            notice = faa_data.get("notice_criteria") if isinstance(faa_data, dict) else None
            if isinstance(notice, dict):
                aviation_subsections.append({
                    "name": "faa-notice-criteria",
                    "title": "FAA Notice Criterion Obstruction Evaluation / Airport Airspace Analysis",
                    "noticeCriteriaData": notice,
                    "screenshot": _pick_screenshot(screenshots, "faa-notice-criteria"),
                })
            if aviation_subsections:
                section_dict["subsections"] = aviation_subsections
        elif section_name == "soil-survey" and isinstance(data, dict):
            # soil_survey often arrives as complex object; processor can work with table list.
            soil_normalized = _normalize_soil_payload(data, screenshots)
            if soil_normalized:
                section_dict.update(soil_normalized)
            elif isinstance(data.get("tableData"), list):
                section_dict["soilSurveyData"] = data.get("tableData")
            elif isinstance(data.get("rows"), list):
                section_dict["soilSurveyData"] = data.get("rows")
            elif isinstance(data.get("soilSurveyData"), list):
                section_dict["soilSurveyData"] = data.get("soilSurveyData")
        elif section_name == "protected-species-analysis" and isinstance(data, dict):
            normalized_ps = _normalize_protected_species_payload(data)
            if normalized_ps:
                section_dict.update(normalized_ps)
            section_dict["screenshot"] = (
                _pick_screenshot(
                    screenshots,
                    "protected-species-analysis",
                    "protected_species_analysis",
                )
                or section_dict.get("screenshot")
            )
        elif section_name == "topography-analysis" and isinstance(data, dict):
            normalized_topo = _normalize_topography_payload(data)
            if normalized_topo:
                section_dict["topographyData"] = normalized_topo
            section_dict["screenshot"] = (
                _pick_screenshot(screenshots, "topography", "topography-analysis")
                or section_dict.get("screenshot")
            )
        elif section_name == "power-plants" and data is not None:
            normalized_pp = _normalize_power_plants_payload(data)
            if normalized_pp:
                section_dict["powerPlantsData"] = normalized_pp
                section_dict["powerPlantsScreenshot"] = _resolve_screenshot_to_base64(
                    screenshots.get("power_plants")
                    or screenshots.get("power-plants")
                    or screenshots.get("powerplants")
                )
        elif section_name == "gas-pipelines" and data is not None:
            normalized_gp = _normalize_gas_pipelines_payload(data)
            if normalized_gp:
                section_dict["gasPipelinesData"] = normalized_gp
                section_dict["gasPipelinesScreenshot"] = _resolve_screenshot_to_base64(
                    screenshots.get("gas_pipelines")
                    or screenshots.get("gas-pipelines")
                    or screenshots.get("pipelines")
                )
        elif section_name == "nearby-water-body" and data is not None:
            section_dict["waterbodiesData"] = data
            section_dict["waterbodiesScreenshot"] = (
                _pick_screenshot(
                    screenshots,
                    "nearby-water-body",
                    "waterbodies",
                    "nearby_water_body",
                    "nearby-waterbody",
                )
                or section_dict.get("screenshot")
            )
        elif section_name == "water-wells" and isinstance(data, dict):
            section_dict["waterWellsData"] = data
            section_dict["waterWellsScreenshot"] = _pick_screenshot(screenshots, "water-wells")
        elif section_name == "fiber-optics" and data is not None:
            section_dict["fiberOpticsData"] = data
            section_dict["fiberOpticsScreenshot"] = (
                _pick_screenshot(
                    screenshots,
                    "fiber-optics",
                    "fiber_optics",
                    "fiberoptics",
                )
                or section_dict.get("screenshot")
            )
        elif section_name == "existing-datacenters" and data is not None:
            from app.services.datacenter_map_images import enrich_existing_datacenters_data

            section_dict["existingDatacentersData"] = enrich_existing_datacenters_data(data)
            section_dict["existingDatacentersScreenshot"] = (
                _pick_screenshot(
                    screenshots,
                    "existing-datacenters",
                    "existing_datacenters",
                    "existing-datacenter",
                )
                or section_dict.get("screenshot")
            )
        elif section_name == "zoning" and isinstance(data, dict):
            zoning_norm = _normalize_zoning_payload(data)
            section_dict.update(zoning_norm)
            section_dict["screenshot"] = (
                _pick_screenshot(screenshots, "zoning", "zoning-analysis")
                or section_dict.get("screenshot")
            )
            logger.info(
                "Zoning export mapping: %s table row(s), zone_resources=%s",
                len(zoning_norm.get("zoningTableData") or []),
                len(zoning_norm.get("zoneResourcesData") or []),
            )
        elif section_name == "financial-incentives" and isinstance(data, dict):
            section_dict.update(_normalize_financial_payload(data))
            section_dict["lowIncomeScreenshot"] = _pick_screenshot(
                screenshots,
                "low-income",
                "financial_incentives_low_income",
                "financial-incentives-low-income",
            )
            if isinstance(data, dict) and isinstance(data.get("lowIncomeScreenshot"), str):
                section_dict["lowIncomeScreenshot"] = _resolve_screenshot_to_base64(data.get("lowIncomeScreenshot"))
            section_dict["energyCommunityScreenshot"] = _pick_screenshot(
                screenshots,
                "energy-community",
                "financial_incentives_energy_community",
                "financial-incentives-energy-community",
            )
            if isinstance(data, dict) and isinstance(data.get("energyCommunityScreenshot"), str):
                section_dict["energyCommunityScreenshot"] = _resolve_screenshot_to_base64(data.get("energyCommunityScreenshot"))
            section_dict["opportunityZonesScreenshot"] = _pick_screenshot(
                screenshots,
                "opportunity-zones",
                "financial_incentives_opportunity_zones",
                "financial-incentives-opportunity-zones",
            )
            if isinstance(data, dict) and isinstance(data.get("opportunityZonesScreenshot"), str):
                section_dict["opportunityZonesScreenshot"] = _resolve_screenshot_to_base64(data.get("opportunityZonesScreenshot"))
        elif section_name == "hurricanes" and isinstance(data, dict):
            section_dict.update(_normalize_hurricane_payload(data))
        elif section_name == "permitting" and data is not None:
            permit_norm = _normalize_permitting_payload(data)
            section_dict["permittingData"] = permit_norm if permit_norm is not None else data
        elif section_name == "land-ownership-details" and data is not None:
            section_dict["parcelData"] = data
            parcels = data.get("parcels") or data.get("parcelData") or [] if isinstance(data, dict) else []
            if isinstance(parcels, list) and parcels:
                per_parcel: List[Optional[str]] = []
                found_any = False
                for n in range(1, len(parcels) + 1):
                    raw_shot = screenshots.get(f"land_ownership_details_parcel_{n}")
                    if raw_shot:
                        per_parcel.append(_resolve_screenshot_to_base64(raw_shot))
                        found_any = True
                    else:
                        per_parcel.append(None)
                if found_any:
                    section_dict["parcelScreenshots"] = per_parcel
        elif data_field and data is not None:
            section_dict[data_field] = data
        try:
            sections.append(Section(**section_dict))
        except Exception as e:
            logger.warning(f"Section '{section_name}' normalization failed: {e}")
            if section_name == "zoning":
                zoning_fallback = _normalize_zoning_payload(data) if isinstance(data, dict) else {}
                table_rows = zoning_fallback.get("zoningTableData") or []
                fallback_dict: Dict[str, Any] = {
                    "sectionName": section_name,
                    "title": title,
                    "screenshot": screenshot,
                    "zoningTableData": table_rows,
                }
                if zoning_fallback.get("zoneResourcesData"):
                    fallback_dict["zoneResourcesData"] = zoning_fallback["zoneResourcesData"]
                if zoning_fallback.get("energyProjectUses"):
                    fallback_dict["energyProjectUses"] = zoning_fallback["energyProjectUses"]
                if zoning_fallback.get("ahjInfo"):
                    fallback_dict["ahjInfo"] = zoning_fallback["ahjInfo"]
                try:
                    sections.append(Section(**fallback_dict))
                    continue
                except Exception as zoning_err:
                    logger.warning(f"Zoning fallback section build failed: {zoning_err}")
            sections.append(Section(sectionName=section_name, title=title, screenshot=screenshot))

    return ReportRequest(
        projectNo=scalar_blank_to_na(project_id),
        projectName=scalar_blank_to_na(project_name),
        location=scalar_blank_to_na(location),
        projectType=scalar_blank_to_na(project_type),
        projectComponents=(
            report_json["project_components"]
            if isinstance(report_json.get("project_components"), list) and report_json["project_components"]
            else None
        ),
        format=ReportFormat.PDF if format == "pdf" else ReportFormat.DOCX,
        sections=sections,
        companyLogo=company_logo or None,
        companyLogoName=company_logo_name or None,
        aiInsights=_ai_insights(sections_raw),
    )


def _ai_insights(sections_raw: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Claude-written report text stored with the report, if it was generated."""
    data = _get_data(sections_raw.get("ai_report_insights")) if sections_raw.get("ai_report_insights") else None
    return data if isinstance(data, dict) else None
