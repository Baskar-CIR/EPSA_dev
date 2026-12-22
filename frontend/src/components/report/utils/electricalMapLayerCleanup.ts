/** Layer/source ids used by electrical infrastructure map overlays (report view). */

export const ELECTRICAL_MAP_LAYER_IDS = [
  'service-territories-fill',
  'service-territories-outline',
  'service-territories-labels',
  'infra-distribution-1mi-line',
  'infra-distribution-1mi-points',
  'infra-distribution-1mi-fill',
  'infra-distribution-1mi-line-labels',
  'infra-distribution-1mi-point-labels',
  'infra-distribution-1mi-polygon-labels',
  'distribution-circle-1mi-line',
  'infra-bess-distribution-1mi-line',
  'infra-bess-distribution-1mi-fill',
  'infra-bess-distribution-1mi-outline',
  'bess-distribution-circle-1mi-line',
  'infra-bess-distribution-1mi-charging-line',
  'infra-bess-distribution-1mi-charging-fill',
  'infra-bess-distribution-1mi-discharging-line',
  'infra-bess-distribution-1mi-discharging-fill',
  'bess-distribution-circle-1mi-charging-line',
  'bess-distribution-circle-1mi-discharging-line',
  'infra-transmission-5mi-line',
  'infra-transmission-5mi-labels',
  'transmission-circle-5mi-line',
  'infra-substations-5mi-circle',
  'infra-substations-5mi-labels',
  'substations-circle-5mi-line',
  'substations-buffer',
] as const;

export const ELECTRICAL_MAP_SOURCE_IDS = [
  'service-territories-source',
  'infra-distribution-1mi',
  'distribution-circle-1mi',
  'infra-bess-distribution-1mi',
  'bess-distribution-circle-1mi',
  'infra-bess-distribution-1mi-charging',
  'infra-bess-distribution-1mi-discharging',
  'bess-distribution-circle-1mi-charging',
  'bess-distribution-circle-1mi-discharging',
  'infra-transmission-5mi',
  'transmission-circle-5mi',
  'infra-substations-5mi',
  'substations-circle-5mi',
  'substations-buffer-source',
] as const;

type MapLike = {
  getLayer?: (id: string) => unknown;
  removeLayer?: (id: string) => void;
  getSource?: (id: string) => unknown;
  removeSource?: (id: string) => void;
};

/** Remove solar / territory / transmission overlays so BESS capture has no red territory wash. */
export function clearElectricalMapLayers(map: MapLike | null | undefined): void {
  if (!map?.removeLayer || !map.removeSource) return;
  for (const layerId of ELECTRICAL_MAP_LAYER_IDS) {
    try {
      if (map.getLayer?.(layerId)) map.removeLayer(layerId);
    } catch {
      // ignore stale map instance
    }
  }
  for (const sourceId of ELECTRICAL_MAP_SOURCE_IDS) {
    try {
      if (map.getSource?.(sourceId)) map.removeSource(sourceId);
    } catch {
      // ignore
    }
  }
}