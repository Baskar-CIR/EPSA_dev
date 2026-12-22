"""Count NLCD land-cover classes inside a project boundary from the GeoServer raster."""

from __future__ import annotations

import logging
import math
from io import BytesIO
from typing import Any, Dict, List, Tuple

import numpy as np
from pyproj import Transformer
from rasterio.io import MemoryFile
from rasterio.mask import mask
from rasterio.warp import transform_geom
from shapely.geometry import shape

from app.services.geoserver_service import geoserver_service

logger = logging.getLogger(__name__)

LAND_COVER_LAYER = "epsa:Annual_NLCD_LndCov_2025_CU_C1V2"
NLCD_PIXEL_M = 30.0
SQM_PER_ACRE_FACTOR = 0.000247105
MAX_COVERAGE_DIM = 2048
NODATA_INDEX = 16

# GeoServer stores this paletted layer as colormap indexes. GetFeatureInfo
# returns the NLCD class code, but a WMS GeoTIFF returns the palette index.
NLCD_PALETTE_TO_CODE = {
    0: 11,
    1: 12,
    2: 21,
    3: 22,
    4: 23,
    5: 24,
    6: 31,
    7: 41,
    8: 42,
    9: 43,
    10: 52,
    11: 71,
    12: 81,
    13: 82,
    14: 90,
    15: 95,
}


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
    pad = NLCD_PIXEL_M
    return min(xs) - pad, min(ys) - pad, max(xs) + pad, max(ys) + pad


def _coverage_size(minx: float, miny: float, maxx: float, maxy: float) -> Tuple[int, int]:
    width = max(1, math.ceil((maxx - minx) / NLCD_PIXEL_M))
    height = max(1, math.ceil((maxy - miny) / NLCD_PIXEL_M))
    scale = max(width / MAX_COVERAGE_DIM, height / MAX_COVERAGE_DIM, 1.0)
    return max(1, math.ceil(width / scale)), max(1, math.ceil(height / scale))


def _class_code(value: int, paletted: bool) -> int | None:
    if value == NODATA_INDEX and paletted:
        return None
    if paletted:
        return NLCD_PALETTE_TO_CODE.get(value)
    if value <= 0:
        return None
    return value


def class_acres_from_geotiff(content: bytes, aoi_geojson: Dict[str, Any]) -> List[Tuple[int, float]]:
    """Return NLCD class acres for pixels of ``content`` inside the AOI."""
    with MemoryFile(content) as memory:
        with memory.open() as src:
            if src.count != 1:
                raise ValueError("Land cover coverage must be a single-band raster")
            paletted = src.colorinterp[0].name == "palette"
            geom = transform_geom("EPSG:4326", src.crs, aoi_geojson)
            nodata = NODATA_INDEX if paletted else (src.nodata if src.nodata is not None else 0)
            clipped, transform = mask(
                src,
                [geom],
                crop=True,
                filled=True,
                nodata=nodata,
            )
            band = clipped[0]
            pixel_sqm = abs(float(transform.a) * float(transform.e))
            if src.crs and src.crs.is_geographic:
                # Degree pixels are not equal-area. The request asks for EPSG:5070.
                raise ValueError("Land cover coverage was not returned in a projected CRS")

    acres_by_code: Dict[int, float] = {}
    values, counts = np.unique(band, return_counts=True)
    for value, count in zip(values.tolist(), counts.tolist()):
        code = _class_code(int(value), paletted)
        if code is None or count <= 0 or pixel_sqm <= 0:
            continue
        acres_by_code[code] = acres_by_code.get(code, 0.0) + count * pixel_sqm * SQM_PER_ACRE_FACTOR
    return sorted(acres_by_code.items(), key=lambda item: item[1], reverse=True)


def land_cover_acres_from_geoserver(aoi_geojson: Dict[str, Any]) -> List[Tuple[int, float]]:
    """Fetch the NLCD raster for the AOI and return class acres."""
    minx, miny, maxx, maxy = _aoi_bounds_5070(aoi_geojson)
    width, height = _coverage_size(minx, miny, maxx, maxy)
    params = {
        "service": "WMS",
        "version": "1.1.1",
        "request": "GetMap",
        "layers": LAND_COVER_LAYER,
        "styles": "",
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
        raise ValueError(f"Land cover GetMap returned {content_type or 'no content type'}")
    return class_acres_from_geotiff(response.content, aoi_geojson)
