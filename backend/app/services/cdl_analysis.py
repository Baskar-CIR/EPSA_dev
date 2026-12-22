"""USDA NASS Cropland Data Layer class names, colors, and report summary."""

import json
import math
from typing import Any, Dict, List, Sequence, Tuple

import httpx
from shapely.geometry import shape

CDL_YEAR = 2025
CDL_SERVICE = "https://pdi.scinet.usda.gov/image/rest/services/CDL_WM/ImageServer"
# Service pixels are 30 Web Mercator meters. Ground area uses the latitude scale.
CDL_PIXEL_MERCATOR_M = 30.0
SQM_PER_ACRE = 4046.8564224

# Same groups as frontend/src/components/report-builder/cdl.ts.
CDL_GROUPS: List[Tuple[Tuple[int, ...], str, str]] = [
    ((1, 225, 226, 237, 241), "Corn", "#FFD300"),
    ((2, 232), "Cotton", "#FF2626"),
    ((3,), "Rice", "#00A8E4"),
    ((4, 234, 235), "Sorghum", "#FF9E0B"),
    ((5, 239, 240, 254), "Soybeans", "#267000"),
    ((6,), "Sunflower", "#FFFF00"),
    ((10,), "Peanuts", "#70A500"),
    ((11, 35, 38, 44, 51, 56, 60, 224), "Other Crops", "#00AF4B"),
    ((12, 13), "Sweet Corn", "#DDA50B"),
    ((14, 57), "Mint", "#7ED3FF"),
    ((21, 233), "Barley", "#E2007C"),
    ((22, 230), "Durum Wheat", "#896254"),
    ((23,), "Spring Wheat", "#D8B56B"),
    ((24, 236, 238), "Winter Wheat", "#A57000"),
    ((25, 30, 39, 205), "Other Small Grains", "#D69EBC"),
    ((26,), "Dbl Crop WinWht/Soybeans", "#707000"),
    ((27,), "Rye", "#AC007C"),
    ((28,), "Oats", "#A05989"),
    ((29,), "Millet", "#700049"),
    ((31, 34), "Canola", "#D1FF00"),
    ((32,), "Flaxseed", "#7E99FF"),
    ((33,), "Safflower", "#D6D600"),
    ((36,), "Alfalfa", "#FFA5E2"),
    ((37,), "Other Hay/Non Alfalfa", "#A5F28C"),
    ((41,), "Sugarbeets", "#A800E4"),
    ((42,), "Dry Beans", "#A50000"),
    ((43, 46), "Potatoes", "#702600"),
    ((45,), "Sugarcane", "#B17EFF"),
    ((47, 48, 50, 55, 206, 207, 208, 209, 213, 214, 216, 219, 221, 222, 227, 229, 231, 243, 244, 245, 246, 247, 248, 249, 250), "Misc Vegs & Fruits", "#FF6666"),
    ((49,), "Onions", "#FFCC66"),
    ((52,), "Lentils", "#00DDAF"),
    ((53,), "Peas", "#54FF00"),
    ((54,), "Tomatoes", "#F2A377"),
    ((58,), "Clover/Wildflowers", "#E8BFFF"),
    ((59,), "Sod/Grass Seed", "#AFFFDD"),
    ((61,), "Fallow/Idle Cropland", "#BFBF77"),
    ((63, 141, 142, 143), "Forest", "#93CC93"),
    ((64, 152), "Shrubland", "#C6D69E"),
    ((65, 131), "Barren", "#CCBFA3"),
    ((66,), "Cherries", "#FF00FF"),
    ((67, 210, 218, 220, 223), "Peaches", "#FF8EAA"),
    ((68,), "Apples", "#BA004F"),
    ((69,), "Grapes", "#704489"),
    ((70,), "Christmas Trees", "#007777"),
    ((71, 77, 217), "Other Tree Crops", "#B19A70"),
    ((72,), "Citrus", "#FFFF7E"),
    ((74,), "Pecans", "#B5705B"),
    ((75,), "Almonds", "#00A582"),
    ((76,), "Walnuts", "#E9D6AF"),
    ((81,), "Clouds/No Data", "#F2F2F2"),
    ((82, 121, 122, 123, 124), "Developed", "#9A9A9A"),
    ((83, 111), "Open Water", "#4B70A3"),
    ((87, 190, 195), "Wetlands", "#7EB1B1"),
    ((88, 176), "Grass/Pasture", "#E8FFBF"),
    ((92,), "Aquaculture", "#00FFFF"),
    ((112,), "Perennial Ice/Snow", "#D3E2F9"),
    ((204,), "Pistachios", "#00FF8C"),
    ((211,), "Olives", "#334933"),
    ((212,), "Oranges", "#E47026"),
    ((215,), "Avocados", "#66994C"),
    ((228,), "Dbl Crop Triticale/Corn", "#FFD200"),
    ((242,), "Blueberries", "#000099"),
]

