"""Operator-wise mandatory BESS PDF/report columns. Mirrors the frontend whitelist."""

from __future__ import annotations

import re
from typing import Any, Dict, Iterable, List, Optional, Set

BESS_DISPLAY_IDENTITY_FIELDS = (
    "owner_name",
    "category",
    "sub_category",
)
BESS_HIDDEN_DISPLAY_FIELDS = {
    "distance_from_edge",
    "objectid",
    "object_id",
    "objectid_1",
    "shape_length",
    "shape__length",
    "gridforce_feeder_url",
    "gridforce_substation_url",
    "master_circuit_designation_file",
}

_AVANGRID_CHARGING = (
    "circuit_id",
    "name",
    "operating_voltage_kv",
    "peak_load_mw",
    "peak_load_mva",
    "phase",
    "available_capacity_mw",
    "available_hosting_capacity_mw",
    "queued_capacity_mw",
    "queued_capacity_mw1",
    "rating_mva",
    "rating_mw",
    "remaining_capacity_mw",
    "remaining_load_capacity_kw",
    "remaining_load_capacity_mw",
    "substation",
    "symbol_range_number",
    "transmission_pnode_id",
    "transmission_node_id",
    "calculate_location_hosting_capacity_kw",
)
_AVANGRID_DISCHARGING = (
    "circuit_id",
    "name",
    "operating_voltage_kv",
    "peak_load_mw",
    "peak_load_mva",
    "phase",
    "available_generation_capacity_mw",
    "existing_generation_mw",
    "der_in_queue_mw",
    "rating_mva",
    "rating_mw",
    "remaining_capacity_mw",
    "remaining_load_capacity_kw",
    "remaining_load_capacity_mw",
    "substation",
    "symbol_range_number",
    "transmission_pnode_id",
    "transmission_node_id",
    "calculate_location_hosting_capacity_kw",
)

