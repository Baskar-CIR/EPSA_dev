import JSZip from "jszip";
import * as toGeoJSON from "@tmcw/togeojson";
import type { Feature, FeatureCollection, Geometry } from "geojson";

import { LAYER_CONFIGS } from "@/components/map/config/layerConfig";
import type { Basemap, LegendItem, MapLayer } from "@/services/reportBuilder";
import { isCdlLayer, isCdlRow } from "./cdl";
import { oilGasPlaceholderLegend } from "./oilGas";
import { radonLegend } from "./radon";
import { regulatoryPlaceholderLegend } from "./regulatory";

type Swatch = Pick<LegendItem, "kind" | "color" | "fill">;

/**
 * EPSA map layers offered in the report map (raster services that need no extra loading code).
 * ``swatch`` is the legend symbol: the main colour each service is drawn in.
 */
const ALL_EPSA_LAYERS: { key: string; label: string; source: string; swatch: Swatch }[] = [
  { key: "wetland", label: "National Wetlands Inventory (NWI)", source: "USFWS NWI", swatch: { kind: "fill", color: "#2E8B57", fill: "#7FC8A9" } },
  { key: "stateWetland", label: "State Wetlands", source: "State wetland mapping", swatch: { kind: "fill", color: "#3A7BD5", fill: "#9CC3F0" } },
  { key: "waterBodies", label: "Waterbodies (NHD)", source: "USGS NHD", swatch: { kind: "fill", color: "#0E7490", fill: "#7DD3E8" } },
  { key: "flood", label: "FEMA Flood Hazard Zones", source: "FEMA NFHL", swatch: { kind: "fill", color: "#1F78B4", fill: "#A6CEE3" } },
  { key: "landCover", label: "Land Cover (NLCD)", source: "USGS / MRLC NLCD", swatch: { kind: "fill", color: "#7F7F7F", fill: "#D9C38C" } },
  { key: "cropland", label: "Cropland (CDL)", source: "USDA NASS Cropland Data Layer", swatch: { kind: "fill", color: "#FFD300", fill: "#267000" } },
  { key: "treeCanopyCover", label: "Tree Canopy Cover", source: "USFS / NLCD Tree Canopy", swatch: { kind: "fill", color: "#1B5E20", fill: "#66BB6A" } },
  { key: "usgsTopo", label: "USGS Topographic Map", source: "USGS The National Map", swatch: { kind: "line", color: "#A0522D", fill: null } },
  { key: "hillshade", label: "Hillshade", source: "USGS 3DEP", swatch: { kind: "fill", color: "#616161", fill: "#BDBDBD" } },
  { key: "contours", label: "Contours", source: "USGS 3DEP", swatch: { kind: "line", color: "#8B5A2B", fill: null } },
  { key: "slopeMap", label: "Slope", source: "USGS 3DEP", swatch: { kind: "fill", color: "#E65100", fill: "#FFCC80" } },
  { key: "soilData", label: "Soils (SSURGO)", source: "USDA NRCS SSURGO", swatch: { kind: "fill", color: "#795548", fill: "#D7B899" } },
  { key: "criticalHabitat", label: "Critical Habitat", source: "USFWS Critical Habitat", swatch: { kind: "fill", color: "#C62828", fill: "#EF9A9A" } },
  { key: "ipac", label: "IPaC Species Ranges", source: "USFWS IPaC", swatch: { kind: "fill", color: "#7B1FA2", fill: "#CE93D8" } },
  { key: "archaeologicalPlaces", label: "NRHP Historic Places", source: "National Park Service NRHP", swatch: { kind: "point", color: "#B71C1C", fill: null } },
  { key: "nced", label: "Conservation Easements (NCED)", source: "NCED", swatch: { kind: "fill", color: "#2E7D32", fill: "#A5D6A7" } },
  { key: "waterWells", label: "Water Wells", source: "State groundwater databases", swatch: { kind: "point", color: "#1E88E5", fill: null } },
  { key: "mines", label: "Mines", source: "USGS / MSHA", swatch: { kind: "point", color: "#6D4C41", fill: null } },
  { key: "counties", label: "County Boundaries", source: "US Census Bureau", swatch: { kind: "line", color: "#555555", fill: null } },
  { key: "states", label: "State Boundaries", source: "US Census Bureau", swatch: { kind: "line", color: "#222222", fill: null } },
];
export const REPORT_EPSA_LAYERS = ALL_EPSA_LAYERS.filter((l) => l.key in LAYER_CONFIGS);

const MAX_LEGEND_ROWS = 16;

/**
 * EPSA point and line data a report map can show near the site (source kind
 * "epsa-features"): loaded from EPSA's GeoServer for the area within the layer's
 * distance_m of the site, as the main map loads them for its view.
 */