CROPLAND_LEGEND_ITEMS = [
    {"color": "#FFD300", "label": "Corn"},
    {"color": "#FF2626", "label": "Cotton"},
    {"color": "#00A8E4", "label": "Rice"},
    {"color": "#FF9E0B", "label": "Sorghum"},
    {"color": "#267000", "label": "Soybeans"},
    {"color": "#A5F28C", "label": "Other Hay/Non Alfalfa"},
    {"color": "#A57000", "label": "Winter Wheat"},
    {"color": "#D8B56B", "label": "Spring Wheat"},
    {"color": "#00AF4B", "label": "Other Crops"},
    {"color": "#BFBF77", "label": "Fallow/Idle Cropland"},
]

_CODE_TO_GROUP: Dict[int, Tuple[str, str, int]] = {}
for _codes, _label, _color in CDL_GROUPS:
    for _code in _codes:
        _CODE_TO_GROUP[_code] = (_label, _color, _codes[0])


def _clockwise(coords: Sequence[Sequence[float]]) -> bool:
    area = 0.0
    for i, point in enumerate(coords):
        nxt = coords[(i + 1) % len(coords)]
        area += point[0] * nxt[1] - nxt[0] * point[1]
    return area < 0


def esri_polygon(geojson_geom: Dict[str, Any]) -> Dict[str, Any]:
    """GeoJSON polygon as an ArcGIS polygon. Exteriors are clockwise."""
    geom = shape(geojson_geom)
    polygons = [geom] if geom.geom_type == "Polygon" else list(geom.geoms)
    rings: List[List[List[float]]] = []
    for poly in polygons:
        exterior = list(poly.exterior.coords)
        if not _clockwise(exterior):
            exterior = list(reversed(exterior))
        rings.append([[float(x), float(y)] for x, y in exterior])
        for hole in poly.interiors:
            interior = list(hole.coords)
            if _clockwise(interior):
                interior = list(reversed(interior))
            rings.append([[float(x), float(y)] for x, y in interior])
    return {"rings": rings, "spatialReference": {"wkid": 4326}}


def acres_per_pixel(latitude: float) -> float:
    scale = math.cos(math.radians(latitude))
    return (CDL_PIXEL_MERCATOR_M * scale) ** 2 / SQM_PER_ACRE


def histogram_pairs(histogram: Dict[str, Any]) -> List[Tuple[int, int]]:
    counts = histogram.get("counts") or []
    size = len(counts)
    if not size:
        return []
    min_v = float(histogram.get("min", -0.5))
    max_v = float(histogram.get("max", size - 0.5))
    step = (max_v - min_v) / size
    return [(int(round(min_v + (index + 0.5) * step)), int(count)) for index, count in enumerate(counts)]


def classes_from_counts(
    pairs: Sequence[Tuple[int, int]],
    pixel_acres: float,
) -> Tuple[List[Dict[str, Any]], float]:
    """Roll pixel counts up to crop names and acres, largest first."""
    return classes_from_acres([(code, count * pixel_acres) for code, count in pairs])


def classes_from_acres(
    pairs: Sequence[Tuple[int, float]],
) -> Tuple[List[Dict[str, Any]], float]:
    """Roll class acres up to crop names, largest first. No geometries."""
    buckets: Dict[str, Dict[str, Any]] = {}
    for code, acres in pairs:
        if acres <= 0 or code <= 0:
            continue
        label, color, primary = _CODE_TO_GROUP.get(code, (f"Class {code}", "#808080", code))
        bucket = buckets.setdefault(
            label,
            {"class_code": primary, "class_name": label, "color": color, "acres": 0.0},
        )
        bucket["acres"] += acres
    rows = [row for row in buckets.values() if row["acres"] > 0]
    total = sum(row["acres"] for row in rows)
    for row in rows:
        row["acres"] = round(row["acres"], 2)
        row["percentage"] = round((row["acres"] / total * 100.0) if total else 0.0, 1)
    rows.sort(key=lambda row: row["acres"], reverse=True)
    return rows, round(total, 2)


