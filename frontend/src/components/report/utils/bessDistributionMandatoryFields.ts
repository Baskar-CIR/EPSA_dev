/**
 * Operator-wise mandatory BESS report columns.
 * Lists follow the utility hosting schemas (Excel mandatory sets) and the
 * live `us_bess_distribution_line.raw` keys. GIS ids and Distance From Edge
 * are never display columns.
 */

export type BessMandatorySchemaId =
  | 'avangrid_charging_3phase'
  | 'avangrid_charging_non_3phase'
  | 'avangrid_discharging_3phase'
  | 'avangrid_discharging_non_3phase'
  | 'central_hudson_charging'
  | 'central_hudson_discharging'
  | 'comed'
  | 'conedison'
  | 'national_grid_charging_feeder_level'
  | 'national_grid_charging_primary_level'
  | 'national_grid_charging_substation_level'
  | 'national_grid_discharging_feeder_level'
  | 'national_grid_discharging_primary_level'
  | 'national_grid_discharging_substation_level'
  | 'nyseg_charging'
  | 'nyseg_discharging'
  | 'nyseg_feeder_level'
  | 'nyseg_substation_level'
  | 'orange_rockland_charging'
  | 'orange_rockland_discharging'
  | 'unknown';

/** Always eligible identity columns when present. Never includes distance_from_edge. */
export const BESS_DISPLAY_IDENTITY_FIELDS = [
  'owner_name',
  'category',
  'sub_category',
] as const;

export const BESS_HIDDEN_DISPLAY_FIELDS = new Set([
  'distance_from_edge',
  'objectid',
  'object_id',
  'objectid_1',
  'shape_length',
  'shape__length',
  'gridforce_feeder_url',
  'gridforce_substation_url',
  'master_circuit_designation_file',
]);

const AVANGRID_CHARGING = [
  'circuit_id',
  'name',
  'operating_voltage_kv',
  'peak_load_mw',
  'peak_load_mva',
  'phase',
  'available_capacity_mw',
  'available_hosting_capacity_mw',
  'queued_capacity_mw',
  'queued_capacity_mw1',
  'rating_mva',
  'rating_mw',
  'remaining_capacity_mw',
  'remaining_load_capacity_kw',
  'remaining_load_capacity_mw',
  'substation',
  'symbol_range_number',
  'transmission_pnode_id',
  'transmission_node_id',
  'calculate_location_hosting_capacity_kw',
] as const;

const AVANGRID_DISCHARGING = [
  'circuit_id',
  'name',
  'operating_voltage_kv',
  'peak_load_mw',
  'peak_load_mva',
  'phase',
  'available_generation_capacity_mw',
  'existing_generation_mw',
  'der_in_queue_mw',
  'rating_mva',
  'rating_mw',
  'remaining_capacity_mw',
  'remaining_load_capacity_kw',
  'remaining_load_capacity_mw',
  'substation',
  'symbol_range_number',
  'transmission_pnode_id',
  'transmission_node_id',
  'calculate_location_hosting_capacity_kw',
] as const;

