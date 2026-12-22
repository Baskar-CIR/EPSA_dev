/**
 * BESS distribution report table columns.
 * Identity cols first; then operator-wise mandatory hosting attributes.
 * Distance From Edge stays internal for ranking and is never displayed.
 */

import {
  BESS_DISPLAY_IDENTITY_FIELDS,
  isBessHiddenDisplayField,
  isCanonicalMandatoryBessField,
  mandatoryFieldsForRows,
  resolveBessAvailableKey,
} from './bessDistributionMandatoryFields';

/** Always shown first on the unified BESS distribution report table. */
export const BESS_DISTRIBUTION_STICKY_FIELDS = BESS_DISPLAY_IDENTITY_FIELDS;

/**
 * Preferred body attribute order when present.
 * Used as a fallback order when row context is unavailable.
 */
export const BESS_DISTRIBUTION_REPORT_FIELDS = [
  'sub_category',
  'distance_to_substation',
  'feeder_circuit_designation_file',
  'feeder_id',
  'feeder_maximum_hosting_capacity_mw',
  'feeder_minimum_hosting_capacity_mw',
  'feeder_queued_dg_mw',
  'feeder_voltage_kv',
  'gridforce_feeder_url',
  'nyiso_load_zone',
  'nyiso_transmission_subzone',
  'operating_company',
  'phases',
  'primary_hosting_capacity_mw',
  'primary_voltage_kv',
  'substation_bank_name',
  'substation_bank_peak_mw',
  'substation_bank_queued_dg_mw',
  'substation_bank_total_dg_mw',
  'transmission_node',
  'notes',
  'feeder1',
  // Orange & Rockland / generic voltage & capacity-style fields
  'voltage_kv',
  'circuit_voltage_kv',
  'local_voltage_kv',
  'hosting_capacity_kw',
  'hosting_capacity_mw',
  'flicker',
  'over_voltage_kv',
  'charged_anti_islanding',
  'discharged_anti_islanding',
  'charged_voltage_deviation',
  'discharged_voltage_deviation',
  'charged_regulator_deviation',
  'discharged_regulator_deviation',
  'maximum_energy_storage_charging_capacity_mw',
  'minimum_energy_storage_charging_capacity_mw',
  'maximum_energy_storage_discharging_capacity_mw',
  'minimum_energy_storage_discharging_capacity_mw',
  'maximum_energy_storage_charging_capacity_(mw)',
  'minimum_energy_storage_charging_capacity_(mw)',
  'maximum_energy_storage_discharging_capacity_(mw)',
  'minimum_energy_storage_discharging_capacity_(mw)',
  'thermal_capacity_mw',
  'thermal_capacity_(mw)',
  'discharged_thermal_capacity_mw',
  'discharged_thermal_capacity_(mw)',
  'distribution_feeder_rating_mw',
  'distribution_feeder_rating_(mw)',
  'substation_bank_rating_mva',
  'substation_bank_rating_(mva)',
  'substation_peak_load_mw',
  'substation_peak_load_(mw)',
  'total_firm_capacity_mw',
  'construction_type',
  'energy_storage_data_last_updated_date',
  'systemdata',
  'circuit_id',
  'system_link',
  'substation_name',
  // ComEd
  'feeder_queue_capacity',
  'buffer_distance',
  // Central Hudson / shared
  'section_id',
  'feeder_rating',
  'base_voltage_kvll',
  'hca_refresh_date',
  'dg_conque_refresh_date',
  'transmission_node_ptid',
  'regulator_deviation_mw',
  'primary_over_voltage_mw',
  'primary_under_voltage_mw',
  'primary_over_deviation_mw',
  'minimum_hosting_capacity_mw',
  'maximum_charging_hosting_capacity_mw',
  'minimum_charging_hosting_capacity_mw',
  'substation_3v0_upgrade_status',
  'substation_bank_peak_2022_mw',
  'substation_bank_installed_dg_mw',
  'substation_bank_thermal_capacity_mva',
  'thermal_charging_from_load_mw',
  'thermal_discharging_from_load_mw',
  'unintentional_islanding_constraint_mw',
  'dg_installed_since_last_hca_refresh_mw',
  'queued_distributed_energy_resources_capacity_mw',
  'installed_distributed_energy_resources_capacity_mw',
  'mw_change_unrestricted_peak_vs_scheduled_charging_peak',
] as const;

