"""Helpers for per-subsection environmental report metadata."""

import json
from typing import Any, Dict, Optional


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


_ENV_ANALYSIS_BLOCKS: Dict[str, tuple[str, str, Optional[str]]] = {
    "federal-wetlands": ("federal_wetlands_analysis", "features", "total_acres"),
    "state-wetlands": ("state_wetlands_analysis", "features", "total_acres"),
    "fema-flood": ("fema_analysis", "features", None),
    "te-species": ("te_species_analysis", "critical_habitats", None),
    "archaeological": ("archaeological_analysis", "site_features", None),
    "conservation": ("conservation_analysis", "conservation_features", None),
    "land-cover": ("land_cover_analysis", "classes", "total_acres"),
    "cropland": ("cropland_analysis", "classes", "total_acres"),
}


def extract_env_subsection_env_data(env_src: Dict[str, Any], sub_name: str) -> Dict[str, Any]:
    """Pull per-subsection summary and counts from raw environmental analysis blocks."""
    block_spec = _ENV_ANALYSIS_BLOCKS.get(sub_name)
    result: Dict[str, Any] = {
        "analysis_summary": "",
        "total_acres": 0.0,
        "features_count": 0,
        "critical_habitats_count": 0,
        "sites_count": 0,
        "conservation_easements_count": 0,
    }
    if not block_spec or not isinstance(env_src, dict):
        return result

    block_key, features_key, acres_key = block_spec
    block = env_src.get(block_key)
    if not isinstance(block, dict):
        return result

    result["analysis_summary"] = _to_str(block.get("analysis_summary") or "")
    if acres_key:
        result["total_acres"] = _safe_float(block.get(acres_key))

    feats = block.get(features_key)
    if isinstance(feats, list):
        count = len(feats)
        result["features_count"] = count
        if sub_name == "te-species":
            result["critical_habitats_count"] = count
        elif sub_name == "archaeological":
            result["sites_count"] = count
        elif sub_name == "conservation":
            result["conservation_easements_count"] = count

    return result


def build_env_subsection_environmental_data(
    env_src: Dict[str, Any],
    sub_name: str,
    analysis_summary: str = "",
) -> Dict[str, Any]:
    """Merge explicit subsection summary with metadata from raw analysis blocks."""
    meta = extract_env_subsection_env_data(env_src, sub_name)
    summary = analysis_summary.strip() or meta["analysis_summary"]
    env_data: Dict[str, Any] = {"analysis_summary": summary}
    if meta["total_acres"]:
        env_data["total_acres"] = meta["total_acres"]
    if meta["features_count"]:
        env_data["features_count"] = meta["features_count"]
    if meta["critical_habitats_count"]:
        env_data["critical_habitats_count"] = meta["critical_habitats_count"]
    if meta["sites_count"]:
        env_data["sites_count"] = meta["sites_count"]
    if meta["conservation_easements_count"]:
        env_data["conservation_easements_count"] = meta["conservation_easements_count"]
    return env_data