BESS_MANDATORY_FIELDS_BY_SCHEMA: Dict[str, tuple] = {
    "avangrid_charging_3phase": _AVANGRID_CHARGING,
    "avangrid_charging_non_3phase": _AVANGRID_CHARGING,
    "avangrid_discharging_3phase": _AVANGRID_DISCHARGING,
    "avangrid_discharging_non_3phase": _AVANGRID_DISCHARGING,
    "central_hudson_charging": (
        "feeder_id",
        "section_id",
        "substation_name",
        "distance_to_substation",
        "nyiso_load_zone",
        "phases",
        "notes",
        "base_voltage_(kvll)",
        "base_voltage_kvll",
        "hca_refresh_date",
        "dg_conque_refresh_date",
        "transmission_node_ptid",
        "substation_3v0_upgrade_status",
        "maximum_charging_hosting_capacity_(mw)",
        "maximum_charging_hosting_capacity_mw",
        "minimum_charging_hosting_capacity_(mw)",
        "minimum_charging_hosting_capacity_mw",
        "minimum_hosting_capacity_(mw)",
        "minimum_hosting_capacity_mw",
        "primary_over_voltage_(mw)",
        "primary_over_voltage_mw",
        "primary_under_voltage_(mw)",
        "primary_under_voltage_mw",
        "primary_over_deviation_(mw)",
        "primary_over_deviation_mw",
        "regulator_deviation_(mw)",
        "regulator_deviation_mw",
        "flicker_mw",
        "thermal_charging_from_load_(mw)",
        "thermal_charging_from_load_mw",
        "thermal_discharging_from_load_(mw)",
        "thermal_discharging_from_load_mw",
        "unintentional_islanding_constraint_(mw)",
        "unintentional_islanding_constraint_mw",
        "dg_installed_since_last_hca_refresh_(mw)",
        "dg_installed_since_last_hca_refresh_mw",
        "queued_distributed_energy_resources_capacity_(mw)",
        "queued_distributed_energy_resources_capacity_mw",
        "installed_distributed_energy_resources_capacity_(mw)",
        "installed_distributed_energy_resources_capacity_mw",
        "mw_change_unrestricted_peak_vs_scheduled_charging_peak",
        "substation_bank_peak_2022_(mw)",
        "substation_bank_peak_2022_mw",
        "substation_bank_installed_dg_(mw)",
        "substation_bank_installed_dg_mw",
        "substation_bank_queued_dg_(mw)",
        "substation_bank_total_dg_(mw)",
        "substation_bank_thermal_capacity_(mva)",
        "substation_bank_thermal_capacity_mva",
    ),
    "central_hudson_discharging": (
        "feeder_id",
        "section_id",
        "substation_name",
        "distance_to_substation",
        "nyiso_load_zone",
        "phases",
        "notes",
        "base_voltage_(kvll)",
        "base_voltage_kvll",
        "hca_refresh_date",
        "dg_conque_refresh_date",
        "transmission_node_ptid",
        "substation_3v0_upgrade_status",
        "threshold_3v0_value",
        "discharge_maximum_hosting_capacity_(mw)",
        "discharge_maximum_hosting_capacity_mw",
        "discharge_minimum_hosting_capacity_(mw)",
        "grouped_maximum_hosting_capacity_(mw)",
        "grouped_maximum_hosting_capacity_mw",
        "grouped_minimum_hosting_capacity_(mw)",
        "primary_over_voltage_mw",
        "primary_voltage_deviation_mw",
        "voltage_regulator_deviation_mw",
        "flicker_mw",
        "bess_discharging_thermal_mw",
        "unintentional_islanding_constraint_(mw)",
        "unintentional_islanding_constraint_mw",
        "distributed_generation_installed_since_last_hca_(mw)",
        "mw_change_unrestricted_peak_vs_scheduled_charging_peak",
        "substation_bank_peak_demand_(mw)",
        "substation_bank_installed_distributed_generation_capacity_(mw)",
        "substation_bank_queued_distributed_generation_capacity_(mw)",
        "substation_bank_total_distributed_generation_capacity_(mw)",
        "substation_bank_thermal_capacity_mva",
        "installed_der_mw",
        "queued_der_mw",
        "maxhostingcapacity",
        "minhostingcapacity",
    ),
    "comed": (
        "feeder_id",
        "feeder_name",
        "substation_name",
        "buffer_distance",
        "feeder_queue_capacity",
        "in_queue_data_refresh_date",
        "battery_energy_storage_system_hosting_capacity (kw)",
        "photovoltaic_hosting_capacity (kw)",
    ),
    "conedison": (
        "feeder1",
        "feeder2",
        "feeder3",
        "network_name",
        "network_code",
        "geographic_division",
        "notes",
        "battery_energy_storage_hosting_capacity_(mw)",
        "feeders_in_plate",
        "m&s_plate",
    ),
    "national_grid_charging_feeder_level": (
        "feeder_circuit_designation_file",
        "feeder_voltage_kv",
        "feeder_maximum_hosting_capacity_mw",
        "feeder_minimum_hosting_capacity_mw",
        "feeder_queued_dg_mw",
        "feeder_installed_dg_mw",
        "feeder_dg_connected_since_refresh",
        "feeder_dg_refresh_date",
        "hca_refresh_date",
        "nyiso_load_zone",
        "operating_company",
        "phases",
        "notes",
        "substation_bank_name",
        "substation_backfeed_protection",
    ),
    "national_grid_charging_primary_level": (
        "feeder_circuit_designation_file",
        "primary_id",
        "primary_voltage_kv",
        "primary_hosting_capacity_mw",
        "primary_hosting_capacity_under_voltage_mw",
        "primary_hosting_capacity_voltage_deviation_mw",
        "primary_hc_regulator_deviation_mw",
        "primary_hc_thermal_from_load_mw",
        "feeder_rating",
        "substation_bank_rating",
        "distance_to_substation",
    ),
    "national_grid_charging_substation_level": (
        "feeder_circuit_designation_file",
        "feeder_max_hc_mw",
        "hca_refresh_date",
        "nyiso_load_zone",
        "nyiso_transmission_subzone",
        "nyiso_transmission_node_ptid",
        "operating_company",
        "phases",
        "substation_bank_name",
        "substation_bank_peak_mw",
        "substation_bank_queued_dg_mw",
        "substation_bank_installed_dg_mw",
        "substation_bank_total_dg_mw",
        "substation_bank_thermal_capacity_mw",
        "substation_bank_3v0_threshold_mw",
        "substation_bank_charge_peak_delta_mw",
        "substation_bank_discharge_min_delta_mw",
        "substation_bank_dg_connected_since_refresh",
        "substation_dg_refresh_date",
        "substation_backfeed_protection",
        "transmission_node",
    ),
    "national_grid_discharging_feeder_level": (
        "feeder_circuit_designation_file",
        "feeder_voltage_kv",
        "feeder_maximum_hosting_capacity_mw",
        "feeder_minimum_hosting_capacity_mw",
        "feeder_anti_islanding_hosting_capacity_mw",
        "feeder_queued_dg_mw",
        "feeder_installed_dg_mw",
        "feeder_dg_connected_since_refresh",
        "feeder_dg_refresh_date",
        "hca_refresh_date",
        "nyiso_load_zone",
        "operating_company",
        "phases",
        "notes",
        "substation_bank_name",
        "substation_backfeed_protection",
    ),
    "national_grid_discharging_primary_level": (
        "feeder_circuit_designation_file",
        "primary_id",
        "primary_voltage_kv",
        "primary_hosting_capacity_mw",
        "primary_hosting_capacity_anti_islanding_mw",
        "primary_hosting_capacity_flicker",
        "primary_hosting_capacity_over_voltage_kv",
        "primary_hosting_capacity_under_voltage_mw",
        "primary_hosting_capacity_voltage_deviation_mw",
        "primary_hosting_capacity_regulator_deviation_mw",
        "primary_hosting_capacity_thermal_from_generation_mw",
        "primary_hosting_capacity_thermal_from_load_mw",
        "distance_to_substation",
    ),
    "national_grid_discharging_substation_level": (
        "feeder_circuit_designation_file",
        "feeder_maximum_hosting_capacity_mw",
        "hca_refresh_date",
        "nyiso_load_zone",
        "nyiso_transmission_subzone",
        "nyiso_transmission_node_ptid",
        "operating_company",
        "phases",
        "substation_bank_name",
        "substation_bank_peak_mw",
        "substation_bank_queued_dg_mw",
        "substation_bank_installed_dg_mw",
        "substation_bank_total_dg_mw",
        "substation_bank_thermal_capacity_mw",
        "substation_bank_3v0_threshold_mw",
        "substation_bank_charge_peak_delta_mw",
        "substation_bank_discharge_min_delta_mw",
        "substation_bank_dg_connected_since_refresh",
        "substation_dg_refresh_date",
        "substation_backfeed_protection",
        "transmission_node",
    ),
    "nyseg_charging": (
        "circuit_id",
        "feeder_level_feeder_id",
        "substation_name",
        "operating_company",
        "electrical_phase_configuration",
        "number_of_electrical_phases",
        "feeder_base_voltage_(kvll)",
        "feeder_maximum_hosting_capacity_(mw)",
        "feeder_minimum_hosting_capacity_(mw)",
        "feeder_limiting_hosting_capacity_(mw)",
        "feeder_phase_level_hosting_capacity_(mw)",
        "feeder_queued_distributed_generation_capacity_(mw)",
        "feeder_connected_distributed_generation_capacity_(mw)",
        "feeder_distributed_generation_capacity_added_since_last_hca_(mw)",
        "feeder_hca_refresh_date",
        "feeder_dg_connected_in_queue_refresh_date",
        "feeder_load_zone",
        "feeder_nyiso_transmission_node_ptid",
        "feeder_estimated_3v0_protection_threshold_(mva)",
        "feeder_technical_notes",
        "nodal_section_id",
        "nodal_section_hosting_capacity_(mw)",
        "nodal_feeder",
        "nodal_base_voltage_(kvll)",
        "nodal_bank_rating_(mw)",
        "nodal_feeder_rating_(mva)",
        "nodal_flicker_value_(mw)",
        "nodal_anti_islanding_(mw)",
        "nodal_primary_over_voltage_deviation_(mw)",
        "nodal_primary_under_voltage_deviation_(mw)",
        "nodal_primary_voltage_deviation_(mw)",
        "nodal_voltage_regulator_deviation_(mw)",
        "nodal_thermal_generation_(mw)",
        "nodal_thermal_load_(mw)",
        "line_type",
        "overhead_underground_classification",
    ),
    "nyseg_discharging": (
        "circuit_id",
        "feeder_level_feeder_id",
        "substation_name",
        "operating_company",
        "electrical_phase_configuration",
        "number_of_electrical_phases",
        "feeder_base_voltage_(kvll)",
        "feeder_maximum_hosting_capacity_(mw)",
        "feeder_minimum_hosting_capacity_(mw)",
        "feeder_queued_distributed_generation_capacity_(mw)",
        "feeder_connected_distributed_generation_capacity_(mw)",
        "feeder_distributed_generation_capacity_added_since_last_hca_(mw)",
        "feeder_hca_refresh_date",
        "feeder_dg_connected_in_queue_refresh_date",
        "feeder_load_zone",
        "feeder_nyiso_transmission_node_ptid",
        "feeder_estimated_3v0_protection_threshold_(mva)",
        "feeder_technical_notes",
        "nodal_section_id",
        "nodal_section_hosting_capacity_(mw)",
        "nodal_feeder",
        "nodal_base_voltage_(kvll)",
        "nodal_bank_rating_(mw)",
        "nodal_feeder_rating_(mva)",
        "nodal_flicker_value_(mw)",
        "nodal_anti_islanding_(mw)",
        "nodal_primary_over_voltage_deviation_(mw)",
        "nodal_primary_voltage_deviation_(mw)",
        "nodal_voltage_regulator_deviation_(mw)",
        "nodal_thermal_generation_(mw)",
        "line_type",
        "overhead_underground_classification",
    ),
    "nyseg_feeder_level": (
        "circuit_id",
        "circuit_name",
        "substation_name",
        "voltage_kv",
        "number_of_phases",
        "phase",
        "line_type",
        "over_underground",
    ),
    "nyseg_substation_level": (
        "substation_name",
        "substation_bank_id",
        "operating_company",
        "substation_backfeed_protection_status",
        "substation_bank_peak_load_(mw)",
        "substation_bank_installed_distributed_generation_(mw)",
        "substation_bank_queued_distributed_generation_(mw)",
        "substation_bank_thermal_capacity_(mw)",
        "substation_bank_dg_connected_since_last_refresh_(mw)",
        "substation_dg_data_refresh_date",
    ),
    "orange_rockland_charging": (
        "circuit_id",
        "substation_name",
        "voltage_kv",
        "over_voltage_kv",
        "flicker",
        "construction_type",
        "charged_anti_islanding",
        "charged_voltage_deviation",
        "charged_regulator_deviation",
        "maximum_energy_storage_charging_capacity_(mw)",
        "minimum_energy_storage_charging_capacity_(mw)",
        "thermal_capacity_(mw)",
        "distribution_feeder_rating_(mw)",
        "substation_bank_rating_(mva)",
        "substation_peak_load_(mw)",
        "total_firm_capacity_mw",
        "energy_storage_data_last_updated_date",
        "notes",
        "systemdata",
    ),
    "orange_rockland_discharging": (
        "circuit_id",
        "substation_name",
        "voltage_kv",
        "over_voltage_kv",
        "flicker",
        "construction_type",
        "discharged_anti_islanding",
        "discharged_voltage_deviation",
        "discharged_regulator_deviation",
        "maximum_energy_storage_discharging_capacity_(mw)",
        "minimum_energy_storage_discharging_capacity_(mw)",
        "discharged_thermal_capacity_(mw)",
        "distribution_feeder_rating_(mw)",
        "substation_bank_rating_(mva)",
        "substation_peak_load_(mw)",
        "total_firm_capacity_mw",
        "energy_storage_data_last_updated_date",
        "notes",
        "systemdata",
    ),
    "unknown": (
        "feeder_id",
        "feeder_name",
        "feeder_circuit_designation_file",
        "circuit_id",
        "section_id",
        "substation",
        "substation_name",
        "voltage_kv",
        "feeder_voltage_kv",
        "primary_voltage_kv",
        "operating_voltage_kv",
        "hosting_capacity_kw",
        "hosting_capacity_mw",
        "feeder_maximum_hosting_capacity_mw",
        "primary_hosting_capacity_mw",
    ),
}