/** Geometry / style / internal keys never shown as report columns. */
export const BESS_REPORT_COLUMN_SKIP_KEYS = new Set([
  'raw',
  'geom',
  'geometry',
  'the_geom',
  'bbox',
  'id',
  'objectid',
  'object_id',
  'shape_length',
  'shape_leng',
  'selected',
  'visible',
  'fillcolor',
  'fillopacity',
  'strokecolor',
  'strokewidth',
  'strokeopacity',
  'color',
  'isbuffer',
  'bounds',
  'geom_type',
  'has_geojson',
]);

const STICKY_SET = new Set<string>(BESS_DISTRIBUTION_STICKY_FIELDS);
const REPORT_FIELD_SET = new Set<string>(BESS_DISTRIBUTION_REPORT_FIELDS);

export function isBessReportColumnKey(key: string): boolean {
  if (!key || typeof key !== 'string') return false;
  return !BESS_REPORT_COLUMN_SKIP_KEYS.has(key.toLowerCase());
}

/**
 * Identity → operator-wise mandatory fields that exist on the displayed rows.
 * Extra utility attributes are omitted. Distance From Edge is never a column.
 */
export function buildBessDistributionTableColumns(
  availableKeys: Set<string>,
  rows: Array<Record<string, unknown>> = [],
): string[] {
  const columns: string[] = [];
  const seen = new Set<string>();
  const wanted = rows.length
    ? mandatoryFieldsForRows(rows)
    : [...BESS_DISTRIBUTION_STICKY_FIELDS, ...BESS_DISTRIBUTION_REPORT_FIELDS];

  for (const key of wanted) {
    if (isBessHiddenDisplayField(key)) continue;
    const actual = resolveBessAvailableKey(key, availableKeys);
    if (!actual || seen.has(actual) || !isBessReportColumnKey(actual)) continue;
    columns.push(actual);
    seen.add(actual);
  }

  if (availableKeys.has('segment_count') && !seen.has('segment_count')) {
    columns.push('segment_count');
  }

  return columns;
}

export function isBessDistributionReportField(key: string): boolean {
  if (!isBessReportColumnKey(key) || isBessHiddenDisplayField(key)) return false;
  return (
    STICKY_SET.has(key) ||
    REPORT_FIELD_SET.has(key) ||
    isCanonicalMandatoryBessField(key)
  );
}

const BESS_ATTRIBUTE_UNIT_SUFFIXES: Array<{ re: RegExp; unit: string }> = [
  { re: /_kvll$/i, unit: '(KVLL)' },
  { re: /_mva$/i, unit: '(MVA)' },
  { re: /_mw$/i, unit: '(MW)' },
  { re: /_kw$/i, unit: '(KW)' },
  { re: /_kv$/i, unit: '(KV)' },
];

/**
 * Display-only label overrides.
 * Charged vs discharged keys MUST stay distinct so Properties / segment tables
 * do not collapse two different fields into one duplicated header.
 */
