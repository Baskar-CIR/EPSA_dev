"""
PDF-only BESS column whitelist (Excel blue-highlighted cells).

Web report tables keep the wider mandatory list in bess_mandatory_fields.py /
frontend bessDistributionMandatoryFields.ts. Only exported PDF electrical BESS
subsections use these shorter per-operator lists.
"""

from __future__ import annotations

from typing import Any, Callable, Dict, Iterable, List, Optional, Set, Tuple

from .bess_mandatory_fields import (
    canonicalize_bess_field_key,
    flatten_bess_properties,
    is_bess_hidden_display_field,
    resolve_bess_available_key,
    resolve_bess_mandatory_schema_id,
    resolve_bess_report_columns,
)

BESS_PDF_MAX_SEGMENT_COLUMNS = 9

# Shown in PDF segment tables when present; owner_name / sub_category usually move to Properties.
BESS_PDF_BLUE_IDENTITY_FIELDS = ("category", "segment_count")

_FEEDER_CANON = frozenset(
    {
        "feeder_id",
        "feeder_circuit_designation_file",
        "feeder1",
        "feeder2",
        "feeder3",
        "circuit_id",
        "feeder_level_feeder_id",
    }
)


def is_bess_pdf_excluded_display_field(key: str) -> bool:
    """PDF-only: omit distance and date-style utility metadata from tables."""
    if is_bess_hidden_display_field(key):
        return True
    canon = canonicalize_bess_field_key(key)
    if "distance" in canon:
        return True
    if canon.endswith("_date") or "refresh_date" in canon or canon.endswith("_refresh"):
        return True
    if "dg_conque" in canon and "date" in canon:
        return True
    return False


def _pdf_eligible_field_names(field_names: Iterable[str]) -> List[str]:
    return [name for name in field_names if not is_bess_pdf_excluded_display_field(str(name))]


def _segment_column_priority(key: str) -> Tuple[int, str]:
    """Feeder identifiers, then hosting capacity, then voltage — then everything else."""
    canon = canonicalize_bess_field_key(key)
    if canon in _FEEDER_CANON:
        return (0, canon)
    if "hosting" in canon and "capacity" in canon:
        return (1, canon)
    if "hosting_capacity" in canon or canon.startswith("maximum_charging") or canon.startswith(
        "minimum_charging"
    ) or canon.startswith("discharge_maximum") or canon.startswith("discharge_minimum"):
        return (1, canon)
    if "voltage" in canon or "kvll" in canon or canon.endswith("_kv"):
        return (2, canon)
    return (3, canon)


def _finalize_pdf_segment_columns(segment: List[str]) -> List[str]:
    unique: List[str] = []
    seen: Set[str] = set()
    for key in segment:
        canon = canonicalize_bess_field_key(key)
        if canon in seen:
            continue
        seen.add(canon)
        unique.append(key)
    ordered = sorted(unique, key=_segment_column_priority)
    return ordered[:BESS_PDF_MAX_SEGMENT_COLUMNS]

_AVANGRID_PDF_BLUE_CHARGING = (
    "circuit_id",
    "name",
    "operating_voltage_kv",
    "phase",
    "available_hosting_capacity_mw",
    "available_capacity_mw",
    "queued_capacity_mw",
    "rating_mw",
    "substation",
)

_AVANGRID_PDF_BLUE_DISCHARGING = (
    "circuit_id",
    "name",
    "operating_voltage_kv",
    "phase",
    "available_generation_capacity_mw",
    "existing_generation_mw",
    "der_in_queue_mw",
    "rating_mw",
    "substation",
)

