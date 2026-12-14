/**
 * PDF export only — Excel blue-highlighted BESS columns per operator schema.
 * Web report tables use the wider list in bessDistributionMandatoryFields.ts.
 */

import {
  canonicalizeBessFieldKey,
  isBessHiddenDisplayField,
  resolveBessAvailableKey,
  resolveBessMandatorySchemaId,
  type BessMandatorySchemaId,
} from './bessDistributionMandatoryFields';

export const BESS_PDF_BLUE_IDENTITY_FIELDS = ['category'] as const;

const AVANGRID_PDF_BLUE_CHARGING = [
  'circuit_id',
  'name',
  'operating_voltage_kv',
  'phase',
  'available_hosting_capacity_mw',
  'available_capacity_mw',
  'queued_capacity_mw',
  'rating_mw',
  'substation',
] as const;

const AVANGRID_PDF_BLUE_DISCHARGING = [
  'circuit_id',
  'name',
  'operating_voltage_kv',
  'phase',
  'available_generation_capacity_mw',
  'existing_generation_mw',
  'der_in_queue_mw',
  'rating_mw',
  'substation',
] as const;

export const BESS_PDF_BLUE_FIELDS_BY_SCHEMA: Record<BessMandatorySchemaId, readonly string[]> = {
  avangrid_charging_3phase: AVANGRID_PDF_BLUE_CHARGING,
  avangrid_charging_non_3phase: AVANGRID_PDF_BLUE_CHARGING,
  avangrid_discharging_3phase: AVANGRID_PDF_BLUE_DISCHARGING,
  avangrid_discharging_non_3phase: AVANGRID_PDF_BLUE_DISCHARGING,
  central_hudson_charging: [
    'base_voltage_(kvll)',
    'base_voltage_kvll',
    'feeder_id',
    'maximum_charging_hosting_capacity_(mw)',
    'maximum_charging_hosting_capacity_mw',
    'minimum_charging_hosting_capacity_(mw)',
    'minimum_charging_hosting_capacity_mw',
    'phases',
    'primary_over_voltage_(mw)',
    'primary_over_voltage_mw',
    'substation_bank_installed_dg_(mw)',
    'substation_bank_installed_dg_mw',
    'substation_bank_queued_dg_(mw)',
    'substation_bank_queued_dg_mw',
    'substation_name',
  ],
  central_hudson_discharging: [
    'base_voltage_(kvll)',
    'base_voltage_kvll',
    'discharge_maximum_hosting_capacity_(mw)',
    'discharge_maximum_hosting_capacity_mw',
    'discharge_minimum_hosting_capacity_(mw)',
    'discharge_minimum_hosting_capacity_mw',
    'feeder_id',
    'phases',
    'subnameid',
    'substation_bank_peak_demand_(mw)',
    'substation_bank_peak_demand_mw',
    'substation_bank_queued_distributed_generation_capacity_(mw)',
    'substation_bank_queued_distributed_generation_capacity_mw',
  ],
  comed: [
    'feeder_id',
    'feeder_name',
    'substation_name',
    'feeder_queue_capacity',
    'battery_energy_storage_system_hosting_capacity (kw)',
  ],
  conedison: [
    'feeder1',
    'feeder2',
    'feeder3',
    'network_name',
    'network_code',
    'battery_energy_storage_hosting_capacity_(mw)',
  ],
  national_grid_charging_feeder_level: [
    'feeder_circuit_designation_file',
    'feeder_voltage_kv',
    'feeder_maximum_hosting_capacity_mw',
    'feeder_minimum_hosting_capacity_mw',
    'feeder_queued_dg_mw',
    'nyiso_load_zone',
    'operating_company',
    'phases',
    'substation_bank_name',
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
  ],
  national_grid_charging_substation_level: [
    'feeder_circuit_designation_file',
    'feeder_max_hc_mw',
    'nyiso_load_zone',
    'operating_company',
    'phases',
    'substation_bank_name',
    'substation_bank_peak_mw',
    'substation_bank_queued_dg_mw',
    'substation_bank_installed_dg_mw',
    'substation_bank_thermal_capacity_mw',
    'transmission_node',
  ],
  national_grid_discharging_feeder_level: [
    'feeder_circuit_designation_file',
    'feeder_voltage_kv',
    'feeder_maximum_hosting_capacity_mw',
    'feeder_minimum_hosting_capacity_mw',
    'feeder_anti_islanding_hosting_capacity_mw',
    'feeder_queued_dg_mw',
    'nyiso_load_zone',
    'operating_company',
    'phases',
    'substation_bank_name',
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
  ],
  national_grid_discharging_substation_level: [
    'feeder_circuit_designation_file',
    'feeder_maximum_hosting_capacity_mw',
    'nyiso_load_zone',
    'operating_company',
    'phases',
    'substation_bank_name',
    'substation_bank_peak_mw',
    'substation_bank_queued_dg_mw',
    'substation_bank_installed_dg_mw',
    'substation_bank_thermal_capacity_mw',
    'transmission_node',
  ],
  nyseg_charging: [
    'circuit_id',
    'feeder_level_feeder_id',
    'substation_name',
    'number_of_electrical_phases',
    'feeder_base_voltage_(kvll)',
    'feeder_maximum_hosting_capacity_(mw)',
    'feeder_minimum_hosting_capacity_(mw)',
    'feeder_limiting_hosting_capacity_(mw)',
    'feeder_queued_distributed_generation_capacity_(mw)',
    'feeder_load_zone',
  ],
  nyseg_discharging: [
    'circuit_id',
    'feeder_level_feeder_id',
    'substation_name',
    'number_of_electrical_phases',
    'feeder_base_voltage_(kvll)',
    'feeder_maximum_hosting_capacity_(mw)',
    'feeder_minimum_hosting_capacity_(mw)',
    'feeder_queued_distributed_generation_capacity_(mw)',
    'feeder_load_zone',
  ],
  nyseg_feeder_level: [
    'circuit_id',
    'circuit_name',
    'substation_name',
    'voltage_kv',
    'number_of_phases',
    'phase',
  ],
  nyseg_substation_level: [
    'substation_name',
    'substation_bank_id',
    'substation_bank_peak_load_(mw)',
    'substation_bank_installed_distributed_generation_(mw)',
    'substation_bank_queued_distributed_generation_(mw)',
    'substation_bank_thermal_capacity_(mw)',
  ],
  orange_rockland_charging: [
    'circuit_id',
    'substation_name',
    'voltage_kv',
    'maximum_energy_storage_charging_capacity_(mw)',
    'maximum_energy_storage_charging_capacity_mw',
    'minimum_energy_storage_charging_capacity_(mw)',
    'minimum_energy_storage_charging_capacity_mw',
  ],
  orange_rockland_discharging: [
    'circuit_id',
    'substation_name',
    'voltage_kv',
    'maximum_energy_storage_discharging_capacity_(mw)',
    'maximum_energy_storage_discharging_capacity_mw',
    'minimum_energy_storage_discharging_capacity_(mw)',
    'minimum_energy_storage_discharging_capacity_mw',
  ],
  unknown: [
    'feeder_id',
    'feeder_circuit_designation_file',
    'circuit_id',
    'substation_name',
    'voltage_kv',
    'feeder_voltage_kv',
    'hosting_capacity_mw',
    'feeder_maximum_hosting_capacity_mw',
    'primary_hosting_capacity_mw',
  ],
};

