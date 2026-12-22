import * as turf from '@turf/turf';
import jsts from '@turf/jsts';
import type { Feature, FeatureCollection, Geometry, MultiPolygon, Polygon } from 'geojson';

/**
 * Match PostGIS ST_Buffer(ST_Transform(aoi, 3857), miles * 1609.34) and
 * screenshot `_buffer_aoi_polygon_miles_geojson` — planar meters in Web Mercator,
 * not Turf's geographic / azimuthal-equidistant buffer.
 */
const METERS_PER_MILE = 1609.34;

const { BufferOp, GeoJSONReader, GeoJSONWriter } = jsts;

type AoiPolygonFeature = Feature<Polygon | MultiPolygon>;

function isPolygonFeature(feature: Feature): feature is AoiPolygonFeature {
  const type = feature?.geometry?.type;
  return type === 'Polygon' || type === 'MultiPolygon';
}

/** Union AOI parcels into one polygon (same as screenshot unary_union). */
function unionAoiPolygon(aoiFeatures: Feature[]): AoiPolygonFeature | null {
  const polygons = aoiFeatures.filter(isPolygonFeature);
  if (!polygons.length) return null;
  if (polygons.length === 1) {
    return {
      type: 'Feature',
      properties: {},
      geometry: polygons[0].geometry,
    };
  }

  try {
    const united = turf.union(turf.featureCollection(polygons));
    if (
      united?.geometry?.type === 'Polygon' ||
      united?.geometry?.type === 'MultiPolygon'
    ) {
      return united as AoiPolygonFeature;
    }
  } catch {
    // fall through
  }

  return {
    type: 'Feature',
    properties: {},
    geometry: polygons[0].geometry,
  };
}

function bufferAoiInWebMercator(
  aoi: AoiPolygonFeature,
  miles: number,
): Feature<Polygon | MultiPolygon> | null {
  const mercator = turf.toMercator(aoi);
  if (!mercator?.geometry) return null;

  const reader = new GeoJSONReader();
  const writer = new GeoJSONWriter();
  const geom = reader.read(mercator.geometry);
  const buffered = BufferOp.bufferOp(geom, miles * METERS_PER_MILE, 64);
  const bufferedGeometry = writer.write(buffered) as Geometry;
  if (
    bufferedGeometry?.type !== 'Polygon' &&
    bufferedGeometry?.type !== 'MultiPolygon'
  ) {
    return null;
  }

  const wgs84 = turf.toWgs84({
    type: 'Feature',
    properties: {},
    geometry: bufferedGeometry,
  });

  if (
    wgs84?.geometry?.type === 'Polygon' ||
    wgs84?.geometry?.type === 'MultiPolygon'
  ) {
    return wgs84 as Feature<Polygon | MultiPolygon>;
  }
  return null;
}

/** Geographic Turf buffer fallback if JSTS/Mercator path fails. */
function geographicMileBuffer(
  aoi: AoiPolygonFeature,
  miles: number,
): Feature<Polygon | MultiPolygon> | null {
  const buffered = turf.buffer(aoi, miles, { units: 'miles', steps: 64 });
  if (
    buffered?.geometry?.type === 'Polygon' ||
    buffered?.geometry?.type === 'MultiPolygon'
  ) {
    return buffered as Feature<Polygon | MultiPolygon>;
  }
  return null;
}

/** 1-mile outward buffer from the project AOI (matches backend PostGIS clip). */
export function oneMileAoiBufferFeature(aoiFeatures: Feature[]): Feature | null {
  if (!aoiFeatures?.length) return null;

  const united = unionAoiPolygon(aoiFeatures);
  if (!united) return null;

  try {
    const mercatorBuffered = bufferAoiInWebMercator(united, 1);
    if (mercatorBuffered) return mercatorBuffered;
  } catch {
    // fall through to geographic buffer
  }

  return geographicMileBuffer(united, 1);
}

export function oneMileAoiBufferCollection(aoiFeatures: Feature[]): FeatureCollection {
  const feature = oneMileAoiBufferFeature(aoiFeatures);
  return {
    type: 'FeatureCollection',
    features: feature ? [feature] : [],
  };
}
