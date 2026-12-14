import { describe, expect, it } from 'vitest';
import { buildBessReportMapPopupSections } from '@/components/report/utils/bessDistributionReportPopup';

describe('buildBessReportMapPopupSections', () => {
  it('shows only report whitelist fields with report labels', () => {
    const sections = buildBessReportMapPopupSections([
      {
        properties: {
          category: 'discharging',
          owner_name: 'Orange and Rockland',
          flicker: 4.55,
          voltage_kv: 13.2,
          circuit_id: '24-4-13',
          systemdata: 'https://example.com/hc.pdf',
          // Not in report whitelist — must be omitted
          objectid: 99,
          shape_length: 123.4,
          distance_from_edge: 0.12,
        },
      },
    ]);

    expect(sections).toHaveLength(1);
    expect(sections[0].categoryTitle).toBe('Discharging');
    const labels = sections[0].blocks[0].fields.map((f) => f.label);
    expect(labels).toContain('Owner Name');
    expect(labels).toContain('Category');
    expect(labels).toContain('Flicker (MW)');
    expect(labels).toContain('Circuit Voltage (kV)');
    expect(labels).toContain('Circuit Id');
    expect(labels).not.toContain('Objectid');
    expect(labels).not.toContain('Shape Length');
    expect(labels).not.toContain('Distance From Edge');
  });

  it('groups overlapping charging and discharging features', () => {
    const sections = buildBessReportMapPopupSections([
      {
        properties: {
          category: 'charging',
          owner_name: 'Orange and Rockland',
          flicker: 8.04,
          circuit_id: '21-12-13',
        },
      },
      {
        properties: {
          category: 'discharging',
          owner_name: 'Orange and Rockland',
          flicker: 4.55,
          circuit_id: '24-4-13',
        },
      },
    ]);

    expect(sections.map((s) => s.categoryTitle)).toEqual(['Charging', 'Discharging']);
  });
});