export function pdfBlueFieldsForRows(rows: Array<Record<string, unknown>>): string[] {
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

  BESS_PDF_BLUE_IDENTITY_FIELDS.forEach(push);
  schemas.forEach((schema) => {
    BESS_PDF_BLUE_FIELDS_BY_SCHEMA[schema].forEach(push);
  });
  return ordered;
}

export function resolveBessPdfReportColumns(
  availableKeys: Iterable<string>,
  rows: Array<Record<string, unknown>> = [],
): string[] {
  const keys = [...availableKeys];
  const wanted = pdfBlueFieldsForRows(rows);
  const columns: string[] = [];
  const seen = new Set<string>();
  for (const key of wanted) {
    const actual = resolveBessAvailableKey(key, keys);
    if (!actual || seen.has(actual)) continue;
    columns.push(actual);
    seen.add(actual);
  }
  return columns;
}

/** Shrink one BESS row for browser-initiated PDF API payloads (export worker uses Python). */
export function filterBessPropertiesForPdfExport(
  props: Record<string, unknown>,
): Record<string, unknown> {
  const availableKeys = new Set<string>();
  Object.entries(props).forEach(([key, value]) => {
    if (key === 'raw') return;
    if (value !== null && value !== undefined && value !== '' && value !== -999999) {
      availableKeys.add(key);
    }
  });
  const columns = resolveBessPdfReportColumns(availableKeys, [props]);
  const out: Record<string, unknown> = {};
  columns.forEach((key) => {
    if (key in props) out[key] = props[key];
  });
  if ('distance_from_edge' in props) {
    out.distance_from_edge = props.distance_from_edge;
  }
  return out;
}