import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import { useSectionLayers } from '@/components/report/utils/useSectionLayers';

const popup = vi.hoisted(() => ({ html: '' }));

vi.mock('mapbox-gl', async (importOriginal) => {
  class Popup {
    setLngLat() { return this; }
    setHTML(html: string) { popup.html = html; return this; }
    addTo() { return this; }
    getElement() { return null; }
    isOpen() { return false; }
    on() { return this; }
    remove() { return this; }
  }
  const actual = (await importOriginal<{ default: object }>()).default;
  return { default: Object.assign(Object.create(actual), { Popup }) };
});

const area = (properties: Record<string, unknown>) => ({
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    geometry: { type: 'Polygon', coordinates: [[[-90.4, 38.4], [-90.3, 38.4], [-90.3, 38.5], [-90.4, 38.4]]] },
    properties,
  }],
});

const DATA = {
  lowIncome: area({ layer_name: 'Category_1_Eligibility_from_20240901_through' }),
  energyCommunity: area({ msa: 'St. Louis' }),
  opportunityZones: area({ censustract: '29099700900' }),
  reapAreas: area({
    objectid: 1045,
    description: 'USDA-mapped ineligible area for OneRD programs, including REAP. Data retrieved 2026-12-28.',
    fillColor: '#CC9900',
  }),
};

/** Opens a Financial Incentives tab on a stand-in map, points at its shape and returns the popup's HTML. */
const hoverPopup = (tab: string): string => {
  const sources: Record<string, any> = {};
  const layers: Record<string, any> = {};
  let onMove: (e: unknown) => void = () => {};
  const map = {
    isStyleLoaded: () => true,
    addSource: (id: string, source: unknown) => { sources[id] = source; },
    getSource: (id: string) => sources[id],
    removeSource: (id: string) => { delete sources[id]; },
    addLayer: (layer: { id: string }) => { layers[layer.id] = layer; },
    getLayer: (id: string) => layers[id],
    removeLayer: (id: string) => { delete layers[id]; },
    getCanvas: () => ({ style: {} }),
    getStyle: () => ({ layers: [], sources: {} }),
    setPaintProperty: () => {},
    fitBounds: () => {},
    off: () => {},
    on: (event: string, ...rest: any[]) => { if (event === 'mousemove' && rest.length === 1) onMove = rest[0]; },
    queryRenderedFeatures: () => [{
      layer: { id: 'financial-incentives-fill' },
      properties: sources['financial-incentives-source'].data.features[0].properties,
    }],
  };

  renderHook(({ currentTab }) => useSectionLayers({
    activeSection: 'financial-incentives',
    currentTab,
    mapRef: { current: { getMapInstance: () => map } },
    aoiFeatures: DATA.lowIncome.features,
    reportSections: { financial_incentives: { data: DATA } },
    screenshots: {},
  }), { initialProps: { currentTab: 'low-income' } }).rerender({ currentTab: tab });
  act(() => {
    onMove({ point: {}, lngLat: {} });
    vi.advanceTimersByTime(500);
  });
  return popup.html;
};

const titleOf = (html: string) => new DOMParser().parseFromString(html, 'text/html').querySelector('.popup-title')?.textContent;

beforeEach(() => {
  popup.html = '';
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Financial Incentives popups on the report map', () => {
  it('names the REAP popup after the program and shows only the description, with OneRD linked', () => {
    const html = hoverPopup('reap-screening');
    expect(titleOf(html)).toBe('REAP (Rural Energy for America Program)');
    expect(html.replace(/<[^>]+>/g, '')).toContain('USDA-mapped ineligible area for OneRD programs, including REAP.');
    expect(html).toContain('https://www.rd.usda.gov/onerdguarantee');
    expect(html).not.toMatch(/Objectid|1045|Data retrieved|2026-12-28|isReap|fillColor|Incentive Area/i);
  });

  it.each(['low-income', 'energy-community', 'opportunity-zones'])('leaves the %s popup as it was', (tab) => {
    expect(titleOf(hoverPopup(tab))).toBe('Incentive Area');
  });
});
