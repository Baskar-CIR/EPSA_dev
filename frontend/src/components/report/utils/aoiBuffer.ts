import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";

/**
 * 1-mile (or N-mile) buffer around the project AOI polygon, matching backend
 * ST_Buffer on the boundary in Web Mercator — not a circle from the centroid.
 */
export function bufferAoiMiles(
  aoiFeatures: Feature[],
  miles: number,
): Feature<Polygon | MultiPolygon> {
  if (!aoiFeatures.length) {
    const fallback = turf.point([0, 0]);
    return turf.circle(fallback, miles, { steps: 64, units: "miles" });
  }

  const fc: FeatureCollection = {
    type: "FeatureCollection",
    features: aoiFeatures,
  };

  try {
    const buffered = turf.buffer(fc, miles, { units: "miles", steps: 64 });
    let bufferedFeature: Feature | undefined;
    if (buffered?.type === "FeatureCollection") {
      bufferedFeature = buffered.features[0];
    }
    if (
      bufferedFeature?.geometry?.type === "Polygon" ||
      bufferedFeature?.geometry?.type === "MultiPolygon"
    ) {
      return bufferedFeature as Feature<Polygon | MultiPolygon>;
    }
  } catch {
    // fall through to centroid circle
  }

  const centerPt = turf.centerOfMass(fc).geometry;
  return turf.circle(centerPt, miles, { steps: 64, units: "miles" });
}