BESS_PDF_BLUE_FIELDS_BY_SCHEMA: Dict[str, tuple] = {
    "avangrid_charging_3phase": _AVANGRID_PDF_BLUE_CHARGING,
    "avangrid_charging_non_3phase": _AVANGRID_PDF_BLUE_CHARGING,
    "avangrid_discharging_3phase": _AVANGRID_PDF_BLUE_DISCHARGING,
    "avangrid_discharging_non_3phase": _AVANGRID_PDF_BLUE_DISCHARGING,
    "central_hudson_charging": (
        "base_voltage_(kvll)",
        "base_voltage_kvll",
        "feeder_id",
        "maximum_charging_hosting_capacity_(mw)",
        "maximum_charging_hosting_capacity_mw",
        "minimum_charging_hosting_capacity_(mw)",
        "minimum_charging_hosting_capacity_mw",
        "phases",
        "primary_over_voltage_(mw)",
        "primary_over_voltage_mw",
        "substation_bank_installed_dg_(mw)",
        "substation_bank_installed_dg_mw",
        "substation_bank_queued_dg_(mw)",
        "substation_bank_queued_dg_mw",
        "substation_name",
    ),
    "central_hudson_discharging": (
        "base_voltage_(kvll)",
        "base_voltage_kvll",
        "discharge_maximum_hosting_capacity_(mw)",
        "discharge_maximum_hosting_capacity_mw",
        "discharge_minimum_hosting_capacity_(mw)",
        "discharge_minimum_hosting_capacity_mw",
        "feeder_id",
        "phases",
        "subnameid",
        "substation_bank_peak_demand_(mw)",
        "substation_bank_peak_demand_mw",
        "substation_bank_queued_distributed_generation_capacity_(mw)",
        "substation_bank_queued_distributed_generation_capacity_mw",
    ),
    "comed": (
        "feeder_id",
        "feeder_name",
        "substation_name",
        "feeder_queue_capacity",
        "battery_energy_storage_system_hosting_capacity (kw)",
    ),
    "conedison": (
        "feeder1",
        "feeder2",
        "feeder3",
        "network_name",
        "network_code",
        "battery_energy_storage_hosting_capacity_(mw)",
    ),
    "national_grid_charging_feeder_level": (
        "feeder_circuit_designation_file",
        "feeder_voltage_kv",
        "feeder_maximum_hosting_capacity_mw",
        "feeder_minimum_hosting_capacity_mw",
        "feeder_queued_dg_mw",
        "nyiso_load_zone",
        "operating_company",
        "phases",
        "substation_bank_name",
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
    ),
    "national_grid_charging_substation_level": (
        "feeder_circuit_designation_file",
        "feeder_max_hc_mw",
        "nyiso_load_zone",
        "operating_company",
        "phases",
        "substation_bank_name",
        "substation_bank_peak_mw",
        "substation_bank_queued_dg_mw",
        "substation_bank_installed_dg_mw",
        "substation_bank_thermal_capacity_mw",
        "transmission_node",
    ),
    "national_grid_discharging_feeder_level": (
        "feeder_circuit_designation_file",
        "feeder_voltage_kv",
        "feeder_maximum_hosting_capacity_mw",
        "feeder_minimum_hosting_capacity_mw",
        "feeder_anti_islanding_hosting_capacity_mw",
        "feeder_queued_dg_mw",
        "nyiso_load_zone",
        "operating_company",
        "phases",
        "substation_bank_name",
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
    ),
    "national_grid_discharging_substation_level": (
        "feeder_circuit_designation_file",
        "feeder_maximum_hosting_capacity_mw",
        "nyiso_load_zone",
        "operating_company",
        "phases",
        "substation_bank_name",
        "substation_bank_peak_mw",
        "substation_bank_queued_dg_mw",
        "substation_bank_installed_dg_mw",
        "substation_bank_thermal_capacity_mw",
        "transmission_node",
    ),
    "nyseg_charging": (
        "circuit_id",
        "feeder_level_feeder_id",
        "substation_name",
        "number_of_electrical_phases",
        "feeder_base_voltage_(kvll)",
        "feeder_maximum_hosting_capacity_(mw)",
        "feeder_minimum_hosting_capacity_(mw)",
        "feeder_limiting_hosting_capacity_(mw)",
        "feeder_queued_distributed_generation_capacity_(mw)",
        "feeder_load_zone",
    ),
    "nyseg_discharging": (
        "circuit_id",
        "feeder_level_feeder_id",
        "substation_name",
        "number_of_electrical_phases",
        "feeder_base_voltage_(kvll)",
        "feeder_maximum_hosting_capacity_(mw)",
        "feeder_minimum_hosting_capacity_(mw)",
        "feeder_queued_distributed_generation_capacity_(mw)",
        "feeder_load_zone",
    ),
    "nyseg_feeder_level": (
        "circuit_id",
        "circuit_name",
        "substation_name",
        "voltage_kv",
        "number_of_phases",
        "phase",
    ),
    "nyseg_substation_level": (
        "substation_name",
        "substation_bank_id",
        "substation_bank_peak_load_(mw)",
        "substation_bank_installed_distributed_generation_(mw)",
        "substation_bank_queued_distributed_generation_(mw)",
        "substation_bank_thermal_capacity_(mw)",
    ),
    "orange_rockland_charging": (
        "circuit_id",
        "substation_name",
        "voltage_kv",
        "maximum_energy_storage_charging_capacity_(mw)",
        "maximum_energy_storage_charging_capacity_mw",
        "minimum_energy_storage_charging_capacity_(mw)",
        "minimum_energy_storage_charging_capacity_mw",
    ),
    "orange_rockland_discharging": (
        "circuit_id",
        "substation_name",
        "voltage_kv",
        "maximum_energy_storage_discharging_capacity_(mw)",
        "maximum_energy_storage_discharging_capacity_mw",
        "minimum_energy_storage_discharging_capacity_(mw)",
        "minimum_energy_storage_discharging_capacity_mw",
    ),
    "unknown": (
        "feeder_id",
        "feeder_circuit_designation_file",
        "circuit_id",
        "substation_name",
        "voltage_kv",
        "feeder_voltage_kv",
        "hosting_capacity_mw",
        "feeder_maximum_hosting_capacity_mw",
        "primary_hosting_capacity_mw",
    ),
}


