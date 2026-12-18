/**
 * USDA NASS Cropland Data Layer (CDL): crop types at 10–30 m, mapped every year.
 * Drawn from the USDA's CroplandCROS image service (the one behind
 * croplandcros.scinet.usda.gov), which allows browser access, so report maps can
 * show it and count the crops in view without going through EPSA.
 */
import type { LegendItem, MapLayer } from "@/services/reportBuilder";

/** The latest CDL year (matches the backend's CDL_YEAR). */
export const CDL_YEAR = 2025;
const SERVICE = "https://pdi.scinet.usda.gov/image/rest/services/CDL_WM/ImageServer";

/**
 * CDL classes as the service colours them, one entry per colour (several CDL codes share a
 * colour, e.g. corn and the double crops ending in corn), in CDL code order. ``crop`` marks
 * planted fields, as opposed to pasture, forest, developed land, water and so on.
 */
export const CDL_CLASSES: { codes: number[]; label: string; color: string; crop: boolean }[] = [
  { codes: [1, 225, 226, 237, 241], label: "Corn", color: "#FFD300", crop: true },
  { codes: [2, 232], label: "Cotton", color: "#FF2626", crop: true },
  { codes: [3], label: "Rice", color: "#00A8E4", crop: true },
  { codes: [4, 234, 235], label: "Sorghum", color: "#FF9E0B", crop: true },
  { codes: [5, 239, 240, 254], label: "Soybeans", color: "#267000", crop: true },
  { codes: [6], label: "Sunflower", color: "#FFFF00", crop: true },
  { codes: [10], label: "Peanuts", color: "#70A500", crop: true },
  { codes: [11, 35, 38, 44, 51, 56, 60, 224], label: "Other Crops", color: "#00AF4B", crop: true },
  { codes: [12, 13], label: "Sweet Corn", color: "#DDA50B", crop: true },
  { codes: [14, 57], label: "Mint", color: "#7ED3FF", crop: true },
  { codes: [21, 233], label: "Barley", color: "#E2007C", crop: true },
  { codes: [22, 230], label: "Durum Wheat", color: "#896254", crop: true },
  { codes: [23], label: "Spring Wheat", color: "#D8B56B", crop: true },
  { codes: [24, 236, 238], label: "Winter Wheat", color: "#A57000", crop: true },
  { codes: [25, 30, 39, 205], label: "Other Small Grains", color: "#D69EBC", crop: true },
  { codes: [26], label: "Dbl Crop WinWht/Soybeans", color: "#707000", crop: true },
  { codes: [27], label: "Rye", color: "#AC007C", crop: true },
  { codes: [28], label: "Oats", color: "#A05989", crop: true },
  { codes: [29], label: "Millet", color: "#700049", crop: true },
  { codes: [31, 34], label: "Canola", color: "#D1FF00", crop: true },
  { codes: [32], label: "Flaxseed", color: "#7E99FF", crop: true },
  { codes: [33], label: "Safflower", color: "#D6D600", crop: true },
  { codes: [36], label: "Alfalfa", color: "#FFA5E2", crop: true },
  { codes: [37], label: "Other Hay/Non Alfalfa", color: "#A5F28C", crop: true },
  { codes: [41], label: "Sugarbeets", color: "#A800E4", crop: true },
  { codes: [42], label: "Dry Beans", color: "#A50000", crop: true },
  { codes: [43, 46], label: "Potatoes", color: "#702600", crop: true },
  { codes: [45], label: "Sugarcane", color: "#B17EFF", crop: true },
  { codes: [47, 48, 50, 55, 206, 207, 208, 209, 213, 214, 216, 219, 221, 222, 227, 229, 231, 243, 244, 245, 246, 247, 248, 249, 250], label: "Misc Vegs & Fruits", color: "#FF6666", crop: true },
  { codes: [49], label: "Onions", color: "#FFCC66", crop: true },
  { codes: [52], label: "Lentils", color: "#00DDAF", crop: true },
  { codes: [53], label: "Peas", color: "#54FF00", crop: true },
  { codes: [54], label: "Tomatoes", color: "#F2A377", crop: true },
  { codes: [58], label: "Clover/Wildflowers", color: "#E8BFFF", crop: true },
  { codes: [59], label: "Sod/Grass Seed", color: "#AFFFDD", crop: true },
  { codes: [61], label: "Fallow/Idle Cropland", color: "#BFBF77", crop: false },
  { codes: [63, 141, 142, 143], label: "Forest", color: "#93CC93", crop: false },
  { codes: [64, 152], label: "Shrubland", color: "#C6D69E", crop: false },
  { codes: [65, 131], label: "Barren", color: "#CCBFA3", crop: false },
  { codes: [66], label: "Cherries", color: "#FF00FF", crop: true },
  { codes: [67, 210, 218, 220, 223], label: "Peaches", color: "#FF8EAA", crop: true },
  { codes: [68], label: "Apples", color: "#BA004F", crop: true },
  { codes: [69], label: "Grapes", color: "#704489", crop: true },
  { codes: [70], label: "Christmas Trees", color: "#007777", crop: true },
  { codes: [71, 77, 217], label: "Other Tree Crops", color: "#B19A70", crop: true },
  { codes: [72], label: "Citrus", color: "#FFFF7E", crop: true },
  { codes: [74], label: "Pecans", color: "#B5705B", crop: true },
  { codes: [75], label: "Almonds", color: "#00A582", crop: true },
  { codes: [76], label: "Walnuts", color: "#E9D6AF", crop: true },
  { codes: [81], label: "Clouds/No Data", color: "#F2F2F2", crop: false },
  { codes: [82, 121, 122, 123, 124], label: "Developed", color: "#9A9A9A", crop: false },
  { codes: [83, 111], label: "Open Water", color: "#4B70A3", crop: false },
  { codes: [87, 190, 195], label: "Wetlands", color: "#7EB1B1", crop: false },
  { codes: [88, 176], label: "Grass/Pasture", color: "#E8FFBF", crop: false },
  { codes: [92], label: "Aquaculture", color: "#00FFFF", crop: false },
  { codes: [112], label: "Perennial Ice/Snow", color: "#D3E2F9", crop: false },
  { codes: [204], label: "Pistachios", color: "#00FF8C", crop: true },
  { codes: [211], label: "Olives", color: "#334933", crop: true },
  { codes: [212], label: "Oranges", color: "#E47026", crop: true },
  { codes: [215], label: "Avocados", color: "#66994C", crop: true },
  { codes: [228], label: "Dbl Crop Triticale/Corn", color: "#FFD200", crop: true },
  { codes: [242], label: "Blueberries", color: "#000099", crop: true },
];