const BESS_ATTRIBUTE_LABEL_OVERRIDES: Record<string, string> = {
  segment_count: 'Segments joined',
  voltage_kv: 'Circuit Voltage (kV)',
  over_voltage_kv: 'Over Voltage (kV)',
  flicker: 'Flicker (MW)',
  charged_voltage_deviation: 'Charged Voltage Deviation (MW)',
  discharged_voltage_deviation: 'Discharged Voltage Deviation (MW)',
  charged_regulator_deviation: 'Charged Regulator Deviation (MW)',
  discharged_regulator_deviation: 'Discharged Regulator Deviation (MW)',
  charged_anti_islanding: 'Charged Anti Islanding',
  discharged_anti_islanding: 'Discharged Anti Islanding',
  maximum_energy_storage_charging_capacity_mw: 'Maximum Energy Storage Charging Capacity (MW)',
  minimum_energy_storage_charging_capacity_mw: 'Minimum Energy Storage Charging Capacity (MW)',
  maximum_energy_storage_discharging_capacity_mw:
    'Maximum Energy Storage Discharging Capacity (MW)',
  minimum_energy_storage_discharging_capacity_mw:
    'Minimum Energy Storage Discharging Capacity (MW)',
  'maximum_energy_storage_charging_capacity_(mw)':
    'Maximum Energy Storage Charging Capacity (MW)',
  'minimum_energy_storage_charging_capacity_(mw)':
    'Minimum Energy Storage Charging Capacity (MW)',
  'maximum_energy_storage_discharging_capacity_(mw)':
    'Maximum Energy Storage Discharging Capacity (MW)',
  'minimum_energy_storage_discharging_capacity_(mw)':
    'Minimum Energy Storage Discharging Capacity (MW)',
  thermal_capacity_mw: 'Thermal Capacity (MW)',
  'thermal_capacity_(mw)': 'Thermal Capacity (MW)',
  discharged_thermal_capacity_mw: 'Discharged Thermal Capacity (MW)',
  'discharged_thermal_capacity_(mw)': 'Discharged Thermal Capacity (MW)',
  feeder_queue_capacity: 'Feeder Queue Capacity (kW)',
  buffer_distance: 'Buffer Distance (f)',
  section_id: 'Section ID',
  feeder_rating: 'Feeder Rating (MW)',
  feeder_id: 'Feeder ID',
  feeder_circuit_designation_file: 'Feeder ID',
  base_voltage_kvll: 'Base Voltage (KVLL)',
  hca_refresh_date: 'HCA Refresh Date',
  dg_conque_refresh_date: 'Dg Conque Refresh Date',
  transmission_node_ptid: 'Transmission Node Ptid',
  regulator_deviation_mw: 'Regulator Deviation (MW)',
  primary_over_voltage_mw: 'Primary Over Voltage (MW)',
  primary_under_voltage_mw: 'Primary Under Voltage (MW)',
  primary_over_deviation_mw: 'Primary Over Deviation (MW)',
  minimum_hosting_capacity_mw: 'Minimum Hosting Capacity (MW)',
  maximum_charging_hosting_capacity_mw: 'Maximum Charging Hosting Capacity (MW)',
  minimum_charging_hosting_capacity_mw: 'Minimum Charging Hosting Capacity (MW)',
  substation_3v0_upgrade_status: 'Substation 3v0 Upgrade Status',
  substation_bank_peak_2022_mw: 'Substation Bank Peak 2022 (MW)',
  substation_bank_installed_dg_mw: 'Substation Bank Installed Dg (MW)',
  substation_bank_thermal_capacity_mva: 'Substation Bank Thermal Capacity (MVA)',
  thermal_charging_from_load_mw: 'Thermal Charging From Load (MW)',
  thermal_discharging_from_load_mw: 'Thermal Discharging From Load (MW)',
  unintentional_islanding_constraint_mw: 'Unintentional Islanding Constraint (MW)',
  dg_installed_since_last_hca_refresh_mw: 'Dg Installed Since Last Hca Refresh (MW)',
  queued_distributed_energy_resources_capacity_mw:
    'Queued Distributed Energy Resources Capacity (MW)',
  installed_distributed_energy_resources_capacity_mw:
    'Installed Distributed Energy Resources Capacity (MW)',
  mw_change_unrestricted_peak_vs_scheduled_charging_peak:
    'Mw Change Unrestricted Peak Vs Scheduled Charging Peak',
};

/** Display-only: `feeder_voltage_kv` → `Feeder Voltage (KV)`. Does not change data keys. */
export function formatBessAttributeLabel(key: string): string {
  const override = BESS_ATTRIBUTE_LABEL_OVERRIDES[key];
  if (override) return override;

  let base = key.replace(/\s+/g, '_');
  let unitSuffix = '';
  const parenUnit = base.match(/_?\((kvll|mva|mw|kw|kv)\)$/i);
  if (parenUnit) {
    base = base.slice(0, parenUnit.index).replace(/_+$/, '');
    unitSuffix = ` (${parenUnit[1].toUpperCase()})`;
  } else {
    for (const { re, unit } of BESS_ATTRIBUTE_UNIT_SUFFIXES) {
      if (re.test(base)) {
        base = base.replace(re, '');
        unitSuffix = ` ${unit}`;
        break;
      }
    }
  }
  const title = base
    .split('_')
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
  return `${title}${unitSuffix}`;
}
