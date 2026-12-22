import { fetchGeoserver, GEOSERVER_BASE_URL } from '@/lib/geoserver';

type Position = [number, number];

const lonLatToMercator = (lon: number, lat: number): Position => {
  const clamped = Math.max(-85, Math.min(85, lat));
  const x = (lon * Math.PI) / 180 * 6378137;
  const y = Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 180 / 2)) * 6378137;
  return [x, y];
};

const polygonsFromAoi = (aoiFeatures: any[]): any[] => {
  const polygons: any[] = [];
  for (const feature of aoiFeatures || []) {
    if (feature?.properties?.epsaFeatureType === 'exclusion') continue;
    const geometry = feature?.geometry || feature;
    if (geometry?.type === 'Polygon' || geometry?.type === 'MultiPolygon') {
      polygons.push(geometry);
    }
  }
  return polygons;
};

const boundsOf = (polygons: any[]): [number, number, number, number] | null => {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  const visit = (coords: any) => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === 'number') {
      west = Math.min(west, coords[0]);
      east = Math.max(east, coords[0]);
      south = Math.min(south, coords[1]);
      north = Math.max(north, coords[1]);
      return;
    }
    coords.forEach(visit);
  };
  polygons.forEach((polygon) => visit(polygon.coordinates));
  if (!Number.isFinite(west) || east <= west || north <= south) return null;
  return [west, south, east, north];
};

const ringPixels = (
  ring: number[][],
  west: number,
  south: number,
  east: number,
  north: number,
  width: number,
  height: number,
): Position[] => {
  const [x0, y0] = lonLatToMercator(west, south);
  const [x1, y1] = lonLatToMercator(east, north);
  return ring.map(([lon, lat]) => {
    const [x, y] = lonLatToMercator(lon, lat);
    return [
      x1 === x0 ? 0 : ((x - x0) / (x1 - x0)) * width,
      y1 === y0 ? 0 : ((y1 - y) / (y1 - y0)) * height,
    ];
  });
};

export async function clippedAoiRaster(
  layer: string,
  style: string,
  aoiFeatures: any[],
): Promise<{ url: string; coordinates: [[number, number], [number, number], [number, number], [number, number]] } | null> {
  const polygons = polygonsFromAoi(aoiFeatures);
  const bounds = boundsOf(polygons);
  if (!bounds) return null;
  const [west, south, east, north] = bounds;
  const [x0, y0] = lonLatToMercator(west, south);
  const [x1, y1] = lonLatToMercator(east, north);
  const width = 1024;
  const height = Math.max(1, Math.round(width * (y1 - y0) / (x1 - x0)));
  const url =
    `${GEOSERVER_BASE_URL}/wms?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap`
    + `&LAYERS=${encodeURIComponent(layer)}`
    + `&STYLES=${encodeURIComponent(style)}`
    + '&FORMAT=image/png&TRANSPARENT=true'
    + `&WIDTH=${width}&HEIGHT=${height}&SRS=EPSG:3857`
    + `&BBOX=${x0},${y0},${x1},${y1}`;
  const response = await fetchGeoserver(url);
  if (!response.ok) return null;
  const blob = await response.blob();
  if (!blob.type.startsWith('image/')) return null;

  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(bitmap, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.beginPath();
  for (const polygon of polygons) {
    const parts = polygon.type === 'Polygon' ? [polygon.coordinates] : polygon.coordinates;
    for (const rings of parts) {
      rings.forEach((ring: number[][], index: number) => {
        const pixels = ringPixels(ring, west, south, east, north, canvas.width, canvas.height);
        if (pixels.length < 3) return;
        ctx.moveTo(pixels[0][0], pixels[0][1]);
        pixels.slice(1).forEach(([x, y]) => ctx.lineTo(x, y));
        ctx.closePath();
        if (index > 0) {
          // Holes are cut after the fill by even-odd winding.
        }
      });
    }
  }
  ctx.fill('evenodd');
  return {
    url: canvas.toDataURL('image/png'),
    coordinates: [[west, north], [east, north], [east, south], [west, south]],
  };
}

export async function addClippedAoiRasterLayer(
  mapInstance: any,
  sourceId: string,
  layerId: string,
  layer: string,
  style: string,
  aoiFeatures: any[],
  beforeId?: string,
) {
  const tokenKey = '__aoiRasterClip';
  const token = ((mapInstance[tokenKey] as number) || 0) + 1;
  mapInstance[tokenKey] = token;
  const clipped = await clippedAoiRaster(layer, style, aoiFeatures);
  if (!clipped || mapInstance[tokenKey] !== token) return;
  if (mapInstance.getLayer(layerId)) mapInstance.removeLayer(layerId);
  if (mapInstance.getSource(sourceId)) mapInstance.removeSource(sourceId);
  mapInstance.addSource(sourceId, {
    type: 'image',
    url: clipped.url,
    coordinates: clipped.coordinates,
  });
  mapInstance.addLayer({
    id: layerId,
    type: 'raster',
    source: sourceId,
    paint: { 'raster-opacity': 0.75, 'raster-resampling': 'nearest' },
  }, beforeId);
}