export const BESS_MANDATORY_FIELDS_BY_SCHEMA: Record<BessMandatorySchemaId, readonly string[]> = {
  avangrid_charging_3phase: AVANGRID_CHARGING,
  avangrid_charging_non_3phase: AVANGRID_CHARGING,
  avangrid_discharging_3phase: AVANGRID_DISCHARGING,
  avangrid_discharging_non_3phase: AVANGRID_DISCHARGING,
  central_hudson_charging: [
    'feeder_id',
    'section_id',
    'substation_name',
    'distance_to_substation',
    'nyiso_load_zone',
    'phases',
    'notes',
    'base_voltage_(kvll)',
    'base_voltage_kvll',
    'hca_refresh_date',
    'dg_conque_refresh_date',
    'transmission_node_ptid',
    'substation_3v0_upgrade_status',
    'maximum_charging_hosting_capacity_(mw)',
    'maximum_charging_hosting_capacity_mw',
    'minimum_charging_hosting_capacity_(mw)',
    'minimum_charging_hosting_capacity_mw',
    'minimum_hosting_capacity_(mw)',
    'minimum_hosting_capacity_mw',
    'primary_over_voltage_(mw)',
    'primary_over_voltage_mw',
    'primary_under_voltage_(mw)',
    'primary_under_voltage_mw',
    'primary_over_deviation_(mw)',
    'primary_over_deviation_mw',
    'regulator_deviation_(mw)',
    'regulator_deviation_mw',
    'flicker_mw',
    'thermal_charging_from_load_(mw)',
    'thermal_charging_from_load_mw',
    'thermal_discharging_from_load_(mw)',
    'thermal_discharging_from_load_mw',
    'unintentional_islanding_constraint_(mw)',
    'unintentional_islanding_constraint_mw',
    'dg_installed_since_last_hca_refresh_(mw)',
    'dg_installed_since_last_hca_refresh_mw',
    'queued_distributed_energy_resources_capacity_(mw)',
    'queued_distributed_energy_resources_capacity_mw',
    'installed_distributed_energy_resources_capacity_(mw)',
    'installed_distributed_energy_resources_capacity_mw',
    'mw_change_unrestricted_peak_vs_scheduled_charging_peak',
    'substation_bank_peak_2022_(mw)',
    'substation_bank_peak_2022_mw',
    'substation_bank_installed_dg_(mw)',
    'substation_bank_installed_dg_mw',
    'substation_bank_queued_dg_(mw)',
    'substation_bank_total_dg_(mw)',
    'substation_bank_thermal_capacity_(mva)',
    'substation_bank_thermal_capacity_mva',
  ],
  central_hudson_discharging: [
    'feeder_id',
    'section_id',
    'substation_name',
    'distance_to_substation',
    'nyiso_load_zone',
    'phases',
    'notes',
    'base_voltage_(kvll)',
    'base_voltage_kvll',
    'hca_refresh_date',
    'dg_conque_refresh_date',
    'transmission_node_ptid',
    'substation_3v0_upgrade_status',
    'threshold_3v0_value',
    'discharge_maximum_hosting_capacity_(mw)',
    'discharge_maximum_hosting_capacity_mw',
    'discharge_minimum_hosting_capacity_(mw)',
    'grouped_maximum_hosting_capacity_(mw)',
    'grouped_maximum_hosting_capacity_mw',
    'grouped_minimum_hosting_capacity_(mw)',
    'primary_over_voltage_mw',
    'primary_voltage_deviation_mw',
    'voltage_regulator_deviation_mw',
    'flicker_mw',
    'bess_discharging_thermal_mw',
    'unintentional_islanding_constraint_(mw)',
    'unintentional_islanding_constraint_mw',
    'distributed_generation_installed_since_last_hca_(mw)',
    'mw_change_unrestricted_peak_vs_scheduled_charging_peak',
    'substation_bank_peak_demand_(mw)',
    'substation_bank_installed_distributed_generation_capacity_(mw)',
    'substation_bank_queued_distributed_generation_capacity_(mw)',
    'substation_bank_total_distributed_generation_capacity_(mw)',
    'substation_bank_thermal_capacity_mva',
    'installed_der_mw',
    'queued_der_mw',
    'maxhostingcapacity',
    'minhostingcapacity',
  ],
  comed: [
    'feeder_id',
    'feeder_name',
    'substation_name',
    'buffer_distance',
    'feeder_queue_capacity',
    'in_queue_data_refresh_date',
    'battery_energy_storage_system_hosting_capacity (kw)',
    'photovoltaic_hosting_capacity (kw)',
  ],
  conedison: [
    'feeder1',
    'feeder2',
    'feeder3',
    'network_name',
    'network_code',
    'geographic_division',
    'notes',
    'battery_energy_storage_hosting_capacity_(mw)',
    'feeders_in_plate',
    'm&s_plate',
  ],
  national_grid_charging_feeder_level: [
    'feeder_circuit_designation_file',
    'feeder_voltage_kv',
    'feeder_maximum_hosting_capacity_mw',
    'feeder_minimum_hosting_capacity_mw',
    'feeder_queued_dg_mw',
    'feeder_installed_dg_mw',
    'feeder_dg_connected_since_refresh',
    'feeder_dg_refresh_date',
    'hca_refresh_date',
    'nyiso_load_zone',
    'operating_company',
    'phases',
    'notes',
    'substation_bank_name',
    'substation_backfeed_protection',
  ],
  national_grid_charging_primary_level: [
    'feeder_circuit_designation_file',
    'primary_id',
    'primary_voltage_kv',
    'primary_hosting_capacity_mw',
    'primary_hosting_capacity_under_voltage_mw',
    'primary_hosting_capacity_voltage_deviation_mw',
    'primary_hc_regulator_deviation_mw',
    'primary_hc_thermal_from_load_mw',
    'feeder_rating',
    'substation_bank_rating',
    'distance_to_substation',
  ],
  national_grid_charging_substation_level: [
    'feeder_circuit_designation_file',
    'feeder_max_hc_mw',
    'hca_refresh_date',
    'nyiso_load_zone',
    'nyiso_transmission_subzone',
    'nyiso_transmission_node_ptid',
    'operating_company',
    'phases',
    'substation_bank_name',
    'substation_bank_peak_mw',
    'substation_bank_queued_dg_mw',
    'substation_bank_installed_dg_mw',
    'substation_bank_total_dg_mw',
    'substation_bank_thermal_capacity_mw',
    'substation_bank_3v0_threshold_mw',
    'substation_bank_charge_peak_delta_mw',
    'substation_bank_discharge_min_delta_mw',
    'substation_bank_dg_connected_since_refresh',
    'substation_dg_refresh_date',
    'substation_backfeed_protection',
    'transmission_node',
  ],
  national_grid_discharging_feeder_level: [
    'feeder_circuit_designation_file',
    'feeder_voltage_kv',
    'feeder_maximum_hosting_capacity_mw',
    'feeder_minimum_hosting_capacity_mw',
    'feeder_anti_islanding_hosting_capacity_mw',
    'feeder_queued_dg_mw',
    'feeder_installed_dg_mw',
    'feeder_dg_connected_since_refresh',
    'feeder_dg_refresh_date',
    'hca_refresh_date',
    'nyiso_load_zone',
    'operating_company',
    'phases',
    'notes',
    'substation_bank_name',
    'substation_backfeed_protection',
  ],
  national_grid_discharging_primary_level: [
    'feeder_circuit_designation_file',
    'primary_id',
    'primary_voltage_kv',
    'primary_hosting_capacity_mw',
    'primary_hosting_capacity_anti_islanding_mw',
    'primary_hosting_capacity_flicker',
    'primary_hosting_capacity_over_voltage_kv',
    'primary_hosting_capacity_under_voltage_mw',
    'primary_hosting_capacity_voltage_deviation_mw',
    'primary_hosting_capacity_regulator_deviation_mw',
    'primary_hosting_capacity_thermal_from_generation_mw',
    'primary_hosting_capacity_thermal_from_load_mw',
    'distance_to_substation',
  ],
  national_grid_discharging_substation_level: [
    'feeder_circuit_designation_file',
    'feeder_maximum_hosting_capacity_mw',
    'hca_refresh_date',
    'nyiso_load_zone',
    'nyiso_transmission_subzone',
    'nyiso_transmission_node_ptid',
    'operating_company',
    'phases',
    'substation_bank_name',
    'substation_bank_peak_mw',
    'substation_bank_queued_dg_mw',
    'substation_bank_installed_dg_mw',
    'substation_bank_total_dg_mw',
    'substation_bank_thermal_capacity_mw',
    'substation_bank_3v0_threshold_mw',
    'substation_bank_charge_peak_delta_mw',
    'substation_bank_discharge_min_delta_mw',
    'substation_bank_dg_connected_since_refresh',
    'substation_dg_refresh_date',
    'substation_backfeed_protection',
    'transmission_node',
  ],
  nyseg_charging: [
    'circuit_id',
    'feeder_level_feeder_id',
    'substation_name',
    'operating_company',
    'electrical_phase_configuration',
    'number_of_electrical_phases',
    'feeder_base_voltage_(kvll)',
    'feeder_maximum_hosting_capacity_(mw)',
    'feeder_minimum_hosting_capacity_(mw)',
    'feeder_limiting_hosting_capacity_(mw)',
    'feeder_phase_level_hosting_capacity_(mw)',
    'feeder_queued_distributed_generation_capacity_(mw)',
    'feeder_connected_distributed_generation_capacity_(mw)',
    'feeder_distributed_generation_capacity_added_since_last_hca_(mw)',
    'feeder_hca_refresh_date',
    'feeder_dg_connected_in_queue_refresh_date',
    'feeder_load_zone',
    'feeder_nyiso_transmission_node_ptid',
    'feeder_estimated_3v0_protection_threshold_(mva)',
    'feeder_technical_notes',
    'nodal_section_id',
    'nodal_section_hosting_capacity_(mw)',
    'nodal_feeder',
    'nodal_base_voltage_(kvll)',
    'nodal_bank_rating_(mw)',
    'nodal_feeder_rating_(mva)',
    'nodal_flicker_value_(mw)',
    'nodal_anti_islanding_(mw)',
    'nodal_primary_over_voltage_deviation_(mw)',
    'nodal_primary_under_voltage_deviation_(mw)',
    'nodal_primary_voltage_deviation_(mw)',
    'nodal_voltage_regulator_deviation_(mw)',
    'nodal_thermal_generation_(mw)',
    'nodal_thermal_load_(mw)',
    'line_type',
    'overhead_underground_classification',
  ],
  nyseg_discharging: [
    'circuit_id',
    'feeder_level_feeder_id',
    'substation_name',
    'operating_company',
    'electrical_phase_configuration',
    'number_of_electrical_phases',
    'feeder_base_voltage_(kvll)',
    'feeder_maximum_hosting_capacity_(mw)',
    'feeder_minimum_hosting_capacity_(mw)',
    'feeder_queued_distributed_generation_capacity_(mw)',
    'feeder_connected_distributed_generation_capacity_(mw)',
    'feeder_distributed_generation_capacity_added_since_last_hca_(mw)',
    'feeder_hca_refresh_date',
    'feeder_dg_connected_in_queue_refresh_date',
    'feeder_load_zone',
    'feeder_nyiso_transmission_node_ptid',
    'feeder_estimated_3v0_protection_threshold_(mva)',
    'feeder_technical_notes',
    'nodal_section_id',
    'nodal_section_hosting_capacity_(mw)',
    'nodal_feeder',
    'nodal_base_voltage_(kvll)',
    'nodal_bank_rating_(mw)',
    'nodal_feeder_rating_(mva)',
    'nodal_flicker_value_(mw)',
    'nodal_anti_islanding_(mw)',
    'nodal_primary_over_voltage_deviation_(mw)',
    'nodal_primary_voltage_deviation_(mw)',
    'nodal_voltage_regulator_deviation_(mw)',
    'nodal_thermal_generation_(mw)',
    'line_type',
    'overhead_underground_classification',
  ],
  nyseg_feeder_level: [
    'circuit_id',
    'circuit_name',
    'substation_name',
    'voltage_kv',
    'number_of_phases',
    'phase',
    'line_type',
    'over_underground',
  ],
  nyseg_substation_level: [
    'substation_name',
    'substation_bank_id',
    'operating_company',
    'substation_backfeed_protection_status',
    'substation_bank_peak_load_(mw)',
    'substation_bank_installed_distributed_generation_(mw)',
    'substation_bank_queued_distributed_generation_(mw)',
    'substation_bank_thermal_capacity_(mw)',
    'substation_bank_dg_connected_since_last_refresh_(mw)',
    'substation_dg_data_refresh_date',
  ],
  orange_rockland_charging: [
    'circuit_id',
    'substation_name',
    'voltage_kv',
    'over_voltage_kv',
    'flicker',
    'construction_type',
    'charged_anti_islanding',
    'charged_voltage_deviation',
    'charged_regulator_deviation',
    'maximum_energy_storage_charging_capacity_(mw)',
    'minimum_energy_storage_charging_capacity_(mw)',
    'thermal_capacity_(mw)',
    'distribution_feeder_rating_(mw)',
    'substation_bank_rating_(mva)',
    'substation_peak_load_(mw)',
    'total_firm_capacity_mw',
    'energy_storage_data_last_updated_date',
    'notes',
    'systemdata',
  ],
  orange_rockland_discharging: [
    'circuit_id',
    'substation_name',
    'voltage_kv',
    'over_voltage_kv',
    'flicker',
    'construction_type',
    'discharged_anti_islanding',
    'discharged_voltage_deviation',
    'discharged_regulator_deviation',
    'maximum_energy_storage_discharging_capacity_(mw)',
    'minimum_energy_storage_discharging_capacity_(mw)',
    'discharged_thermal_capacity_(mw)',
    'distribution_feeder_rating_(mw)',
    'substation_bank_rating_(mva)',
    'substation_peak_load_(mw)',
    'total_firm_capacity_mw',
    'energy_storage_data_last_updated_date',
    'notes',
    'systemdata',
  ],
  unknown: [
    'feeder_id',
    'feeder_name',
    'feeder_circuit_designation_file',
    'circuit_id',
    'section_id',
    'substation',
    'substation_name',
    'voltage_kv',
    'feeder_voltage_kv',
    'primary_voltage_kv',
    'operating_voltage_kv',
    'hosting_capacity_kw',
    'hosting_capacity_mw',
    'feeder_maximum_hosting_capacity_mw',
    'primary_hosting_capacity_mw',
  ],
};