export const EPSA_FEATURE_LAYERS: Record<string, { typeName: string; label: string; source: string; kind: LegendItem["kind"] }> = {
  oilGasWells: { typeName: "epsa:oil_and_gas_wells", label: "Oil and Gas Wells", source: "State oil and gas regulators", kind: "point" },
  pipelines: { typeName: "epsa:us_pipelines", label: "Pipelines", source: "PHMSA / state records", kind: "line" },
  transmissionLines: { typeName: "epsa:transmission_lines", label: "Transmission Lines", source: "HIFLD", kind: "line" },
  substations: { typeName: "epsa:us_substations", label: "Substations", source: "HIFLD", kind: "point" },
  asrTowers: { typeName: "epsa:us_asr_towers", label: "FAA Towers (ASR)", source: "FCC / FAA", kind: "point" },
  faaObstacles: { typeName: "epsa:us_faa_obstacles", label: "FAA Obstacles", source: "FAA Digital Obstacle File", kind: "point" },
  brownfields: { typeName: "epsa:brownfields", label: "Brownfields", source: "EPA ACRES / CIMC", kind: "point" },
};

/**
 * NLCD land-cover classes with the colours of EPSA's GeoServer style
 * (epsa:usa_land_cover, read from its GetLegendGraphic), in NLCD order.
 */
export const NLCD_CLASSES: { code: number; label: string; color: string }[] = [
  { code: 11, label: "Open Water", color: "#466B9F" },
  { code: 12, label: "Perennial Ice/Snow", color: "#D1DEF8" },
  { code: 21, label: "Developed, Open Space", color: "#DEC5C5" },
  { code: 22, label: "Developed, Low Intensity", color: "#D99282" },
  { code: 23, label: "Developed, Medium Intensity", color: "#EB0000" },
  { code: 24, label: "Developed, High Intensity", color: "#AB0000" },
  { code: 31, label: "Barren Land (Rock/Sand/Clay)", color: "#B3AC9F" },
  { code: 41, label: "Deciduous Forest", color: "#68AB5F" },
  { code: 42, label: "Evergreen Forest", color: "#1C5F2C" },
  { code: 43, label: "Mixed Forest", color: "#B5C58F" },
  { code: 52, label: "Shrub/Scrub", color: "#CCB879" },
  { code: 71, label: "Grassland/Herbaceous", color: "#DFDFC2" },
  { code: 81, label: "Pasture/Hay", color: "#DCD939" },
  { code: 82, label: "Cultivated Crops", color: "#AB6C28" },
  { code: 90, label: "Woody Wetlands", color: "#B8D9EB" },
  { code: 95, label: "Emergent Herbaceous Wetlands", color: "#6C9FB8" },
];

/**
 * The project values this map's layers actually use (state and county for the
 * EPSA outlines, {{…}} in ArcGIS filters), as a key. Other values (e.g. the
 * adjoining-parcel summary) changing must not redraw or re-capture the map.
 */
export function usedValuesKey(layers: MapLayer[], values: Record<string, string> | undefined): string {
  const keys = new Set<string>();
  for (const layer of layers) {
    if (layer.source.kind === "epsa-boundary") ["state", "county"].forEach((k) => keys.add(k));
    for (const match of (layer.source.where ?? "").matchAll(/\{\{\s*(\w+)\s*\}\}/g)) keys.add(match[1]);
  }
  return JSON.stringify([...keys].sort().map((k) => [k, values?.[k] ?? ""]));
}

/** An NLCD land-cover layer (EPSA's 2025, or Annual NLCD of a year), whose legend lists the classes on the map. */
/**
 * Layers about the site itself (its boundary, parcels, soils, slope, cover, structures, wetlands,
 * canopy, streams, roads and features crossing it). A map of only these is framed tightly on the
 * site; land use around it, geology, aquifers, wells, watersheds, historic imagery and topo keep
 * the figure's surrounding ground (view.context_m).
 */
const SITE_LAYER_KINDS = new Set<MapLayer["source"]["kind"]>([
  "project-boundary", "project-parcels", "kmz", "hydric-soils", "soil-property", "slope-classes", "site-land-cover",
  "road-labels", "site-structures", "woodland", "wetlands", "streams", "epsa-features",
]);

/** Margin around a site-only map, as a share of the site's larger side (site fills ~60% of the frame). */
export const SITE_MARGIN = 0.35;
/**
 * Least margin around a land-cover or crop map (B2–B4, C5): NLCD and CDL cells are 30 m, so a
 * small site framed as tightly as imagery would show only a few blocky cells.
 */
export const COVER_MIN_MARGIN_M = 400;

/** Least margin around a map of the site's own setting: historic imagery, topo, flood zones, terrain. */
export const NEAR_MIN_MARGIN_M = 250;

/**
 * Layers showing the site and the land right next to it (not data found within a set distance):
 * the least margin each needs so the map still reads on a small site.
 */
function nearSiteFloor(l: MapLayer, imagery: string): number | null {
  if (isNlcdLayer(l) || l.source.kind === "cdl") return COVER_MIN_MARGIN_M; // 30 m cells
  switch (l.source.kind) {
    case "historical-imagery": // C1–C3: close in on aerial photos only; a 30 m Landsat scene keeps its mile
      return /NAIP|aerial/i.test(imagery) ? NEAR_MIN_MARGIN_M : null;
    case "hydrography": // Wetland E2 (Phase I E1/E2 sit on the USGS topo base and keep their distance)
      return NEAR_MIN_MARGIN_M;
    case "epsa": // Wetland C1/C2: 3DEP hillshade and contours of the site's terrain
      return l.source.layer_key === "contours" || l.source.layer_key === "hillshade" ? NEAR_MIN_MARGIN_M : null;
    case "topo-map": // C4
    case "flood-zones": // E5
    case "slope-map": // D7
    case "elevation-profile": // D6
      return NEAR_MIN_MARGIN_M;
    default:
      return null;
  }
}