def pdf_blue_fields_for_rows(rows: List[Dict[str, Any]]) -> List[str]:
    """Ordered PDF blue columns for the schema mix in ``rows``."""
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

    for key in BESS_PDF_BLUE_IDENTITY_FIELDS:
        push(key)
    for schema in schemas:
        for key in BESS_PDF_BLUE_FIELDS_BY_SCHEMA.get(schema, ()):
            push(key)
    return ordered


def resolve_bess_pdf_report_columns(
    available_keys: Iterable[str],
    rows: Optional[List[Dict[str, Any]]] = None,
) -> List[str]:
    """PDF BESS tables: Excel blue columns only."""
    keys = list(available_keys)
    wanted = pdf_blue_fields_for_rows(rows or [])
    columns: List[str] = []
    seen: Set[str] = set()
    for key in wanted:
        actual = resolve_bess_available_key(key, keys)
        if not actual or actual in seen:
            continue
        columns.append(actual)
        seen.add(actual)
    return columns


def filter_bess_properties_for_pdf(props: Dict[str, Any]) -> Dict[str, Any]:
    """Shrink one BESS row to web-mandatory fields (PDF column picker may use a subset)."""
    if not isinstance(props, dict):
        return {}
    flat = flatten_bess_properties(props)
    allowed = set(resolve_bess_report_columns(flat.keys(), [flat]))
    filtered: Dict[str, Any] = {}
    for key, value in flat.items():
        if key in allowed and not is_bess_hidden_display_field(str(key)):
            filtered[key] = value
    if "distance_from_edge" in flat:
        filtered["distance_from_edge"] = flat["distance_from_edge"]
    if "segment_count" in flat:
        filtered["segment_count"] = flat["segment_count"]
    return filtered


PartitionFn = Callable[
    [list, Any, List[str]],
    Tuple[List[Tuple[str, Any]], List[str]],
]


def plan_bess_pdf_shared_properties(
    lines_to_display: list,
    line_to_dict: Any,
    available_keys: Iterable[str],
    display_rows: List[Dict[str, Any]],
    partition_fn: PartitionFn,
) -> List[Tuple[str, Any]]:
    """Cross-category Properties block (same role as web shared Properties)."""
    keys = list(available_keys)
    wide = _pdf_eligible_field_names(resolve_bess_report_columns(keys, display_rows))
    constant_fields, _ = partition_fn(lines_to_display, line_to_dict, wide)
    return [
        (key, value)
        for key, value in constant_fields
        if not is_bess_pdf_excluded_display_field(str(key))
    ]