export const isCdlLayer = (layer: MapLayer) => layer.source.kind === "cdl";

/** The year a CDL layer shows (its ``layer_key``), the latest by default. */
export function cdlYear(layer: MapLayer): number {
  const year = Number(layer.source.layer_key);
  return Number.isInteger(year) && year >= 2008 && year <= CDL_YEAR + 5 ? year : CDL_YEAR;
}

/**
 * A picture of the CDL for a Web Mercator box, coloured by crop type. ``bbox`` is
 * "xmin,ymin,xmax,ymax" in EPSG:3857, or mapbox's {bbox-epsg-3857} placeholder for tiles.
 */
export function cdlImageUrl(year: number, bbox: string, width: number, height: number): string {
  const params = [
    `bbox=${bbox}`,
    "bboxSR=3857",
    "imageSR=3857",
    `size=${width},${height}`,
    "format=png",
    "transparent=true",
    "f=image",
    // Keep exact class colours (no blending) so pixels can be counted by colour.
    "interpolation=RSP_NearestNeighbor",
    `renderingRule=${encodeURIComponent(JSON.stringify({ rasterFunction: "croptypes" }))}`,
    `mosaicRule=${encodeURIComponent(JSON.stringify({ where: `Year=${year}` }))}`,
  ];
  return `${SERVICE}/exportImage?${params.join("&")}`;
}

/** Map tiles for a CDL layer. */
export const cdlTiles = (year: number) => cdlImageUrl(year, "{bbox-epsg-3857}", 512, 512);

/** Map popup years only: the latest published year, then the next year when it exists. */
export function croplandPopupYears(latest = CDL_YEAR): number[] {
  return [latest, latest + 1];
}