def classes_from_code_acres(
    rows: Sequence[Tuple[int, float, Any]],
) -> Tuple[List[Dict[str, Any]], float, List[Dict[str, Any]]]:
    """Roll PostGIS class acres into crop names and union each crop's shapes."""
    from shapely.geometry import mapping, shape
    from shapely.ops import unary_union

    buckets: Dict[str, Dict[str, Any]] = {}
    for code, acres, geometry in rows:
        if code <= 0 or acres <= 0:
            continue
        label, color, primary = _CODE_TO_GROUP.get(code, (f"Class {code}", "#808080", code))
        bucket = buckets.setdefault(
            label,
            {"class_code": primary, "class_name": label, "color": color, "acres": 0.0, "geoms": []},
        )
        bucket["acres"] += acres
        if geometry:
            try:
                geom = shape(geometry) if isinstance(geometry, dict) else shape(json.loads(geometry))
            except Exception:
                geom = None
            if geom is not None and not geom.is_empty:
                bucket["geoms"].append(geom)

    classes: List[Dict[str, Any]] = []
    features: List[Dict[str, Any]] = []
    total = sum(bucket["acres"] for bucket in buckets.values())
    for bucket in buckets.values():
        acres = round(bucket["acres"], 2)
        if acres <= 0:
            continue
        percentage = round((bucket["acres"] / total * 100.0) if total else 0.0, 1)
        classes.append(
            {
                "class_code": bucket["class_code"],
                "class_name": bucket["class_name"],
                "acres": acres,
                "percentage": percentage,
                "color": bucket["color"],
            }
        )
        if bucket["geoms"]:
            merged = unary_union(bucket["geoms"])
            if not merged.is_empty:
                features.append(
                    {
                        "type": "Feature",
                        "geometry": mapping(merged),
                        "properties": {
                            "class_code": bucket["class_code"],
                            "class_name": bucket["class_name"],
                            "acres": acres,
                            "percentage": percentage,
                            "fillColor": bucket["color"],
                            "fillOpacity": 0.85,
                        },
                    }
                )
    classes.sort(key=lambda row: row["acres"], reverse=True)
    features.sort(key=lambda feature: feature["properties"]["acres"], reverse=True)
    return classes, round(total, 2), features


def cropland_summary(classes: List[Dict[str, Any]], total_acres: float) -> str:
    if not classes or total_acres <= 0:
        return (
            "Based on the USDA NASS Cropland Data Layer (2025), EPSA found no classified "
            "cropland pixels intersecting the project boundary."
        )
    top = classes[0]
    others = classes[1:3]
    extra = ""
    if others:
        extra = " Other notable classes include " + ", ".join(
            f"{row['class_name']} ({row['percentage']:.1f}%)" for row in others
        ) + "."
    return (
        f"Based on the USDA NASS Cropland Data Layer (2025), the dominant class within "
        f"the project boundary is {top['class_name']} ({top['percentage']:.1f}%, {top['acres']:.2f} acres).{extra} "
        f"The figure shows the Cropland Data Layer for the project area."
    )


async def fetch_cdl_histogram(esri_geom: Dict[str, Any], year: int = CDL_YEAR) -> Dict[str, Any]:
    async with httpx.AsyncClient(timeout=60.0) as client:
        response = await client.post(
            f"{CDL_SERVICE}/computeHistograms",
            data={
                "geometry": json.dumps(esri_geom),
                "geometryType": "esriGeometryPolygon",
                "mosaicRule": json.dumps({"where": f"Year={year}"}),
                "f": "json",
            },
        )
    response.raise_for_status()
    payload = response.json()
    histograms = payload.get("histograms") or []
    if not histograms:
        raise ValueError(payload.get("error", {}).get("message") or "CDL histogram was empty")
    return histograms[0]