export function canonicalizeBessFieldKey(key: string): string {
  return String(key || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
}

function normalizeOwner(owner: unknown): string {
  return String(owner ?? '')
    .trim()
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function categoryBucket(category: unknown, subCategory: unknown): 'charging' | 'discharging' | 'other' {
  const cat = String(category ?? '').toLowerCase();
  if (cat.includes('discharg')) return 'discharging';
  if (cat.includes('charg')) return 'charging';
  const sub = String(subCategory ?? '').toLowerCase();
  if (sub.includes('discharg')) return 'discharging';
  if (sub.includes('charg')) return 'charging';
  return 'other';
}

function subCategoryKey(subCategory: unknown): string {
  return String(subCategory ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_');
}

export function resolveBessMandatorySchemaId(
  props: Record<string, unknown> | null | undefined,
): BessMandatorySchemaId {
  if (!props) return 'unknown';
  const owner = normalizeOwner(props.owner_name);
  const bucket = categoryBucket(props.category, props.sub_category);
  const sub = subCategoryKey(props.sub_category);

  if (owner.includes('avangrid')) {
    const phase = sub.includes('non') ? 'non_3phase' : '3phase';
    if (bucket === 'discharging') {
      return phase === 'non_3phase'
        ? 'avangrid_discharging_non_3phase'
        : 'avangrid_discharging_3phase';
    }
    return phase === 'non_3phase' ? 'avangrid_charging_non_3phase' : 'avangrid_charging_3phase';
  }
  if (owner.includes('central hudson')) {
    return bucket === 'discharging' ? 'central_hudson_discharging' : 'central_hudson_charging';
  }
  if (owner.includes('comed') || owner === 'comed') return 'comed';
  if (owner.includes('conedison') || owner.includes('con edison') || owner.includes('coned')) {
    return 'conedison';
  }
  if (owner.includes('national grid') || owner.includes('national_grid')) {
    const level = sub.includes('substation')
      ? 'substation_level'
      : sub.includes('primary')
        ? 'primary_level'
        : 'feeder_level';
    if (bucket === 'discharging') {
      return `national_grid_discharging_${level}` as BessMandatorySchemaId;
    }
    return `national_grid_charging_${level}` as BessMandatorySchemaId;
  }
  if (owner.includes('nyseg') || owner.includes('rg e') || owner.includes('rge')) {
    if (sub.includes('substation')) return 'nyseg_substation_level';
    if (sub.includes('feeder') && bucket === 'other') return 'nyseg_feeder_level';
    if (bucket === 'discharging') return 'nyseg_discharging';
    if (bucket === 'charging') return 'nyseg_charging';
    return sub.includes('feeder') ? 'nyseg_feeder_level' : 'nyseg_charging';
  }
  if (owner.includes('orange') && owner.includes('rockland')) {
    return bucket === 'discharging' ? 'orange_rockland_discharging' : 'orange_rockland_charging';
  }
  return 'unknown';
}

export function isBessHiddenDisplayField(key: string): boolean {
  const canon = canonicalizeBessFieldKey(key);
  if (BESS_HIDDEN_DISPLAY_FIELDS.has(key) || BESS_HIDDEN_DISPLAY_FIELDS.has(canon)) return true;
  return canon === 'distance_from_edge';
}

function availableKeyIndex(availableKeys: Iterable<string>): Map<string, string> {
  const index = new Map<string, string>();
  for (const key of availableKeys) {
    if (!key || isBessHiddenDisplayField(key)) continue;
    if (!index.has(key)) index.set(key, key);
    const lower = key.toLowerCase();
    if (!index.has(lower)) index.set(lower, key);
    const canon = canonicalizeBessFieldKey(key);
    if (canon && !index.has(canon)) index.set(canon, key);
  }
  return index;
}

export function resolveBessAvailableKey(
  wanted: string,
  availableKeys: Iterable<string>,
): string | null {
  const index = availableKeyIndex(availableKeys);
  return (
    index.get(wanted) ||
    index.get(wanted.toLowerCase()) ||
    index.get(canonicalizeBessFieldKey(wanted)) ||
    null
  );
}

const ALL_MANDATORY_CANONICAL = new Set(
  Object.values(BESS_MANDATORY_FIELDS_BY_SCHEMA)
    .flat()
    .map((key) => canonicalizeBessFieldKey(key)),
);

export function mandatoryFieldsForRows(
  rows: Array<Record<string, unknown>>,
): string[] {
  const schemas = new Set<BessMandatorySchemaId>();
  rows.forEach((row) => schemas.add(resolveBessMandatorySchemaId(row)));
  if (!schemas.size) schemas.add('unknown');

  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (key: string) => {
    const canon = canonicalizeBessFieldKey(key);
    if (!canon || seen.has(canon) || isBessHiddenDisplayField(key)) return;
    seen.add(canon);
    ordered.push(key);
  };

  BESS_DISPLAY_IDENTITY_FIELDS.forEach(push);
  schemas.forEach((schema) => {
    BESS_MANDATORY_FIELDS_BY_SCHEMA[schema].forEach(push);
  });
  return ordered;
}

export function isCanonicalMandatoryBessField(key: string): boolean {
  const canon = canonicalizeBessFieldKey(key);
  if (BESS_DISPLAY_IDENTITY_FIELDS.some((field) => canonicalizeBessFieldKey(field) === canon)) {
    return true;
  }
  return ALL_MANDATORY_CANONICAL.has(canon);
}