/**
 * The ground (metres) to show around the site when framing it. ``site`` is the site's extent
 * [west, south, east, north].
 * - Site-only map (no buffer ring, every visible layer about the site): a margin in proportion
 *   to the site.
 * - Map of the site's setting (land cover, crops, historic imagery, topo, flood zones, terrain):
 *   the same, but at least that layer's floor (400 m for 30 m land cover, else 250 m) and at most
 *   the figure's own ``context_m``, so a small site is not a dot in a mile of map.
 * - Anything defined by a distance or a region (wells within 1 mi, geology, aquifers,
 *   watersheds, ASTM search rings, habitat, ecoregions …): ``context_m`` (rings fit elsewhere).
 */
export function frameContext(
  view: { context_m?: number | null },
  layers: MapLayer[],
  site: [number, number, number, number],
  /** The figure's {{map_imagery}}: which picture a historical-imagery layer shows (NAIP or Landsat). */
  imagery = ""
): number | null {
  const shown = layers.filter((l) => l.visible);
  const aboutSite = (l: MapLayer) =>
    SITE_LAYER_KINDS.has(l.source.kind) || (l.source.kind === "epsa" && l.source.layer_key === "soilData");
  const [west, south, east, north] = site;
  const lat = ((south + north) / 2) * (Math.PI / 180);
  const span = Math.max((east - west) * 111_320 * Math.cos(lat), (north - south) * 110_540);
  const margin = Math.round(span * SITE_MARGIN);
  if (shown.every(aboutSite)) return margin;
  const floors = shown.map((l) => nearSiteFloor(l, imagery));
  if (shown.every((l, i) => aboutSite(l) || floors[i] !== null)) {
    const floor = Math.max(...floors.map((f) => f ?? 0));
    const most = view.context_m ?? Infinity;
    return Math.round(Math.min(most, Math.max(margin, floor)));
  }
  return view.context_m ?? null;
}

/** Margin round a search ring that has records within it, as a share of the ring's width. */
export const RING_MARGIN = 0.08;

/**
 * The frame of a map fitted to one of its layers (F1–F14, G4, H3 …: the search ring; A1: the
 * state), [west, south, east, north]:
 * - records found within the search ring: the ring with a small margin (the ring is the story);
 * - none within it but a nearest record known: the ring and that record, with a small margin,
 *   so the map is just wide enough to show where the nearest one is (never past ``context_m``);
 * - otherwise (no search, or nothing found at all): the layer plus the figure's ``context_m``.
 */
export function layerFrameBounds(
  view: { context_m?: number | null },
  target: [number, number, number, number],
  found: { recordsWithin?: boolean; nearestRecord?: [number, number] }
): [number, number, number, number] {
  const context = view.context_m ?? null;
  const metres = (b: [number, number, number, number]) => {
    const lat = ((b[1] + b[3]) / 2) * (Math.PI / 180);
    return Math.max((b[2] - b[0]) * 111_320 * Math.cos(lat), (b[3] - b[1]) * 110_540);
  };
  if (found.recordsWithin && context) {
    return withContext(target, Math.min(context, Math.round(metres(target) * RING_MARGIN)));
  }
  if (found.recordsWithin === false && found.nearestRecord && context) {
    const [x, y] = found.nearestRecord;
    const reach: [number, number, number, number] = [
      Math.min(target[0], x), Math.min(target[1], y), Math.max(target[2], x), Math.max(target[3], y),
    ];
    const widest = withContext(target, context);
    const inReach = x >= widest[0] && x <= widest[2] && y >= widest[1] && y <= widest[3];
    if (inReach) return withContext(reach, Math.round(metres(reach) * RING_MARGIN));
  }
  // Searched, but nothing within reach of the frame (F1: the nearest NPL site ~7 mi away; the
  // note gives its distance): the ring is all there is to show.
  if (found.recordsWithin === false && context) return withContext(target, Math.round(metres(target) * RING_MARGIN));
  return withContext(target, context);
}

export const isNlcdLayer = (layer: MapLayer) =>
  (layer.source.kind === "epsa" && layer.source.layer_key === "landCover") || layer.source.kind === "nlcd-year";

/**
 * The class rows a legend already lists, per land-cover (NLCD) or crop (CDL) layer, kept
 * while a new lookup of the classes in view runs.
 */