_ALL_MANDATORY_CANONICAL = {
    canonicalize
    for fields in BESS_MANDATORY_FIELDS_BY_SCHEMA.values()
    for canonicalize in (
        re.sub(r"_+", "_", re.sub(r"[^a-z0-9]+", "_", key.strip().lower()).strip("_"))
        for key in fields
    )
}


def canonicalize_bess_field_key(key: str) -> str:
    text = str(key or "").strip().lower()
    text = re.sub(r"[^a-z0-9]+", "_", text)
    return re.sub(r"_+", "_", text).strip("_")


def _normalize_owner(owner: Any) -> str:
    text = str(owner or "").strip().lower().replace("&", " and ")
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _category_bucket(category: Any, sub_category: Any) -> str:
    cat = str(category or "").lower()
    if "discharg" in cat:
        return "discharging"
    if "charg" in cat:
        return "charging"
    sub = str(sub_category or "").lower()
    if "discharg" in sub:
        return "discharging"
    if "charg" in sub:
        return "charging"
    return "other"


def _sub_category_key(sub_category: Any) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(sub_category or "").strip().lower())


def resolve_bess_mandatory_schema_id(props: Optional[Dict[str, Any]]) -> str:
    if not props:
        return "unknown"
    owner = _normalize_owner(props.get("owner_name"))
    bucket = _category_bucket(props.get("category"), props.get("sub_category"))
    sub = _sub_category_key(props.get("sub_category"))

    if "avangrid" in owner:
        phase = "non_3phase" if "non" in sub else "3phase"
        if bucket == "discharging":
            return (
                "avangrid_discharging_non_3phase"
                if phase == "non_3phase"
                else "avangrid_discharging_3phase"
            )
        return (
            "avangrid_charging_non_3phase"
            if phase == "non_3phase"
            else "avangrid_charging_3phase"
        )
    if "central hudson" in owner:
        return (
            "central_hudson_discharging"
            if bucket == "discharging"
            else "central_hudson_charging"
        )
    if "comed" in owner:
        return "comed"
    if "conedison" in owner or "con edison" in owner or owner == "coned":
        return "conedison"
    if "national grid" in owner or "national_grid" in owner:
        if "substation" in sub:
            level = "substation_level"
        elif "primary" in sub:
            level = "primary_level"
        else:
            level = "feeder_level"
        prefix = "discharging" if bucket == "discharging" else "charging"
        return f"national_grid_{prefix}_{level}"
    if "nyseg" in owner or "rg e" in owner or "rge" in owner:
        if "substation" in sub:
            return "nyseg_substation_level"
        if "feeder" in sub and bucket == "other":
            return "nyseg_feeder_level"
        if bucket == "discharging":
            return "nyseg_discharging"
        if bucket == "charging":
            return "nyseg_charging"
        return "nyseg_feeder_level" if "feeder" in sub else "nyseg_charging"
    if "orange" in owner and "rockland" in owner:
        return (
            "orange_rockland_discharging"
            if bucket == "discharging"
            else "orange_rockland_charging"
        )
    return "unknown"


