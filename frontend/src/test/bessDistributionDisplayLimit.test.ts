import { describe, expect, it } from 'vitest';
import type { Feature } from 'geojson';

import {
  bessTableTruncationNote,
  countBessMeaningfulAttributes,
  hasBessMandatoryHostingAndVoltage,
  limitBessFeaturesByCategoryForDisplay,
  limitBessFeaturesForDisplay,
} from '@/components/report/utils/bessDistributionDisplayLimit';
import {
  buildBessDistributionTableColumns,
  formatBessAttributeLabel,
} from '@/components/report/utils/bessDistributionReportFields';

function feat(
  props: Record<string, unknown>,
  id = '1',
): Feature {
  return {
    type: 'Feature',
    id,
    geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
    properties: props,
  };
}

describe('bessDistributionDisplayLimit', () => {
  it('detects classic hosting + voltage pairs when present', () => {
    expect(
      hasBessMandatoryHostingAndVoltage({
        feeder_maximum_hosting_capacity_mw: 12,
        feeder_voltage_kv: 13.2,
      }),
    ).toBe(true);

    expect(
      hasBessMandatoryHostingAndVoltage({
        feeder_maximum_hosting_capacity_mw: 0,
        feeder_voltage_kv: 13.2,
      }),
    ).toBe(false);
  });

  it('accepts Orange & Rockland voltage_kv + flicker as hosting/voltage pair', () => {
    expect(
      hasBessMandatoryHostingAndVoltage({
        owner_name: 'orange_and_rockland',
        voltage_kv: 13.2,
        flicker: 5.32,
        over_voltage_kv: 6.5,
      }),
    ).toBe(true);
  });

  it('keeps only operator-wise mandatory attributes in report columns', () => {
    const rows = [
      {
        owner_name: 'Central Hudson',
        category: 'charging',
        section_id: 'SEC-100',
        base_voltage_kvll: 13.2,
        thermal_charging_from_load_mw: 4.2,
        custom_utility_metric: 99,
        distance_from_edge: 0.2,
      },
    ];
    const cols = buildBessDistributionTableColumns(
      new Set([
        'owner_name',
        'category',
        'section_id',
        'base_voltage_kvll',
        'thermal_charging_from_load_mw',
        'custom_utility_metric',
        'distance_from_edge',
        'raw',
        'geometry',
      ]),
      rows,
    );
    expect(cols).toContain('owner_name');
    expect(cols).toContain('section_id');
    expect(cols).toContain('base_voltage_kvll');
    expect(cols).toContain('thermal_charging_from_load_mw');
    expect(cols).not.toContain('custom_utility_metric');
    expect(cols).not.toContain('distance_from_edge');
    expect(cols).not.toContain('raw');
    expect(cols).not.toContain('geometry');
  });

  it('matches Central Hudson parenthetical DB keys to mandatory columns', () => {
    const cols = buildBessDistributionTableColumns(
      new Set([
        'owner_name',
        'category',
        'feeder_id',
        'base_voltage_(kvll)',
        'discharge_maximum_hosting_capacity_(mw)',
        'distance_from_edge',
        'object_id',
      ]),
      [
        {
          owner_name: 'Central Hudson',
          category: 'discharging',
          feeder_id: 'F1',
          'base_voltage_(kvll)': 13.2,
          'discharge_maximum_hosting_capacity_(mw)': 6,
          distance_from_edge: 0.1,
          object_id: 12,
        },
      ],
    );
    expect(cols).toContain('base_voltage_(kvll)');
    expect(cols).toContain('discharge_maximum_hosting_capacity_(mw)');
    expect(cols).not.toContain('distance_from_edge');
    expect(cols).not.toContain('object_id');
  });

  it('uses different mandatory columns for National Grid feeder vs primary', () => {
    const feederCols = buildBessDistributionTableColumns(
      new Set([
        'owner_name',
        'category',
        'sub_category',
        'feeder_voltage_kv',
        'feeder_maximum_hosting_capacity_mw',
        'primary_hosting_capacity_mw',
        'distance_from_edge',
      ]),
      [
        {
          owner_name: 'national_grid',
          category: 'charging',
          sub_category: 'feeder_level',
        },
      ],
    );
    const primaryCols = buildBessDistributionTableColumns(
      new Set([
        'owner_name',
        'category',
        'sub_category',
        'feeder_voltage_kv',
        'feeder_maximum_hosting_capacity_mw',
        'primary_hosting_capacity_mw',
        'primary_voltage_kv',
        'distance_from_edge',
      ]),
      [
        {
          owner_name: 'national_grid',
          category: 'charging',
          sub_category: 'primary_level',
        },
      ],
    );
    expect(feederCols).toContain('feeder_maximum_hosting_capacity_mw');
    expect(feederCols).not.toContain('primary_hosting_capacity_mw');
    expect(primaryCols).toContain('primary_hosting_capacity_mw');
    expect(primaryCols).not.toContain('feeder_maximum_hosting_capacity_mw');
    expect(feederCols).not.toContain('distance_from_edge');
    expect(primaryCols).not.toContain('distance_from_edge');
  });

  it('includes Central Hudson segments without NG/O&R hosting+voltage keys', () => {
    const limited = limitBessFeaturesByCategoryForDisplay(
      [
        feat(
          {
            owner_name: 'Central Hudson',
            category: 'charging',
            section_id: 'SEC-100',
            distance_to_substation: 0.4,
            distance_from_edge: 0.2,
          },
          'ch1',
        ),
        feat(
          {
            owner_name: 'Central Hudson',
            category: 'discharging',
            section_id: 'SEC-200',
            feeder_rating: 5.5,
            distance_from_edge: 0.3,
          },
          'ch2',
        ),
      ],
      10,
    );
    expect(limited.displayFeatures.map((f) => f.id).sort()).toEqual(['ch1', 'ch2']);
    expect(limited.groups.find((g) => g.bucket === 'charging')?.displayFeatures).toHaveLength(1);
    expect(limited.groups.find((g) => g.bucket === 'discharging')?.displayFeatures).toHaveLength(1);
  });

  it('keeps distinct labels for charged vs discharged fields', () => {
    expect(formatBessAttributeLabel('charged_voltage_deviation')).toBe(
      'Charged Voltage Deviation (MW)',
    );
    expect(formatBessAttributeLabel('discharged_voltage_deviation')).toBe(
      'Discharged Voltage Deviation (MW)',
    );
    expect(formatBessAttributeLabel('charged_regulator_deviation')).not.toBe(
      formatBessAttributeLabel('discharged_regulator_deviation'),
    );
  });

  it('ignores blank, dash, and zero when scoring attributes', () => {
    const score = countBessMeaningfulAttributes({
      owner_name: 'national_grid',
      category: 'charging',
      feeder_voltage_kv: 13.2,
      feeder_maximum_hosting_capacity_mw: 10,
      notes: '-',
      phases: '',
      feeder_queued_dg_mw: 0,
      distance_from_edge: 0.2,
    });
    expect(score).toBe(5);
  });

  it('selects up to N features per category for map + tables', () => {
    const features = [
      feat(
        {
          category: 'charging',
          voltage_kv: 13.2,
          flicker: 1,
          owner_name: 'A',
          distance_from_edge: 0.5,
        },
        'c1',
      ),
      feat(
        {
          category: 'charging',
          voltage_kv: 13.2,
          flicker: 2,
          owner_name: 'A',
          circuit_id: 'x',
          distance_from_edge: 0.4,
        },
        'c2',
      ),
      feat(
        {
          category: 'discharging',
          voltage_kv: 13.2,
          flicker: 3,
          owner_name: 'A',
          distance_from_edge: 0.3,
        },
        'd1',
      ),
      feat(
        {
          category: 'discharging',
          voltage_kv: 13.2,
          flicker: 4,
          owner_name: 'A',
          circuit_id: 'y',
          distance_from_edge: 0.2,
        },
        'd2',
      ),
      feat(
        {
          voltage_kv: 13.2,
          flicker: 5,
          owner_name: 'A',
          distance_from_edge: 0.1,
        },
        'o1',
      ),
    ];

    const limited = limitBessFeaturesByCategoryForDisplay(features, 1);
    expect(limited.totalCount).toBe(5);
    expect(limited.groups.find((g) => g.bucket === 'charging')?.displayFeatures).toHaveLength(1);
    expect(limited.groups.find((g) => g.bucket === 'discharging')?.displayFeatures).toHaveLength(1);
    expect(limited.groups.find((g) => g.bucket === 'other')?.displayFeatures).toHaveLength(1);
    // Richest charging / discharging win
    expect(limited.groups.find((g) => g.bucket === 'charging')?.displayFeatures[0].id).toBe('c2');
    expect(limited.groups.find((g) => g.bucket === 'discharging')?.displayFeatures[0].id).toBe('d2');
    expect(limited.displayFeatures).toHaveLength(3);

    // Legacy wrapper returns the union
    expect(limitBessFeaturesForDisplay(features, 1).displayFeatures).toHaveLength(3);
  });

  it('writes a truncation note when the buffer has more segments than displayed', () => {
    expect(bessTableTruncationNote(1858, 200)).toContain('facilities per category');
    expect(bessTableTruncationNote(1858, 200)).toContain('1,858');
    expect(bessTableTruncationNote(50, 50)).toBeNull();
    expect(bessTableTruncationNote(0, 0)).toBeNull();
  });
});
