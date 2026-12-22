"""NLCD WMS GeoTIFF palette indexes become class acres inside the AOI."""

from io import BytesIO

import numpy as np
import rasterio
from rasterio.transform import from_origin

from app.services.nlcd_coverage import NLCD_PALETTE_TO_CODE, class_acres_from_geotiff


def _paletted_geotiff() -> bytes:
    # 4 x 4 pixels of 30 m in EPSG:5070. Left half is cultivated-crop palette
    # index 13, right half is deciduous-forest index 7, with nodata on one pixel.
    data = np.array(
        [
            [13, 13, 7, 7],
            [13, 13, 7, 7],
            [13, 13, 7, 16],
            [13, 13, 7, 7],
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
        "transform": from_origin(1716900, 1999800, 30, 30),
        "nodata": 16,
        "photometric": "palette",
    }
    buffer = BytesIO()
    with rasterio.open(buffer, "w", **profile) as dst:
        dst.write_colormap(
            1,
            {
                7: (104, 171, 95, 255),
                13: (171, 108, 40, 255),
                16: (255, 255, 255, 0),
            },
        )
        dst.write(data, 1)
    return buffer.getvalue()


def test_palette_indexes_map_to_nlcd_codes():
    assert NLCD_PALETTE_TO_CODE[13] == 82
    assert NLCD_PALETTE_TO_CODE[7] == 41


def test_geotiff_counts_only_pixels_inside_the_aoi():
    from pyproj import Transformer

    transformer = Transformer.from_crs(5070, 4326, always_xy=True)
    west, south = transformer.transform(1716900, 1999680)
    east, north = transformer.transform(1717020, 1999800)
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
    assert 82 in rows
    assert 41 in rows
    assert rows[82] > 0
    assert rows[41] > 0
    assert 13 not in rows
    assert 7 not in rows