def is_bess_hidden_display_field(key: str) -> bool:
    canon = canonicalize_bess_field_key(key)
    return (
        key in BESS_HIDDEN_DISPLAY_FIELDS
        or canon in BESS_HIDDEN_DISPLAY_FIELDS
        or canon == "distance_from_edge"
    )


def _available_key_index(available_keys: Iterable[str]) -> Dict[str, str]:
    index: Dict[str, str] = {}
    for key in available_keys:
        if not key or is_bess_hidden_display_field(key):
            continue
        index.setdefault(key, key)
        index.setdefault(str(key).lower(), key)
        canon = canonicalize_bess_field_key(key)
        if canon:
            index.setdefault(canon, key)
    return index


def resolve_bess_available_key(wanted: str, available_keys: Iterable[str]) -> Optional[str]:
    index = _available_key_index(available_keys)
    return (
        index.get(wanted)
        or index.get(str(wanted).lower())
        or index.get(canonicalize_bess_field_key(wanted))
    )


def mandatory_fields_for_rows(rows: List[Dict[str, Any]]) -> List[str]:
    schemas: List[str] = []
    seen_schemas: Set[str] = set()
    for row in rows:
        schema = resolve_bess_mandatory_schema_id(row)
        if schema not in seen_schemas:
            seen_schemas.add(schema)
            schemas.append(schema)
    if not schemas:
        schemas = ["unknown"]

    ordered: List[str] = []
    seen: Set[str] = set()

    def push(key: str) -> None:
        canon = canonicalize_bess_field_key(key)
        if not canon or canon in seen or is_bess_hidden_display_field(key):
            return
        seen.add(canon)
        ordered.append(key)

    for key in BESS_DISPLAY_IDENTITY_FIELDS:
        push(key)
    for schema in schemas:
        for key in BESS_MANDATORY_FIELDS_BY_SCHEMA.get(schema, ()):
            push(key)
    return ordered


