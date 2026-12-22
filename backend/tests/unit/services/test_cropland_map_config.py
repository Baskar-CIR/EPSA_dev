"""Cropland report maps draw the GeoServer CDL raster instead of class polygons."""

from io import BytesIO
from unittest.mock import MagicMock, patch

from PIL import Image

from app.services import screenshot_section_config as ssc

AOI = {
    "type": "FeatureCollection",
    "features": [
        {
            "type": "Feature",
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[-98.5, 29.0], [-98.0, 29.0], [-98.0, 29.5], [-98.5, 29.5], [-98.5, 29.0]]],
            },
            "properties": {},
        }
    ],
}


def _png_bytes() -> bytes:
    image = Image.new("RGBA", (32, 32), (171, 108, 40, 255))
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _png_response():
    resp = MagicMock()
    resp.content = _png_bytes()
    resp.headers = {"content-type": "image/png"}
    resp.raise_for_status.return_value = None
    return resp


def test_cropland_map_uses_geoserver_raster_without_class_polygons():
    with patch.object(ssc.geoserver_service, "get_sync", return_value=_png_response()) as get:
        config = ssc.build_map_config(
            "environmental_due_diligence",
            "cropland",
            AOI,
            {"data": {"cropland_analysis": {"classes": [{"class_name": "Corn"}], "features": []}}},
            "t",
            "s",
        )

    params = get.call_args.args[2]
    assert params["REQUEST"] == "GetMap"
    assert params["LAYERS"] == ssc.CROPLAND_LAYER
    assert params["STYLES"] == ssc.CROPLAND_STYLE
    image_layers = [layer for layer in config["layers"] if layer.get("imageSource")]
    assert len(image_layers) == 1
    assert image_layers[0]["imageSource"]["url"].startswith("data:image/png;base64,")
    assert not [layer for layer in config["layers"] if (layer.get("data") or {}).get("features") and layer.get("paint")]


def test_land_cover_map_uses_geoserver_raster_without_class_polygons():
    with patch.object(ssc.geoserver_service, "get_sync", return_value=_png_response()) as get:
        config = ssc.build_map_config(
            "environmental_due_diligence",
            "land-cover",
            AOI,
            {"data": {"land_cover_analysis": {"classes": [{"class_name": "Cultivated Crops"}], "features": []}}},
            "t",
            "s",
        )

    params = get.call_args.args[2]
    assert params["REQUEST"] == "GetMap"
    assert params["LAYERS"] == ssc.LAND_COVER_LAYER
    assert params["STYLES"] == ssc.LAND_COVER_STYLE
    image_layers = [layer for layer in config["layers"] if layer.get("imageSource")]
    assert len(image_layers) == 1
    assert image_layers[0]["imageSource"]["url"].startswith("data:image/png;base64,")


def test_land_cover_png_is_transparent_outside_the_aoi():
    import base64

    clipped = ssc.clip_png_to_aoi(
        _png_bytes(),
        [[-98.5, 29.0], [-98.0, 29.5]],
        {
            "type": "Polygon",
            "coordinates": [[
                [-98.4, 29.1],
                [-98.1, 29.1],
                [-98.1, 29.4],
                [-98.4, 29.4],
                [-98.4, 29.1],
            ]],
        },
    )
    image = Image.open(BytesIO(clipped)).convert("RGBA")
    assert image.getpixel((0, 0))[3] == 0
    assert image.getpixel((16, 16))[3] == 255

    triangle = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "properties": {},
            "geometry": {
                "type": "Polygon",
                "coordinates": [[
                    [-98.5, 29.0],
                    [-98.0, 29.0],
                    [-98.25, 29.5],
                    [-98.5, 29.0],
                ]],
            },
        }],
    }
    with patch.object(ssc.geoserver_service, "get_sync", return_value=_png_response()):
        config = ssc.build_map_config(
            "environmental_due_diligence",
            "land-cover",
            triangle,
            {"data": {"land_cover_analysis": {"features": []}}},
            "t",
            "s",
        )
    url = next(layer["imageSource"]["url"] for layer in config["layers"] if layer.get("imageSource"))
    rendered = Image.open(BytesIO(base64.b64decode(url.split(",", 1)[1]))).convert("RGBA")
    assert rendered.getpixel((0, 0))[3] == 0


def test_cropland_map_skips_image_on_geoserver_error():
    err = MagicMock()
    err.content = b"<ServiceException/>"
    err.headers = {"content-type": "application/vnd.ogc.se_xml"}
    err.raise_for_status.return_value = None
    with patch.object(ssc.geoserver_service, "get_sync", return_value=err):
        config = ssc.build_map_config(
            "environmental_due_diligence",
            "cropland",
            AOI,
            {"data": {"cropland_analysis": {"features": []}}},
            "t",
            "s",
        )
    assert not [layer for layer in config["layers"] if layer.get("imageSource")]
