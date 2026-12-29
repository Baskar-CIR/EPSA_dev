import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { LayerPanel } from '@/components/map/LayerPanel';
import { fetchGeoserver } from '@/lib/geoserver';

const LABEL = 'REAP Rural Area Screening';
const SOURCE_ID = 'reap-rural-area-screening';
const LAYER_ID = 'reap-rural-area-screening-layer';
const DESCRIPTION = 'USDA-mapped ineligible area for OneRD programs, including REAP.';

const popups = vi.hoisted(() => [] as unknown[]);

vi.mock('@/lib/geoserver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/geoserver')>()),
  fetchGeoserver: vi.fn(),
}));

vi.mock('@/lib/layerPacks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/layerPacks')>()),
  loadLayerPackAccess: vi.fn(async () => ({ planType: 'pro', ownedPacks: [], packs: [] })),
}));

vi.mock('@/services/analytics', () => ({
  analyticsService: { trackLayerUsage: vi.fn(), trackEvent: vi.fn() },
}));

vi.mock('@/components/map/popup/CombinedPopup', () => ({
  CombinedPopup: class {
    constructor(options: unknown) {
      popups.push(options);
    }
    setLoading() {}
    on() {}
    getElement() { return null; }
    remove() {}
  },
}));

/** Just enough of mapbox-gl's Map to add a raster layer and click on it. */
function fakeMap(zoom: number) {
  const sources = new Map<string, any>();
  const layers = new Map<string, any>();
  const listeners = new Map<string, Set<(e: any) => void>>();
  const canvas = { style: { cursor: '' }, clientWidth: 1200, clientHeight: 800 };
  const map: any = {
    style: {},
    isStyleLoaded: () => true,
    getZoom: () => zoom,
    getCanvas: () => canvas,
    getBounds: () => ({ getWest: () => -94, getSouth: () => 41, getEast: () => -93, getNorth: () => 42 }),
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, source: any) => sources.set(id, { ...source, setData: () => {} }),
    removeSource: (id: string) => sources.delete(id),
    getLayer: (id: string) => layers.get(id),
    addLayer: (layer: any) => layers.set(layer.id, layer),
    removeLayer: (id: string) => layers.delete(id),
    moveLayer: () => {},
    getLayoutProperty: () => 'visible',
    setLayoutProperty: () => {},
    getPaintProperty: () => undefined,
    setPaintProperty: vi.fn(),
    queryRenderedFeatures: () => [],
    on: (type: string, a: any) => {
      if (typeof a !== 'function') return;
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(a);
    },
    off: (type: string, a: any) => listeners.get(type)?.delete(a),
  };
  const click = () =>
    act(async () => {
      const e = { lngLat: { lng: -93.6, lat: 41.6 }, point: { x: 600, y: 400 } };
      [...(listeners.get('click') ?? [])].forEach((fn) => fn(e));
    });
  return { map, sources, layers, click };
}

function openPanel(map: any) {
  render(
    <MemoryRouter>
      <LayerPanel isOpen onClose={() => {}} map={map} />
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: 'reap' } });
  const row = screen.getByText(LABEL).closest('li')!;
  return () => row.querySelector<HTMLElement>('[role="checkbox"], input[type="checkbox"]')!;
}

function geoserverReturns(features: unknown[]) {
  vi.mocked(fetchGeoserver).mockResolvedValue({ ok: true, json: async () => ({ features }) } as Response);
}

describe('REAP Rural Area Screening layer', () => {
  beforeEach(() => {
    popups.length = 0;
    vi.mocked(fetchGeoserver).mockReset();
  });
  afterEach(cleanup);

  it('draws the USDA ineligible areas when ticked and removes them when unticked', async () => {
    const { map, sources, layers } = fakeMap(8);
    const checkbox = openPanel(map);

    fireEvent.click(checkbox());
    await waitFor(() => expect(layers.has(LAYER_ID)).toBe(true));

    const tile = new URL(sources.get(SOURCE_ID).tiles[0], 'http://localhost').searchParams;
    expect(tile.get('LAYERS')).toBe('epsa:usda_reap_ineligible');
    expect(tile.get('STYLES')).toBe('usda-ineligiable-area');

    fireEvent.click(checkbox());
    await waitFor(() => expect(layers.has(LAYER_ID)).toBe(false));
  });

  it('does not switch on below its minimum zoom', async () => {
    const { map, layers } = fakeMap(3);
    const checkbox = openPanel(map);

    await act(async () => { fireEvent.click(checkbox()); });

    expect(layers.has(LAYER_ID)).toBe(false);
    expect(checkbox()).toHaveAttribute('aria-checked', 'false');
  });

  it('shows the USDA description, with OneRD linked and no retrieval date, for a click inside an ineligible area', async () => {
    geoserverReturns([{ type: 'Feature', geometry: null, properties: { description: `${DESCRIPTION} Data retrieved 2026-12-28.` } }]);
    const { map, layers, click } = fakeMap(8);
    const checkbox = openPanel(map);
    fireEvent.click(checkbox());
    await waitFor(() => expect(layers.has(LAYER_ID)).toBe(true));

    await click();
    await waitFor(() => expect(popups).toHaveLength(1));

    const [tab] = (popups[0] as any).initialTabs;
    expect(tab.title).toBe('REAP (Rural Energy for America Program)');
    expect(Object.keys(tab.groupedProperties)).toEqual(['Site Information']);
    const cell = document.createElement('div');
    cell.innerHTML = tab.groupedProperties['Site Information'].Description;
    expect(cell.textContent).toBe(DESCRIPTION);
    const link = cell.querySelector('a')!;
    expect(link.textContent).toBe('OneRD');
    expect(link.getAttribute('href')).toBe('https://www.rd.usda.gov/onerdguarantee');
    expect(link.getAttribute('target')).toBe('_blank');
    const query = new URL(String(vi.mocked(fetchGeoserver).mock.calls[0][0]), 'http://localhost').searchParams;
    expect(query.get('QUERY_LAYERS')).toBe('epsa:usda_reap_ineligible');
    // A wider tolerance would report sites just outside the boundary as ineligible.
    expect(query.get('BUFFER')).toBe('1');
    // The pixel is the clicked lng/lat within the lat/lon bbox, not the screen pixel (600, 400).
    expect(query.get('SRS')).toBe('EPSG:4326');
    expect(query.get('BBOX')).toBe('-94,41,-93,42');
    expect([query.get('X'), query.get('Y')]).toEqual(['480', '320']);
  });

  it('shows no popup for a click outside the ineligible areas', async () => {
    geoserverReturns([]);
    const { map, layers, click } = fakeMap(8);
    const checkbox = openPanel(map);
    fireEvent.click(checkbox());
    await waitFor(() => expect(layers.has(LAYER_ID)).toBe(true));

    await click();

    expect(fetchGeoserver).toHaveBeenCalledTimes(1);
    expect(popups).toHaveLength(0);
  });
});