def flatten_bess_properties(props: Dict[str, Any]) -> Dict[str, Any]:
    """Merge top-level props with nested plain dicts / stringified raw (for export + PDF)."""
    out = dict(props)
    raw = props.get("raw")
    if isinstance(raw, str) and raw.strip():
        try:
            import json as _json

            parsed = _json.loads(raw)
            if isinstance(parsed, dict):
                for key, value in parsed.items():
                    if isinstance(value, (dict, list)):
                        continue
                    out.setdefault(key, value)
        except Exception:
            pass
    elif isinstance(raw, dict):
        for key, value in raw.items():
            if isinstance(value, (dict, list)):
                continue
            out.setdefault(key, value)
    for key, value in props.items():
        if key == "raw" or not isinstance(value, dict):
            continue
        for nested_key, nested_value in value.items():
            if isinstance(nested_value, (dict, list)):
                continue
            out.setdefault(nested_key, nested_value)
    return out


def filter_bess_properties_for_report(props: Dict[str, Any]) -> Dict[str, Any]:
    """PDF export only: Excel blue columns (see bess_pdf_blue_columns.py)."""
    from .bess_pdf_blue_columns import filter_bess_properties_for_pdf

    return filter_bess_properties_for_pdf(props)


def resolve_bess_report_columns(
    available_keys: Iterable[str],
    rows: Optional[List[Dict[str, Any]]] = None,
) -> List[str]:
    keys = list(available_keys)
    wanted = mandatory_fields_for_rows(rows or [])
    columns: List[str] = []
    seen: Set[str] = set()
    for key in wanted:
        actual = resolve_bess_available_key(key, keys)
        if not actual or actual in seen:
            continue
        columns.append(actual)
        seen.add(actual)
    return columns
