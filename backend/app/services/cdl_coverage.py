"""Count CDL cropland classes inside a project boundary from the GeoServer raster."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from pyproj import Transformer
from rasterio.io import MemoryFile
from rasterio.mask import mask
from rasterio.warp import transform_geom
from shapely.geometry import shape

from app.services.cdl_analysis import CDL_GROUPS
from app.services.geoserver_service import geoserver_service

CROPLAND_LAYER = "epsa:Cropland_10m_2025_US_F"
# Unstyled GetMap returns an RGBA picture. The cropland style returns the
# legend palette indexes that can be mapped back to CDL class colors.
CROPLAND_STYLE = "epsa:us cropland data"
CDL_PIXEL_M = 10.0
SQM_PER_ACRE_FACTOR = 0.000247105
MAX_COVERAGE_DIM = 2048
NODATA_INDEX = 0
# GeoServer legend colors are within a few RGB units of the CDL class colors.
MAX_COLOR_DISTANCE = 8.0


def _hex_rgb(color: str) -> Tuple[int, int, int]:
    value = color.lstrip("#")
    return int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16)


_GROUP_COLORS: List[Tuple[int, Tuple[int, int, int]]] = [
    (codes[0], _hex_rgb(color)) for codes, _label, color in CDL_GROUPS
]


def _aoi_bounds_5070(aoi_geojson: Dict[str, Any]) -> Tuple[float, float, float, float]:
    geom = shape(aoi_geojson)
    transformer = Transformer.from_crs(4326, 5070, always_xy=True)
    xs: List[float] = []
    ys: List[float] = []
    minx, miny, maxx, maxy = geom.bounds
    for lon, lat in ((minx, miny), (minx, maxy), (maxx, miny), (maxx, maxy)):
        x, y = transformer.transform(lon, lat)
        xs.append(x)
        ys.append(y)
    pad = CDL_PIXEL_M
    return min(xs) - pad, min(ys) - pad, max(xs) + pad, max(ys) + pad


def _coverage_size(minx: float, miny: float, maxx: float, maxy: float) -> Tuple[int, int]:
    width = max(1, math.ceil((maxx - minx) / CDL_PIXEL_M))
    height = max(1, math.ceil((maxy - miny) / CDL_PIXEL_M))
    scale = max(width / MAX_COVERAGE_DIM, height / MAX_COVERAGE_DIM, 1.0)
    return max(1, math.ceil(width / scale)), max(1, math.ceil(height / scale))


def class_code_for_color(rgb: Tuple[int, int, int]) -> Optional[int]:
    """Return the CDL group code whose color is closest to ``rgb``."""
    best_code = None
    best_distance = None
    for code, color in _GROUP_COLORS:
        distance = math.sqrt(sum((left - right) ** 2 for left, right in zip(rgb, color)))
        if best_distance is None or distance < best_distance:
            best_code = code
            best_distance = distance
    if best_distance is None or best_distance > MAX_COLOR_DISTANCE:
        return None
    return best_code


def _palette_codes(src) -> Dict[int, int]:
    colormap = src.colormap(1)
    mapped: Dict[int, int] = {}
    for index, rgba in colormap.items():
        if int(index) == NODATA_INDEX or int(rgba[3]) == 0:
            continue
        code = class_code_for_color((int(rgba[0]), int(rgba[1]), int(rgba[2])))
        if code is not None:
            mapped[int(index)] = code
    return mapped


def class_acres_from_geotiff(content: bytes, aoi_geojson: Dict[str, Any]) -> List[Tuple[int, float]]:
    """Return CDL class acres for pixels of ``content`` inside the AOI."""
    with MemoryFile(content) as memory:
        with memory.open() as src:
            if src.crs and src.crs.is_geographic:
                # Degree pixels are not equal-area. The request asks for EPSG:5070.
                raise ValueError("Cropland coverage was not returned in a projected CRS")
            geom = transform_geom("EPSG:4326", src.crs or "EPSG:5070", aoi_geojson)
            paletted = src.count == 1 and src.colorinterp[0].name == "palette"
            if src.count == 1:
                nodata = NODATA_INDEX if paletted else (src.nodata if src.nodata is not None else 0)
                clipped, transform = mask(src, [geom], crop=True, filled=True, nodata=nodata)
                band = clipped[0]
                alpha = None
                palette_codes = _palette_codes(src) if paletted else None
            elif src.count >= 3:
                clipped, transform = mask(src, [geom], crop=True, filled=True, nodata=0)
                band = None
                alpha = clipped[3] if src.count >= 4 else None
                palette_codes = None
            else:
                raise ValueError("Cropland coverage must be a class raster or an RGB image")
            pixel_sqm = abs(float(transform.a) * float(transform.e))
            if pixel_sqm <= 0:
                return []

            acres_by_code: Dict[int, float] = {}
            if band is not None:
                values, counts = np.unique(band, return_counts=True)
                for value, count in zip(values.tolist(), counts.tolist()):
                    pixel = int(value)
                    if count <= 0 or pixel == NODATA_INDEX:
                        continue
                    if palette_codes is not None:
                        code = palette_codes.get(pixel)
                        if code is None:
                            raise ValueError(f"Cropland palette index {pixel} has no CDL class color")
                    else:
                        code = pixel if pixel > 0 else None
                    if code is None:
                        continue
                    acres_by_code[code] = acres_by_code.get(code, 0.0) + count * pixel_sqm * SQM_PER_ACRE_FACTOR
            else:
                pixels = np.stack([clipped[0], clipped[1], clipped[2]], axis=-1).reshape(-1, 3)
                visible = np.ones(pixels.shape[0], dtype=bool) if alpha is None else alpha.reshape(-1) > 0
                colors, counts = np.unique(pixels[visible], axis=0, return_counts=True)
                for color, count in zip(colors.tolist(), counts.tolist()):
                    rgb = (int(color[0]), int(color[1]), int(color[2]))
                    if count <= 0 or rgb == (0, 0, 0):
                        continue
                    code = class_code_for_color(rgb)
                    if code is None:
                        raise ValueError(f"Cropland pixel color {rgb} has no CDL class")
                    acres_by_code[code] = acres_by_code.get(code, 0.0) + count * pixel_sqm * SQM_PER_ACRE_FACTOR
            return sorted(acres_by_code.items(), key=lambda item: item[1], reverse=True)
    return []


def cropland_acres_from_geoserver(aoi_geojson: Dict[str, Any]) -> List[Tuple[int, float]]:
    """Fetch the cropland raster for the AOI and return class acres."""
    minx, miny, maxx, maxy = _aoi_bounds_5070(aoi_geojson)
    width, height = _coverage_size(minx, miny, maxx, maxy)
    params = {
        "service": "WMS",
        "version": "1.1.1",
        "request": "GetMap",
        "layers": CROPLAND_LAYER,
        "styles": CROPLAND_STYLE,
        "srs": "EPSG:5070",
        "bbox": f"{minx},{miny},{maxx},{maxy}",
        "width": str(width),
        "height": str(height),
        "format": "image/geotiff",
    }
    response = geoserver_service.get_sync("epsa", "wms", params)
    response.raise_for_status()
    content_type = response.headers.get("content-type", "")
    if "tiff" not in content_type and not response.content.startswith((b"II", b"MM")):
        raise ValueError(f"Cropland GetMap returned {content_type or 'no content type'}")
    return class_acres_from_geotiff(response.content, aoi_geojson)