export function classRowsInLegend(layers: MapLayer[], legend: LegendItem[]): Record<string, LegendItem[]> {
  const nlcd = new Map(NLCD_CLASSES.map((c) => [c.label, c.color]));
  const nlcdRows = legend.filter((r) => nlcd.get(r.label) === r.color.toUpperCase());
  const cdlRows = legend.filter(isCdlRow);
  const found: Record<string, LegendItem[]> = {};
  for (const layer of layers) {
    if (!layer.visible) continue;
    if (isNlcdLayer(layer) && nlcdRows.length) found[layer.id] = nlcdRows;
    if (isCdlLayer(layer) && cdlRows.length) found[layer.id] = cdlRows;
  }
  // Other layers that list their own classes (geologic units, hydric ratings …): with one such
  // layer on the map, its rows are the ones no other layer accounts for.
  const classLayers = layers.filter((l) => l.visible && CLASS_KINDS.has(l.source.kind));
  if (classLayers.length === 1) {
    const [layer] = classLayers;
    const others = layers.filter((l) => l !== layer);
    const owned = new Set(legendFromLayers(others).map((r) => r.label));
    const names = others.map((l) => (l.name || "Layer").slice(0, 80));
    const rows = legend.filter(
      (r) => !owned.has(r.label) && !names.some((n) => r.label.startsWith(`${n} (`)) && !nlcdRows.includes(r) && !cdlRows.includes(r)
    );
    if (rows.length) found[layer.id] = rows;
  }
  return found;
}

/** Layers whose legend rows come from the data on the map, not from the layer itself. */
const CLASS_KINDS = new Set<MapLayer["source"]["kind"]>([
  "geology", "hydric-soils", "soil-property", "site-land-cover", "slope-classes", "aquifers", "hydrography", "watershed", "wetlands", "flood-zones",
  "oil-gas-wells", "oil-gas-pipelines", "regulatory-records",
  "critical-habitat", "ecoregions", "species-ranges", "conservation-lands", "historic-resources",
]);

/** Legend rows for the NLCD classes found on the map (codes in any order). */
export function nlcdLegend(codes: number[]): LegendItem[] {
  const present = new Set(codes);
  return NLCD_CLASSES.filter((c) => present.has(c.code)).map((c) => ({ label: c.label, kind: "fill", color: c.color, fill: c.color }));
}
const KIND_ORDER: LegendItem["kind"][] = ["fill", "line", "dashed", "point"];
const KIND_LABEL: Record<LegendItem["kind"], string> = { fill: "areas", line: "lines", dashed: "lines", point: "points" };

/** Which symbol kinds a GeoJSON layer contains (areas, lines, points). */
export function geometryKinds(collection: FeatureCollection): LegendItem["kind"][] {
  const found = new Set<LegendItem["kind"]>();
  const visit = (g: Geometry | null) => {
    if (!g) return;
    if (g.type === "Polygon" || g.type === "MultiPolygon") found.add("fill");
    else if (g.type === "LineString" || g.type === "MultiLineString") found.add("line");
    else if (g.type === "Point" || g.type === "MultiPoint") found.add("point");
    else if (g.type === "GeometryCollection") g.geometries.forEach(visit);
  };
  for (const f of collection.features) visit(f.geometry as Geometry | null);
  return KIND_ORDER.filter((k) => found.has(k));
}

/** What a layer is assumed to contain before its data has loaded. */
function defaultKinds(layer: MapLayer): LegendItem["kind"][] {
  if (layer.source.kind === "epsa") return [];
  if (layer.source.kind === "epsa-features") return [EPSA_FEATURE_LAYERS[layer.source.layer_key ?? ""]?.kind ?? "point"];
  if (["site-structures", "epa-facilities", "water-wells", "oil-gas-wells", "regulatory-records", "historic-resources"].includes(layer.source.kind)) return ["point"];
  if (layer.source.kind === "oil-gas-pipelines") return ["line"];
  if (layer.source.kind === "streams" || layer.source.kind === "elevation-profile") return ["line"];
  return ["fill"];
}

/**
 * The legend for a map: one row per visible layer, top layer first, using the
 * same colours the map draws with. A layer holding several geometry types
 * (e.g. a KMZ with areas and points) gets a row for each.
 */
