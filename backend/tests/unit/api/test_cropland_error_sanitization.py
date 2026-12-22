"""Cropland and land cover failures must not put SQL or driver text in HTTP detail."""

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

SQL_LEAK = (
    '(psycopg2.errors.UndefinedTable) relation "public.crop_land" does not exist\n'
    "LINE 14:             FROM public.crop_land t, aoi a\n"
    "[SQL: WITH aoi AS (SELECT ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(%(geom_json)s), 4326)))]"
)

PROJECT = {
    "aoiFeatures": {
        "type": "Polygon",
        "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 0]]],
    }
}


def _assert_generic_detail(exc: HTTPException, expected: str) -> None:
    assert exc.status_code == 500
    assert exc.detail == expected
    detail = str(exc.detail)
    assert "crop_land" not in detail
    assert "psycopg" not in detail.lower()
    assert "SQL" not in detail
    assert "FROM public." not in detail


def test_analyze_cropland_hides_sql_error_text():
    from app.api.v1.endpoints import environmental

    with patch.object(
        environmental.DatabaseService, "get_document", new=AsyncMock(return_value=PROJECT)
    ), patch(
        "app.services.cdl_coverage.cropland_acres_from_geoserver",
        side_effect=Exception("geoserver unavailable"),
    ), patch.object(environmental, "get_db_connection", side_effect=Exception(SQL_LEAK)):
        with pytest.raises(HTTPException) as raised:
            asyncio.run(
                environmental.analyze_cropland(
                    environmental.CroplandAnalysisRequest(project_id="p1")
                )
            )

    _assert_generic_detail(raised.value, "Cropland analysis failed")


def test_analyze_cropland_keeps_missing_project_404():
    from app.api.v1.endpoints import environmental

    with patch.object(
        environmental.DatabaseService, "get_document", new=AsyncMock(return_value=None)
    ):
        with pytest.raises(HTTPException) as raised:
            asyncio.run(
                environmental.analyze_cropland(
                    environmental.CroplandAnalysisRequest(project_id="missing")
                )
            )

    assert raised.value.status_code == 404
    assert raised.value.detail == "Project missing not found"


def test_analyze_land_cover_hides_sql_error_text():
    from app.api.v1.endpoints import environmental

    leak = SQL_LEAK.replace("crop_land", "land_cover")
    with patch.object(
        environmental.DatabaseService, "get_document", new=AsyncMock(return_value=PROJECT)
    ), patch(
        "app.services.nlcd_coverage.land_cover_acres_from_geoserver",
        side_effect=Exception("geoserver unavailable"),
    ), patch.object(environmental, "get_db_connection", side_effect=Exception(leak)):
        with pytest.raises(HTTPException) as raised:
            asyncio.run(
                environmental.analyze_land_cover(
                    environmental.LandCoverAnalysisRequest(project_id="p1")
                )
            )

    assert raised.value.status_code == 500
    assert raised.value.detail == "Land cover analysis failed"
    assert "land_cover" not in str(raised.value.detail)
    assert "psycopg" not in str(raised.value.detail).lower()


def test_analyze_land_cover_uses_geoserver_class_acres():
    from app.api.v1.endpoints import environmental

    with patch.object(
        environmental.DatabaseService, "get_document", new=AsyncMock(return_value=PROJECT)
    ), patch(
        "app.services.nlcd_coverage.land_cover_acres_from_geoserver",
        return_value=[(82, 12.4), (41, 3.1)],
    ):
        result = asyncio.run(
            environmental.analyze_land_cover(
                environmental.LandCoverAnalysisRequest(project_id="p1")
            )
        )

    payload = result.model_dump() if hasattr(result, "model_dump") else result.dict()
    by_name = {row["class_name"]: row for row in payload["classes"]}
    assert by_name["Cultivated Crops"]["acres"] == 12.4
    assert by_name["Deciduous Forest"]["acres"] == 3.1
    assert payload["features"] == []
    assert payload["total_acres"] == 15.5


def test_analyze_cropland_uses_geoserver_class_acres():
    from app.api.v1.endpoints import environmental

    with patch.object(
        environmental.DatabaseService, "get_document", new=AsyncMock(return_value=PROJECT)
    ), patch(
        "app.services.cdl_coverage.cropland_acres_from_geoserver",
        return_value=[(1, 10.4), (225, 4.6), (63, 3.1)],
    ):
        result = asyncio.run(
            environmental.analyze_cropland(
                environmental.CroplandAnalysisRequest(project_id="p1")
            )
        )

    payload = result.model_dump() if hasattr(result, "model_dump") else result.dict()
    by_name = {row["class_name"]: row for row in payload["classes"]}
    assert by_name["Corn"]["acres"] == 15.0
    assert by_name["Forest"]["acres"] == 3.1
    assert payload["features"] == []
    assert payload["total_acres"] == 18.1


def test_analyze_cropland_counts_pixels_without_class_polygons():
    from app.api.v1.endpoints import environmental

    db = MagicMock()
    db.execute.return_value.mappings.return_value.all.return_value = [
        {"class_code": 1, "acres": 10.4},
        {"class_code": 225, "acres": 4.6},
        {"class_code": 37, "acres": 4.0},
    ]
    connection = MagicMock()
    connection.__enter__.return_value = db
    connection.__exit__.return_value = False

    with patch.object(
        environmental.DatabaseService, "get_document", new=AsyncMock(return_value=PROJECT)
    ), patch(
        "app.services.cdl_coverage.cropland_acres_from_geoserver",
        side_effect=Exception("geoserver unavailable"),
    ), patch.object(environmental, "get_db_connection", return_value=connection):
        result = asyncio.run(
            environmental.analyze_cropland(
                environmental.CroplandAnalysisRequest(project_id="p1")
            )
        )

    payload = result.model_dump() if hasattr(result, "model_dump") else result.dict()
    by_name = {row["class_name"]: row for row in payload["classes"]}
    assert by_name["Corn"]["acres"] == 15.0
    assert payload["features"] == []
    executed_sql = " ".join(str(call.args[0]) for call in db.execute.call_args_list)
    assert "ST_ValueCount" in executed_sql
    assert "ST_DumpAsPolygons" not in executed_sql
    assert "t.rast && ST_SetSRID(a.geom, 0)" in executed_sql
    assert "t.rast && CASE" not in executed_sql


def test_environmental_report_stores_generic_cropland_error():
    from app.api.v1.endpoints import full_report_data as frd

    async def boom(*_args, **_kwargs):
        raise HTTPException(status_code=500, detail="Cropland analysis failed")

    async def ok(*_args, **_kwargs):
        return {"ok": True}

    names = [
        "analyze_wetlands",
        "analyze_federal_wetlands",
        "analyze_state_wetlands",
        "analyze_fema_flood_zones",
        "analyze_te_species",
        "analyze_archaeological_sites",
        "analyze_conservation_easements",
        "analyze_land_cover",
        "analyze_state_species",
        "analyze_mining",
        "analyze_oil_gas_wells",
    ]
    patches = [patch.object(frd.environmental, name, side_effect=ok) for name in names]
    patches.append(patch.object(frd.environmental, "analyze_cropland", side_effect=boom))
    for item in patches:
        item.start()
    try:
        results = asyncio.run(frd.process_environmental_analyses("p1", ["solar"]))
    finally:
        for item in patches:
            item.stop()

    assert results["cropland_analysis"]["error"] == "PROCESSING_FAILED : Cropland analysis failed"
    assert "crop_land" not in results["cropland_analysis"]["error"]
    assert "SQL" not in results["cropland_analysis"]["error"]