def plan_bess_pdf_category_local_properties(
    category_lines: list,
    line_to_dict: Any,
    available_keys: Iterable[str],
    display_rows: List[Dict[str, Any]],
    partition_fn: PartitionFn,
    shared_property_keys: Iterable[str],
) -> List[Tuple[str, Any]]:
    """Category-only constants not already shown in shared Properties."""
    keys = list(available_keys)
    wide = _pdf_eligible_field_names(resolve_bess_report_columns(keys, display_rows))
    constant_fields, _ = partition_fn(category_lines, line_to_dict, wide)
    shared_canon = {canonicalize_bess_field_key(key) for key in shared_property_keys}
    local: List[Tuple[str, Any]] = []
    for key, value in constant_fields:
        if str(key).lower() == "owner_name":
            continue
        canon = canonicalize_bess_field_key(str(key))
        if canon in shared_canon or is_bess_pdf_excluded_display_field(str(key)):
            continue
        local.append((key, value))
    return local


def plan_bess_pdf_segment_column_keys(
    lines_to_display: list,
    line_to_dict: Any,
    available_keys: Iterable[str],
    display_rows: List[Dict[str, Any]],
    partition_fn: PartitionFn,
) -> List[str]:
    """
    Up to 9 segment columns for one category:
    blue varying fields first, then wide mandatory fillers (no distance/date), prioritized.
    """
    keys = list(available_keys)
    blue_candidates = _pdf_eligible_field_names(
        resolve_bess_pdf_report_columns(keys, display_rows),
    )
    _, blue_varying = partition_fn(lines_to_display, line_to_dict, blue_candidates)
    blue_varying = _pdf_eligible_field_names(blue_varying)

    varying_by_canon = {canonicalize_bess_field_key(key): key for key in blue_varying}
    segment: List[str] = []
    for wanted in pdf_blue_fields_for_rows(display_rows):
        if is_bess_pdf_excluded_display_field(wanted):
            continue
        canon = canonicalize_bess_field_key(wanted)
        actual = varying_by_canon.get(canon)
        if not actual:
            continue
        segment.append(actual)
        if len(segment) >= BESS_PDF_MAX_SEGMENT_COLUMNS:
            return _finalize_pdf_segment_columns(segment)

    if len(segment) < BESS_PDF_MAX_SEGMENT_COLUMNS:
        wide_candidates = _pdf_eligible_field_names(
            resolve_bess_report_columns(keys, display_rows),
        )
        _, wide_varying = partition_fn(
            lines_to_display,
            line_to_dict,
            wide_candidates,
        )
        wide_varying = _pdf_eligible_field_names(wide_varying)
        segment_canon = {canonicalize_bess_field_key(key) for key in segment}
        fillers = sorted(
            [
                key
                for key in wide_varying
                if canonicalize_bess_field_key(key) not in segment_canon
            ],
            key=lambda name: canonicalize_bess_field_key(name),
        )
        for key in fillers:
            segment.append(key)
            segment_canon.add(canonicalize_bess_field_key(key))
            if len(segment) >= BESS_PDF_MAX_SEGMENT_COLUMNS:
                break

    return _finalize_pdf_segment_columns(segment)


def plan_bess_pdf_segment_tables(
    lines_to_display: list,
    line_to_dict: Any,
    available_keys: Iterable[str],
    display_rows: List[Dict[str, Any]],
    partition_fn: PartitionFn,
) -> Tuple[List[Tuple[str, Any]], List[str]]:
    """Backward-compatible wrapper (shared properties + segment columns)."""
    shared = plan_bess_pdf_shared_properties(
        lines_to_display,
        line_to_dict,
        available_keys,
        display_rows,
        partition_fn,
    )
    segment = plan_bess_pdf_segment_column_keys(
        lines_to_display,
        line_to_dict,
        available_keys,
        display_rows,
        partition_fn,
    )
    return shared, segment