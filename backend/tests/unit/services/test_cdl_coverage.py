"""Cropland WMS GeoTIFF palette indexes become CDL class acres inside the AOI."""

from io import BytesIO

import numpy as np
import rasterio
from rasterio.transform import from_origin

from app.services.cdl_coverage import class_acres_from_geotiff, class_code_for_color


def _paletted_geotiff() -> bytes:
    # 4 x 4 pixels of 10 m in EPSG:5070. Left half is corn palette index 1,
    # right half is wetland palette index 18, with nodata on one pixel.
    data = np.array(
        [
            [1, 1, 18, 18],
            [1, 1, 18, 18],
            [1, 1, 18, 0],
            [1, 1, 18, 18],
        ],
        dtype=np.uint8,
    )
    profile = {
        "driver": "GTiff",
        "height": 4,
        "width": 4,
        "count": 1,
        "dtype": "uint8",
        "crs": "EPSG:5070",
        "transform": from_origin(1716900, 1999800, 10, 10),
        "nodata": 0,
        "photometric": "palette",
    }
    buffer = BytesIO()
    with rasterio.open(buffer, "w", **profile) as dst:
        dst.write_colormap(
            1,
            {
                0: (255, 255, 255, 0),
                1: (255, 211, 0, 255),
                18: (124, 175, 175, 255),
            },
        )
        dst.write(data, 1)
    return buffer.getvalue()


def test_legend_colors_map_to_cdl_groups():
    assert class_code_for_color((255, 211, 0)) == 1
    assert class_code_for_color((124, 175, 175)) == 87
    assert class_code_for_color((0, 0, 0)) is None


def test_geotiff_counts_only_pixels_inside_the_aoi():
    from pyproj import Transformer

    transformer = Transformer.from_crs(5070, 4326, always_xy=True)
    west, south = transformer.transform(1716900, 1999760)
    east, north = transformer.transform(1716940, 1999800)
    aoi = {
        "type": "Polygon",
        "coordinates": [[
            [west, south],
            [east, south],
            [east, north],
            [west, north],
            [west, south],
        ]],
    }
    rows = dict(class_acres_from_geotiff(_paletted_geotiff(), aoi))
    assert 1 in rows
    assert 87 in rows
    assert rows[1] > 0
    assert rows[87] > 0
    assert 18 not in rows
