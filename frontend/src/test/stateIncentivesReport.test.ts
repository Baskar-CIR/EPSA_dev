import { describe, expect, it } from 'vitest';
import { reportStateIncentives } from '@/components/report/utils/stateIncentivesReport';

describe('reportStateIncentives', () => {
  it('shows the tab for Solar, BESS and hybrid projects', () => {
    const si = reportStateIncentives({
      stateIncentives: { state_name: 'South Carolina', technologies: ['solar', 'bess'], programs: { solar: [], bess: [] } },
    });
    expect(si?.technologies).toEqual(['solar', 'bess']);
  });

  it('hides the tab for data-center-only projects and older reports', () => {
    expect(reportStateIncentives({ stateIncentives: { technologies: [], programs: {} } })).toBeNull();
    expect(reportStateIncentives({ lowIncome: { features: [] } })).toBeNull();
    expect(reportStateIncentives(null)).toBeNull();
  });

  it('drops technologies other than solar and bess', () => {
    const si = reportStateIncentives({ stateIncentives: { technologies: ['wind', 'bess'], programs: null } });
    expect(si?.technologies).toEqual(['bess']);
    expect(si?.programs).toEqual({});
  });
});

describe('state incentives map', () => {
  const co = {
    stateIncentives: {
      state_name: 'Colorado',
      technologies: ['solar', 'bess'],
      programs: { solar: new Array(22).fill({}), bess: [{}] },
      state_geojson: {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', properties: { name: 'Colorado', incentive_count: 22 }, geometry: { type: 'Polygon', coordinates: [] } }],
      },
    },
  };

  it('colours the state like the map layer and labels the legend per technology', async () => {
    const { stateIncentivesMapFeatures, stateIncentivesLegend, reportStateIncentives, incentiveColor } = await import(
      '@/components/report/utils/stateIncentivesReport'
    );
    expect(stateIncentivesMapFeatures(co)[0].properties?.fillColor).toBe('#006D2C');
    expect(stateIncentivesLegend(reportStateIncentives(co)!)).toEqual({
      color: '#006D2C',
      label: 'Colorado: 22 Solar programs, 1 BESS program',
    });
    expect([0, 2, 5, 10, 11].map(incentiveColor)).toEqual(['#E5E7EB', '#C7E9C0', '#74C476', '#31A354', '#006D2C']);
  });

  it('draws nothing without a polygon or for data center only', async () => {
    const { stateIncentivesMapFeatures } = await import('@/components/report/utils/stateIncentivesReport');
    expect(stateIncentivesMapFeatures({ stateIncentives: { ...co.stateIncentives, state_geojson: null } })).toEqual([]);
    expect(stateIncentivesMapFeatures({ stateIncentives: { technologies: [], programs: {} } })).toEqual([]);
  });
});