export function legendFromLayers(
  layers: MapLayer[],
  kindsByLayer: Record<string, LegendItem["kind"][]> = {},
  /** Rows a raster layer shows instead of one swatch (the NLCD classes on the map). */
  classesByLayer: Record<string, LegendItem[]> = {}
): LegendItem[] {
  const rows: LegendItem[] = [];
  for (const layer of [...layers].reverse()) {
    if (!layer.visible) continue;
    const name = (layer.name || "Layer").slice(0, 80);
    if (classesByLayer[layer.id]?.length) {
      rows.push(...classesByLayer[layer.id]);
      continue;
    }
    if (layer.source.kind === "road-labels") continue; // names on the map, no symbol to explain
    if (layer.source.kind === "historical-imagery" || layer.source.kind === "topo-map") continue; // the picture itself, named in the notes
    if (layer.source.kind === "cdl") {
      rows.push({ label: name, kind: "fill", color: "#7F7F7F", fill: "#FFD300" }); // until the crops in view are known
      continue;
    }
    if (layer.source.kind === "critical-habitat") {
      rows.push({ label: "Critical Habitat Features", kind: "fill", color: "#E00000", fill: null }); // until the species in view are known
      continue;
    }
    if (layer.source.kind === "ecoregions") {
      rows.push({ label: name, kind: "fill", color: "#0000FF", fill: "#8080FF" }); // until the ecoregions in view are known
      continue;
    }
    if (layer.source.kind === "species-ranges") {
      rows.push({ label: "Species Ranges (USFWS)", kind: "fill", color: "#C55A11", fill: "#F4B183" }); // until the species are known
      continue;
    }
    if (layer.source.kind === "conservation-lands") {
      rows.push({ label: "Conservation Easements", kind: "fill", color: "#00A2E8", fill: "#BDEBFF" });
      continue;
    }
    if (layer.source.kind === "historic-resources") {
      rows.push({ label: "Historical Properties", kind: "point", color: "#1F3A93", fill: "#1F3A93" });
      rows.push({ label: "Historical Markers", kind: "point", color: "#66CC66", fill: "#66CC66" });
      rows.push({ label: "Historical Sites", kind: "point", color: "#E00000", fill: "#E00000" });
      continue;
    }
    if (layer.source.kind === "regulatory-records") {
      rows.push(...regulatoryPlaceholderLegend(layer.source.layer_key, name)); // until the source used is known
      continue;
    }
    if (layer.source.kind === "watershed") {
      rows.push({ label: "HUC-12 Watershed (site)", kind: "fill", color: layer.color, fill: layer.fill ?? "#F5B3F0" });
      continue;
    }
    if (layer.source.kind === "wetlands") {
      rows.push({ label: layer.source.layer_key === "riverine" ? "Riverine" : name, kind: "fill", color: "#016C91", fill: "#0190BF" });
      continue;
    }
    if (layer.source.kind === "flood-zones") {
      rows.push({ label: "1% Annual Chance Flood Hazard", kind: "fill", color: "#1A8FB5", fill: "#5CC8E8" });
      continue;
    }
    if (layer.source.kind === "oil-gas-wells") {
      rows.push(...oilGasPlaceholderLegend(layer.source.layer_key === "injection" ? "injection" : "all"));
      continue;
    }
    if (layer.source.kind === "oil-gas-pipelines") {
      rows.push({ label: name, kind: "line", color: layer.color }); // until the commodities in view are known
      continue;
    }
    if (layer.source.kind === "radon-zones") {
      rows.push(...radonLegend());
      continue;
    }
    if (layer.source.kind === "hydrography") {
      rows.push({ label: "Perennial Stream / River", kind: "line", color: "#2F80ED" }); // until the classes in view are known
      rows.push({ label: "Intermittent Stream", kind: "dashed", color: "#2F80ED" });
      rows.push({ label: "Waterbody (Pond / Lake)", kind: "fill", color: "#3D7CC9", fill: "#8FBDF2" });
      continue;
    }
    if (layer.source.kind === "epsa" && layer.source.layer_key === "usgsTopo") {
      // The topographic map's own symbols, as the CIR figures list them.
      rows.push({ label: "Contour (USGS 3DEP)", kind: "line", color: "#B08A5A" });
      rows.push({ label: "Woodland", kind: "fill", color: "#C8E3BF", fill: "#C8E3BF" });
      rows.push({ label: "Road", kind: "line", color: "#9E9E9E" });
      continue;
    }
    if (layer.source.kind === "aquifers") {
      rows.push({ label: name, kind: "fill", color: "#888888", fill: "#F3C6C6" }); // until the aquifers in view are known
      continue;
    }
    if (layer.source.kind === "slope-map" && layer.source.layer_key === "tinted") {
      rows.push({ label: "Hillshade elevation tinted", kind: "fill", color: "#9E9E9E", fill: "#B5D29A" });
      continue;
    }
    if (layer.source.kind === "site-land-cover") {
      rows.push({ label: name, kind: "fill", color: "#7F7F7F", fill: "#D9C38C" }); // until the classes on the site are known
      continue;
    }
    if (layer.source.kind === "slope-map") {
      rows.push({ label: "Gentle slope", kind: "fill", color: "#BDBDBD", fill: "#FFF6B0" });
      rows.push({ label: "Moderate slope", kind: "fill", color: "#BDBDBD", fill: "#FFE000" });
      rows.push({ label: "Steep slope", kind: "fill", color: "#BDBDBD", fill: "#F07800" });
      continue;
    }
    if (layer.source.kind === "slope-classes") {
      rows.push({ label: name, kind: "fill", color: "#2ECC40", fill: "#2ECC40" }); // until the classes are known
      continue;
    }
    if (layer.source.kind === "soil-property") {
      rows.push({ label: name, kind: "fill", color: "#333333", fill: "#D7B899" }); // until the classes on the site are known
      continue;
    }
    if (layer.source.kind === "hydric-soils") {
      rows.push({ label: name, kind: "fill", color: "#333333", fill: "#73C95A" }); // until the classes on the site are known
      continue;
    }
    if (layer.source.kind === "geology") {
      rows.push({ label: name, kind: "fill", color: "#555555", fill: "#55AAFF" }); // until the units in view are known
      continue;
    }
    if (layer.source.kind === "woodland") {
      rows.push({ label: name, kind: "fill", color: layer.color, fill: layer.color });
      continue;
    }
    if (layer.source.kind === "nlcd-year") {
      rows.push({ label: name, kind: "fill", color: "#7F7F7F", fill: "#DFDFC2" }); // until the classes in view are known
      continue;
    }
    if (layer.source.kind === "epsa") {
      const swatch = REPORT_EPSA_LAYERS.find((l) => l.key === layer.source.layer_key)?.swatch;
      rows.push({ label: name, kind: swatch?.kind ?? "fill", color: swatch?.color ?? "#7F7F7F", fill: swatch?.fill ?? null });
      continue;
    }
    if (layer.source.kind === "arcgis" && layer.source.arcgis_type !== "feature") {
      rows.push({ label: name, kind: "fill", color: "#7F7F7F", fill: "#D9D9D9" }); // a picture from the service
      continue;
    }
    const kinds = kindsByLayer[layer.id]?.length ? kindsByLayer[layer.id] : defaultKinds(layer);
    for (const kind of kinds) {
      rows.push({
        label: (kinds.length > 1 ? `${name} (${KIND_LABEL[kind]})` : name).slice(0, 80),
        kind,
        color: layer.color,
        fill: kind === "fill" ? layer.fill ?? null : null,
      });
    }
  }
  return rows.slice(0, MAX_LEGEND_ROWS);
}