/** Crop class at a lon/lat, from the public CDL service. Null when the pixel is empty. */
export async function identifyCdl(lng: number, lat: number, year = CDL_YEAR): Promise<number | null> {
  const params = new URLSearchParams({
    geometry: JSON.stringify({ x: lng, y: lat, spatialReference: { wkid: 4326 } }),
    geometryType: "esriGeometryPoint",
    mosaicRule: JSON.stringify({ where: `Year=${year}` }),
    returnGeometry: "false",
    returnCatalogItems: "false",
    f: "json",
  });
  const response = await fetch(`${SERVICE}/identify?${params}`);
  if (!response.ok) throw new Error(`CDL identify failed: ${response.status}`);
  const data = await response.json();
  const raw = data?.value ?? data?.properties?.Values?.[0];
  const code = Number(raw);
  return Number.isFinite(code) && code > 0 ? code : null;
}

/** Crop code at one point for each year. Years with no pixel are left out. */
export async function identifyCdlYears(
  lng: number,
  lat: number,
  years = croplandPopupYears(),
): Promise<Array<{ year: number; code: number }>> {
  const rows = await Promise.all(
    years.map(async (year) => {
      try {
        const code = await identifyCdl(lng, lat, year);
        return code == null ? null : { year, code };
      } catch {
        return null;
      }
    }),
  );
  return rows.filter((row): row is { year: number; code: number } => row != null);
}

const LABELS = new Set(CDL_CLASSES.map((c) => c.label));
const COLORS = new Set(CDL_CLASSES.map((c) => c.color));
/** A legend row that came from the CDL (kept while a new lookup runs). */
export const isCdlRow = (row: LegendItem) => LABELS.has(row.label) && COLORS.has(row.color.toUpperCase());

/** Most crop rows a legend lists (with the boundary that still fits the legend box). */
const MAX_CDL_ROWS = 13;

/**
 * Legend rows for the crops in view (share by class colour, 0–1): classes covering at least
 * 0.2% of the map, the largest 13, in CDL order as CroplandCROS lists them.
 */
export function cdlLegend(sharesByColor: Map<string, number>, minShare = 0.002): LegendItem[] {
  const kept = new Set(
    [...sharesByColor.entries()]
      .filter(([, share]) => share >= minShare)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_CDL_ROWS)
      .map(([color]) => color)
  );
  return CDL_CLASSES.filter((c) => kept.has(c.color)).map((c) => ({ label: c.label, kind: "fill", color: c.color, fill: c.color }));
}

const and = (items: string[]) =>
  items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
const lower = (label: string) => (label === "Other Hay/Non Alfalfa" ? "hay" : label.toLowerCase());

/**
 * The B4 note, from the crops on the site and around it, e.g. "The site is mapped mainly as
 * grass/pasture. Nearby fields are mapped as corn, winter wheat, sorghum and cotton."
 * Shares are by class colour (0–1 of the site, or of the map outside it).
 */
export function cdlNote(site: Map<string, number>, nearby: Map<string, number>, year = CDL_YEAR): string {
  const byColor = new Map(CDL_CLASSES.map((c) => [c.color, c]));
  const ranked = (shares: Map<string, number>) =>
    [...shares.entries()]
      .filter(([color]) => byColor.has(color))
      .sort((a, b) => b[1] - a[1])
      .map(([color, share]) => ({ cls: byColor.get(color)!, share }));
  const parts: string[] = [];
  const onSite = ranked(site);
  if (onSite.length) {
    let main = onSite.filter((r) => r.share >= 0.25).slice(0, 2);
    if (!main.length) main = onSite.slice(0, 1);
    const some = onSite.filter((r) => !main.includes(r) && r.share >= 0.05).slice(0, 3);
    parts.push(
      `The site is mapped mainly as ${and(main.map((r) => lower(r.cls.label)))}` +
        (some.length ? `, with some ${and(some.map((r) => lower(r.cls.label)))}` : "") +
        "."
    );
  }
  const crops = ranked(nearby).filter((r) => r.cls.crop && r.share >= 0.01).slice(0, 4);
  if (nearby.size) {
    parts.push(crops.length ? `Nearby fields are mapped as ${and(crops.map((r) => lower(r.cls.label)))}.` : "No crop fields are mapped nearby.");
  }
  return parts.length ? `${parts.join(" ")} (USDA NASS CDL ${year})` : "";
}
