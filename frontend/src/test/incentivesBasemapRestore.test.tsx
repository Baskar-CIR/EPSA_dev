/**
 * QA: changing the basemap must not clear the State Incentives layer.
 * setStyle drops every source and layer; MapPage then calls restoreVisibleLayers, which
 * runs ensureLayerOn. For `incentives` that must refill the GeoJSON source (from the
 * session cache, no second download) and bind the state click handler again.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const geojson = {
  type: 'FeatureCollection',
  features: [{ type: 'Feature', id: 'CO', properties: { name: 'Colorado', state_code: 'CO', incentive_count: 25 }, geometry: null }],
};
const apiGet = vi.fn();

vi.mock('@/lib/api', () => ({ apiClient: { get: (...a: unknown[]) => apiGet(...a) } }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/hooks/useLayerAccess', () => ({
  useLayerAccess: () => ({ canUseLayer: () => true, isLayerLocked: () => false, packForLayer: () => null, catalog: [], loading: false }),
}));
vi.mock('@/lib/firebase', () => ({ auth: { currentUser: null } }));
vi.mock('@/services/analytics', () => ({ analyticsService: new Proxy({}, { get: () => vi.fn() }) }));

/** Just enough of mapboxgl.Map: sources, layers, delegated handlers, and setStyle wiping them. */
function fakeMap() {
  const sources = new Map<string, { data: unknown; setData: (d: unknown) => void }>();
  const layers = new Map<string, unknown>();
  const handlers: Array<[string, string | undefined, unknown]> = [];
  const known: Record<string, unknown> = {
    style: {},
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, spec: { data?: unknown }) => {
      const src = { data: spec.data, setData: (d: unknown) => (src.data = d) };
      sources.set(id, src);
    },
    getLayer: (id: string) => layers.get(id),
    addLayer: (l: { id: string }) => layers.set(l.id, l),
    removeLayer: (id: string) => layers.delete(id),
    removeSource: (id: string) => sources.delete(id),
    on: (type: string, layerOrFn: unknown, fn?: unknown) =>
      handlers.push(typeof layerOrFn === 'string' ? [type, layerOrFn, fn] : [type, undefined, layerOrFn]),
    off: (type: string, layerOrFn: unknown, fn?: unknown) => {
      const [layer, f] = typeof layerOrFn === 'string' ? [layerOrFn, fn] : [undefined, layerOrFn];
      const i = handlers.findIndex(([t, l, h]) => t === type && l === layer && h === f);
      if (i >= 0) handlers.splice(i, 1);
    },
    once: () => {},
    getCanvas: () => ({ style: {} }),
    getLayoutProperty: () => 'visible',
    setLayoutProperty: () => {},
    getStyle: () => ({ layers: [...layers.values()] }),
    isStyleLoaded: () => true,
    loaded: () => true,
    hasImage: () => true,
    // basemap switch: Mapbox drops all style sources and layers (delegated handlers stay on the map)
    setStyle: () => {
      sources.clear();
      layers.clear();
    },
  };
  const map = new Proxy(known, { get: (t, p: string) => (p in t ? t[p] : () => undefined) });
  return { map: map as unknown as mapboxgl.Map, sources, handlers };
}

describe('State Incentives layer after a basemap switch', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiGet.mockResolvedValue({ data: geojson });
  });

  it('refills the states from the cache and binds the click handler again', { timeout: 60000 }, async () => {
    const { useLayerManager } = await import('@/components/map/hooks/useLayerManager');
    const { map, sources, handlers } = fakeMap();
    const { result } = renderHook(() => useLayerManager(map as any));

    // layer turned on once: source filled, click bound
    await act(async () => {
      result.current.restoreVisibleLayers(['incentives' as any]);
      await Promise.resolve();
    });
    expect((sources.get('incentives')?.data as any)?.features).toHaveLength(1);

    // basemap switch, then MapPage's restore
    (map as any).setStyle('mapbox://styles/mapbox/streets-v12');
    expect(sources.get('incentives')).toBeUndefined();
    await act(async () => {
      result.current.restoreVisibleLayers(['incentives' as any]);
      await Promise.resolve();
    });

    expect((sources.get('incentives')?.data as any)?.features?.[0]?.properties?.state_code).toBe('CO');
    const clicks = handlers.filter(([type, layer]) => type === 'click' && layer === 'incentives-fill');
    expect(clicks).toHaveLength(1); // bound again, not stacked
    expect(apiGet).toHaveBeenCalledTimes(1); // second restore used the session cache
    expect(apiGet.mock.calls[0][0]).toBe('/state-incentives/map/geojson');
  });
});