const sameLegend = (a: LegendItem[], b: LegendItem[]) =>
  a.length === b.length &&
  a.every((x, i) => x.label === b[i].label && x.kind === b[i].kind && x.color.toUpperCase() === b[i].color.toUpperCase() && (x.fill ?? null)?.toString().toUpperCase() === (b[i].fill ?? null)?.toString().toUpperCase());

export { sameLegend };

/** Legacy figures (no legend_auto flag) count as automatic while they still have the starting legend. */
export function isLegendAuto(figure: { legend_auto?: boolean | null; legend: LegendItem[] }): boolean {
  if (figure.legend_auto !== undefined && figure.legend_auto !== null) return figure.legend_auto;
  return figure.legend.length === 0 || (figure.legend.length === 1 && figure.legend[0].label === "Project Boundary");
}

/** Default for new figures. */
export const DEFAULT_BASEMAP: Basemap = "google-satellite";

export const BASEMAPS: { key: Basemap; label: string; style: string | null }[] = [
  { key: "google-satellite", label: "Google satellite", style: null },
  { key: "google-hybrid", label: "Google satellite + labels", style: null },
  { key: "satellite", label: "Mapbox satellite", style: "mapbox://styles/mapbox/satellite-streets-v12" },
  { key: "streets", label: "Streets", style: "mapbox://styles/mapbox/streets-v12" },
  { key: "outdoors", label: "Outdoors", style: "mapbox://styles/mapbox/outdoors-v12" },
  { key: "light", label: "Light", style: "mapbox://styles/mapbox/light-v11" },
  { key: "none", label: "None (white)", style: null },
];

export const BLANK_STYLE: mapboxgl.Style = {
  version: 8,
  glyphs: "mapbox://fonts/mapbox/{fontstack}/{range}.pbf",
  sources: {},
  layers: [],
} as mapboxgl.Style;

const MAPBOX_SATELLITE = "mapbox://styles/mapbox/satellite-streets-v12";

/** Mapbox styles only (Google needs a session; use loadBasemapStyle). */
export function basemapStyle(basemap: Basemap): string | mapboxgl.Style {
  return BASEMAPS.find((b) => b.key === basemap)?.style ?? BLANK_STYLE;
}

export interface LoadedBasemap {
  style: string | mapboxgl.Style;
  /** Set when Google imagery could not be used and Mapbox satellite is shown instead. */
  fallbackReason?: string;
}

/** Style for any basemap. Google satellite falls back to Mapbox satellite if its session can't be made. */
export async function loadBasemapStyle(basemap: Basemap): Promise<LoadedBasemap> {
  if (basemap !== "google-satellite" && basemap !== "google-hybrid") return { style: basemapStyle(basemap) };
  try {
    const { googleSatelliteStyle } = await import("./googleTiles");
    return { style: await googleSatelliteStyle(basemap === "google-hybrid" ? "hybrid" : "satellite") };
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Google imagery is unavailable";
    console.warn("Report Builder: Google satellite unavailable, using Mapbox satellite.", reason);
    return { style: MAPBOX_SATELLITE, fallbackReason: reason };
  }
}

export function newLayerId(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

/** Legend row that matches how a layer is drawn. */
export function legendItemFor(layer: MapLayer, kind: LegendItem["kind"] = "fill"): LegendItem {
  return {
    label: layer.name.slice(0, 80) || "Layer",
    kind,
    color: layer.color,
    fill: kind === "fill" ? layer.fill ?? null : null,
  };
}

// --------------------------------------------------------------------------- ArcGIS

export type ArcgisKind = "map" | "image" | "feature";

/** Work out what an ArcGIS REST URL points at. */
export function parseArcgisUrl(raw: string): { url: string; kind: ArcgisKind } | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const path = url.pathname.replace(/\/+$/, "");
  const clean = `${url.origin}${path}`;
  if (/\/(MapServer|FeatureServer)\/\d+$/i.test(path)) return { url: clean, kind: "feature" };
  if (/\/MapServer$/i.test(path)) return { url: clean, kind: "map" };
  if (/\/ImageServer$/i.test(path)) return { url: clean, kind: "image" };
  return null;
}

