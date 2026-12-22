import { describe, expect, it } from 'vitest';
import type { Feature } from 'geojson';

import { distributionTotalCount, tableTruncationNote } from '@/components/report/utils/electricalDistributionDisplayLimit';
import {
  bessCategoryLineTotal,
  bessLineTotals,
  bessLineTotalsForCollection,
  bessTableLineCount,
} from '@/components/report/utils/bessDistributionUtils';

const line = (props: Record<string, unknown>): Feature => ({
  type: 'Feature',
  geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
  properties: props,
});

describe('distribution totals on bounded payloads', () => {
  it('uses the stored full count when the payload holds only the shown lines', () => {
    const features = Array.from({ length: 100 }, () => line({}));
    expect(distributionTotalCount({ features, total_count: 240 })).toBe(240);
    expect(tableTruncationNote(distributionTotalCount({ features, total_count: 240 }))).toContain('240');
  });

  it('falls back to counting features on older reports', () => {
    expect(distributionTotalCount({ features: [line({}), line({})] })).toBe(2);
    expect(distributionTotalCount(undefined)).toBe(0);
  });
});

describe('BESS totals on bounded payloads', () => {
  const shown = [
    line({ category: 'charging', segment_count: 2 }),
    line({ category: 'discharging', segment_count: 1 }),
  ];
  const bounded = {
    features: shown,
    joined: true,
    line_count: 150,
    segment_count: 420,
    charging_segments: 300,
    discharging_segments: 120,
    other_segments: 0,
    charging_lines: 90,
    discharging_lines: 60,
    other_lines: 0,
    table_line_count: 140,
    charging_table_lines: 85,
    discharging_table_lines: 55,
    other_table_lines: 0,
  };

  it('reads stored totals instead of counting the stored subset', () => {
    const totals = bessLineTotalsForCollection(bounded as any, shown);
    expect(totals).toMatchObject({ joined: true, lineCount: 150, segmentCount: 420, chargingSegments: 300 });
    expect(bessTableLineCount(bounded as any, 2)).toBe(140);
    expect(bessCategoryLineTotal(bounded as any, 'charging', true, 1)).toBe(85);
    expect(bessCategoryLineTotal(bounded as any, 'discharging', false, 1)).toBe(60);
  });

  it('counts features on older reports without stored totals', () => {
    const fc = { features: shown };
    expect(bessLineTotalsForCollection(fc as any, shown)).toEqual(bessLineTotals(shown));
    expect(bessTableLineCount(fc as any, 2)).toBe(2);
    expect(bessCategoryLineTotal(fc as any, 'charging', false, 1)).toBe(1);
  });
});
