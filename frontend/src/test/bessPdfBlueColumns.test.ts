import { describe, expect, it } from 'vitest';
import {
  filterBessPropertiesForPdfExport,
  resolveBessPdfReportColumns,
} from '../components/report/utils/bessPdfBlueColumns';

describe('bessPdfBlueColumns', () => {
  it('central hudson discharging uses Excel-blue fields only', () => {
    const row = {
      owner_name: 'Central Hudson',
      category: 'discharging',
      feeder_id: '7053',
      section_id: 'PR10H_5 2907',
      substation_name: 'RHINEBECK',
      nyiso_load_zone: 'G',
      'base_voltage_(kvll)': 13.2,
      phases: 'ABC',
      'discharge_maximum_hosting_capacity_(mw)': 6,
      hca_refresh_date: '2026-04-01',
      'thermal_discharging_from_load_(mw)': 4.1,
      distance_from_edge: 0.12,
    };
    const cols = resolveBessPdfReportColumns(new Set(Object.keys(row)), [row]);
    expect(cols).toContain('feeder_id');
    expect(cols).toContain('base_voltage_(kvll)');
    expect(cols).not.toContain('section_id');
    expect(cols).not.toContain('hca_refresh_date');
    expect(cols).not.toContain('thermal_discharging_from_load_(mw)');
    expect(cols).not.toContain('distance_from_edge');

    const filtered = filterBessPropertiesForPdfExport(row);
    expect(filtered.section_id).toBeUndefined();
    expect(filtered.distance_from_edge).toBe(0.12);
  });
});