export function arcgisRasterTiles(url: string, kind: "map" | "image"): string {
  const params =
    "bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&transparent=true&f=image";
  return kind === "image"
    ? `${url}/exportImage?${params}&format=png`
    : `${url}/export?${params}&format=png32`;
}

/** Feature query; with no ``bounds`` the filter alone picks the features (e.g. one state). */
export function arcgisQueryUrl(url: string, bounds: [number, number, number, number] | null, where?: string | null): string {
  const params = new URLSearchParams({
    where: where?.trim() || "1=1",
    outFields: "*",
    outSR: "4326",
    f: "geojson",
    returnGeometry: "true",
    resultRecordCount: "2000",
  });
  if (bounds) {
    params.set("geometry", bounds.map((n) => n.toFixed(6)).join(","));
    params.set("geometryType", "esriGeometryEnvelope");
    params.set("inSR", "4326");
    params.set("spatialRel", "esriSpatialRelIntersects");
  } else {
    // Whole shapes such as a state: ~100 m generalisation keeps them small without visible change at that scale.
    params.set("maxAllowableOffset", "0.001");
  }
  return `${url}/query?${params.toString()}`;
}

// --------------------------------------------------------------------------- KMZ / KML

export async function kmzToGeoJSON(blob: Blob, fileName: string): Promise<FeatureCollection> {
  return (await readKmz(blob, fileName)).collection;
}

/**
 * A KMZ / KML file's map features and its folders, in one pass over the file (a whole-project
 * KMZ can be 25 MB of KML). Each feature keeps the folder it sits in (KMZ_FOLDER_PROP), so one
 * layer can show one folder.
 */
export async function readKmz(blob: Blob, fileName: string): Promise<{ collection: FeatureCollection; folders: KmzFolder[] }> {
  let kmlText: string;
  if (fileName.toLowerCase().endsWith(".kml")) {
    kmlText = await blob.text();
  } else {
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const kml =
      zip.file(/(^|\/)doc\.kml$/i)[0] ?? Object.values(zip.files).find((f) => f.name.toLowerCase().endsWith(".kml"));
    if (!kml) throw new Error("No KML file found inside the KMZ");
    kmlText = await kml.async("text");
  }
  const dom = new DOMParser().parseFromString(kmlText, "text/xml");
  if (dom.getElementsByTagName("parsererror").length) throw new Error("The KML could not be read");
  const features: Feature[] = [];
  const folders: KmzFolder[] = [];
  /** Walks a folder's children; returns how many features it holds (sub-folders included). */
  const walk = (children: Array<toGeoJSON.Folder | Feature>, path: string, names: string[]): number => {
    let count = 0;
    children.forEach((child, i) => {
      if (child.type === "folder") {
        const p = path ? `${path}.${i}` : String(i);
        const own = [...names, String(child.meta.name ?? "").trim() || "Folder"];
        const entry: KmzFolder = { path: p, names: own, count: 0 };
        const at = folders.push(entry) - 1;
        entry.count = walk(child.children as Array<toGeoJSON.Folder | Feature>, p, own);
        count += entry.count;
        if (!entry.count) folders.splice(at, 1); // only folders with map features
      } else if (child.geometry) {
        features.push({ ...child, properties: { ...child.properties, [KMZ_FOLDER_PROP]: path } });
        count++;
      }
    });
    return count;
  };
  walk(toGeoJSON.kmlWithFolders(dom).children as Array<toGeoJSON.Folder | Feature>, "", []);
  return { collection: { type: "FeatureCollection", features }, folders };
}

/** Feature property holding the index path of the KML folder a feature sits in ("1.4.0"; "" at the top). */
export const KMZ_FOLDER_PROP = "__kmzFolder";
/** ``layer_key`` of a KMZ layer that shows one folder: "folder:" + the folder's index path. */
export const KMZ_FOLDER_KEY = "folder:";

/** A KML folder with map features in it (in its sub-folders too). */
export interface KmzFolder {
  path: string;
  /** Folder names from the top, e.g. ["APPENDIX E …", "E4 National Wetlands …"]. */
  names: string[];
  count: number;
}

/** The features of one folder (and its sub-folders); all of them when ``layerKey`` names no folder. */
export function kmzFolderFeatures(collection: FeatureCollection, layerKey: string | null | undefined): FeatureCollection {
  if (!layerKey?.startsWith(KMZ_FOLDER_KEY)) return collection;
  const path = layerKey.slice(KMZ_FOLDER_KEY.length);
  const inside = (p: unknown) => typeof p === "string" && (p === path || p.startsWith(`${path}.`));
  return { type: "FeatureCollection", features: collection.features.filter((f) => inside(f.properties?.[KMZ_FOLDER_PROP])) };
}

// --------------------------------------------------------------------------- drawing

/** Mapbox ids for one report layer; everything we add starts with "rb-". */
export const sourceId = (layer: MapLayer) => `rb-${layer.id}`;

/** Bounds widened by ``metres`` on every side (to show the land around a site). */
export function withContext(
  bounds: [number, number, number, number],
  metres: number | null | undefined
): [number, number, number, number] {
  if (!metres || metres <= 0) return bounds;
  const [west, south, east, north] = bounds;
  const lat = ((south + north) / 2) * (Math.PI / 180);
  const dLat = metres / 111_320;
  const dLng = metres / (111_320 * Math.max(0.2, Math.cos(lat)));
  return [west - dLng, Math.max(-85, south - dLat), east + dLng, Math.min(85, north + dLat)];
}

export function featureBounds(collection: FeatureCollection): [number, number, number, number] | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (coords: unknown): void => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === "number" && typeof coords[1] === "number") {
      const [x, y] = coords as number[];
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      return;
    }
    coords.forEach(visit);
  };
  for (const feature of collection.features) {
    const geometry = feature.geometry as Geometry | null;
    if (!geometry) continue;
    if (geometry.type === "GeometryCollection") geometry.geometries.forEach((g) => visit("coordinates" in g ? g.coordinates : null));
    else visit(geometry.coordinates);
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

/** Style a GeoJSON layer from the report layer's colours. */
export function vectorLayers(layer: MapLayer): mapboxgl.AnyLayer[] {
  const id = sourceId(layer);
  const visibility = layer.visible ? "visible" : "none";
  const opacity = layer.opacity;
  const result: mapboxgl.AnyLayer[] = [];
  if (layer.fill) {
    result.push({
      id: `${id}-fill`,
      type: "fill",
      source: id,
      filter: ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], true, false],
      layout: { visibility },
      paint: { "fill-color": layer.fill, "fill-opacity": 0.35 * opacity },
    });
  }
  result.push(
    {
      id: `${id}-line`,
      type: "line",
      source: id,
      filter: ["match", ["geometry-type"], ["Polygon", "MultiPolygon", "LineString", "MultiLineString"], true, false],
      layout: { visibility, "line-join": "round", "line-cap": "round" },
      paint: { "line-color": layer.color, "line-width": layer.line_width, "line-opacity": opacity },
    },
    {
      id: `${id}-point`,
      type: "circle",
      source: id,
      filter: ["match", ["geometry-type"], ["Point", "MultiPoint"], true, false],
      layout: { visibility },
      paint: {
        "circle-color": layer.color,
        "circle-radius": Math.max(3, layer.line_width * 2),
        "circle-stroke-color": "#000000",
        "circle-stroke-width": 0.75,
        "circle-opacity": opacity,
        "circle-stroke-opacity": opacity,
      },
    }
  );
  return result;
}

export function rasterLayer(layer: MapLayer): mapboxgl.AnyLayer {
  return {
    id: `${sourceId(layer)}-raster`,
    type: "raster",
    source: sourceId(layer),
    layout: { visibility: layer.visible ? "visible" : "none" },
    paint: { "raster-opacity": layer.opacity },
  };
}

/** EPSA layer config, re-keyed so it can't clash with anything else on the map. */
export function epsaLayerSpec(layer: MapLayer): { source: mapboxgl.AnySourceData; layers: mapboxgl.AnyLayer[] } | null {
  const key = layer.source.layer_key ?? "";
  const config = (LAYER_CONFIGS as Record<string, { source: mapboxgl.AnySourceData; layers?: mapboxgl.AnyLayer[] }>)[key];
  if (!config?.layers?.length) return null;
  const id = sourceId(layer);
  const layers = config.layers.map((l, i) => {
    const copy = { ...(l as mapboxgl.Layer), id: `${id}-${i}`, source: id } as mapboxgl.Layer;
    copy.layout = { ...(copy.layout ?? {}), visibility: layer.visible ? "visible" : "none" };
    if (copy.type === "raster") copy.paint = { ...(copy.paint ?? {}), "raster-opacity": layer.opacity };
    delete copy.minzoom;
    return copy as mapboxgl.AnyLayer;
  });
  return { source: config.source, layers };
}

/**
 * A round distance about a fifth of the map width, in miles or feet, for the scale bar.
 * Same steps as nice_scale_length in backend appendix_page.py, so the bar on the
 * page matches the one in the PDF.
 */
export function niceScaleLength(mapWidthM: number): { metres: number; label: string } {
  const MILE_M = 1609.344;
  const targetMi = mapWidthM / MILE_M / 5;
  if (targetMi >= 0.1) {
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000];
    const miles = Math.max(...steps.filter((s) => s <= targetMi), steps[0]);
    return { metres: miles * MILE_M, label: `${miles} mi` };
  }
  const targetFt = targetMi * 5280;
  const stepsFt = [50, 100, 200, 250, 500];
  const feet = Math.max(...stepsFt.filter((s) => s <= targetFt), stepsFt[0]);
  return { metres: feet * 0.3048, label: `${feet} ft` };
}

/** Distance across the middle of the map in metres (for the scale bar). */
export function mapWidthMetres(map: mapboxgl.Map): number | null {
  const canvas = map.getCanvas();
  const h = canvas.clientHeight / 2;
  const left = map.unproject([0, h]);
  const right = map.unproject([canvas.clientWidth, h]);
  const width = left.distanceTo(right);
  return Number.isFinite(width) && width > 0 ? width : null;
}
