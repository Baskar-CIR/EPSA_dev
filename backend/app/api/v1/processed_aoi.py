from typing import List, Union, Dict, Any
import os
import json
import geopandas as gpd
import numpy as np
import pandas as pd
from shapely import wkb
from shapely.geometry import shape, mapping, Polygon, MultiPolygon, JOIN_STYLE
from shapely.ops import unary_union, transform
from rasterio.io import MemoryFile
from rasterio.features import shapes
from rasterio.crs import CRS as RioCRS
from pyproj import Transformer, CRS as PyprojCRS
from sqlalchemy import text
from sqlalchemy.exc import OperationalError, DatabaseError, DisconnectionError
from app.core.database import get_db
from app.services.section_data_source_resolver import section_data_source_resolver
from app.services.flood_zone_policy import excluded_flood_zone_sql
import logging
from contextlib import contextmanager
import time
import psycopg2
import concurrent.futures
import threading
from functools import lru_cache

# Set up logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Geometry optimization functions for Mapbox rendering
def optimize_geometry_for_mapbox(geom: Union[Polygon, MultiPolygon], zoom_level: int = 12, preserve_curves: bool = True) -> Union[Polygon, MultiPolygon]:
    """
    Optimize geometry for Mapbox rendering by:
    1. Reducing coordinate precision
    2. Simplifying geometry based on zoom level
    3. Validating and fixing geometry
    
    Args:
        geom: Shapely geometry to optimize
        zoom_level: Target zoom level for optimization (higher = more detail)
        preserve_curves: If True, uses minimal simplification to preserve curved boundaries
    
    Returns:
        Optimized geometry
    """
    try:
        if not geom or geom.is_empty:
            return geom
            
        # 1. Fix invalid geometries
        if not geom.is_valid:
            geom = geom.buffer(0)
            if not geom.is_valid:
                logger.warning("Could not fix invalid geometry")
                return geom
        
        # 2. Simplify based on zoom level with curve-preserving tolerances
        # Much smaller tolerances to preserve curved boundaries
        tolerance_map = {
            8: 0.00005,   # ~5.5m tolerance for low zoom
            10: 0.00002,  # ~2.2m tolerance  
            12: 0.00001,  # ~1.1m tolerance for medium zoom
            14: 0.000005, # ~0.55m tolerance
            16: 0.000002, # ~0.22m tolerance for high zoom
        }
        
        # Find closest zoom level tolerance
        tolerance = tolerance_map.get(zoom_level, 0.00001)
        if zoom_level < 8:
            tolerance = 0.0001   # Reduced from 0.002
        elif zoom_level > 16:
            tolerance = 0.000001 # Reduced from 0.000005
            
        # Only simplify if tolerance is meaningful and curves don't need to be preserved
        if preserve_curves:
            # For curved boundaries, use minimal or no simplification
            if tolerance > 0.00001:  # Only simplify with very small tolerance
                simplified = geom.simplify(tolerance * 0.1, preserve_topology=True)  # 10x smaller tolerance
            else:
                simplified = geom  # No simplification for curve preservation
        else:
            # Normal simplification for non-curved boundaries
            if tolerance > 0.000001:
                simplified = geom.simplify(tolerance, preserve_topology=True)
            else:
                simplified = geom
        
        # If simplification made it invalid or empty, use original
        if not simplified.is_valid or simplified.is_empty:
            simplified = geom
            
        # 3. Reduce coordinate precision (7-8 decimal places for curve preservation)
        if preserve_curves:
            precision_factor = 100000000  # 8 decimal places ≈ 0.01m accuracy for curves
        else:
            precision_factor = 10000000   # 7 decimal places ≈ 0.1m accuracy for regular features
        
        def round_coords(coords):
            """Round coordinates to reduce precision"""
            if isinstance(coords[0], (list, tuple)):
                return [round_coords(coord) for coord in coords]
            else:
                return [round(coord * precision_factor) / precision_factor for coord in coords]
        
        # Apply coordinate rounding
        if isinstance(simplified, Polygon):
            exterior = round_coords(list(simplified.exterior.coords))
            holes = [round_coords(list(hole.coords)) for hole in simplified.interiors]
            simplified = Polygon(exterior, holes)
        elif isinstance(simplified, MultiPolygon):
            polygons = []
            for poly in simplified.geoms:
                exterior = round_coords(list(poly.exterior.coords))
                holes = [round_coords(list(hole.coords)) for hole in poly.interiors]
                polygons.append(Polygon(exterior, holes))
            simplified = MultiPolygon(polygons)
        
        # Final validation
        if not simplified.is_valid:
            simplified = simplified.buffer(0)
            
        return simplified if simplified.is_valid else geom
        
    except Exception as e:
        logger.error(f"Error optimizing geometry: {str(e)}")
        return geom

def create_zoom_optimized_geojson(geom: Union[Polygon, MultiPolygon], properties: dict) -> dict:
    """
    Create GeoJSON feature with multiple zoom-level optimizations
    
    Args:
        geom: Shapely geometry
        properties: Feature properties
        
    Returns:
        GeoJSON feature with optimized geometry
    """
    try:
        # Check if this is a buildable area or other constraint that needs curve preservation
        constraint_type = properties.get("constraintType", "")
        preserve_curves = constraint_type in ["buildable", "exclusion"]  # Preserve curves for important boundaries
        
        # Optimize for medium zoom level (good balance)
        optimized_geom = optimize_geometry_for_mapbox(geom, zoom_level=12, preserve_curves=preserve_curves)
        
        feature = {
            "type": "Feature",
            "geometry": mapping(optimized_geom),
            "properties": properties
        }
        
        # Add zoom-specific styling hints for Mapbox
        # feature["properties"]["_mapbox_optimized"] = True
        # feature["properties"]["_geometry_simplified"] = True
        
        return feature
        
    except Exception as e:
        logger.error(f"Error creating optimized GeoJSON: {str(e)}")
        # Fallback to original geometry
        return {
            "type": "Feature", 
            "geometry": mapping(geom),
            "properties": properties
        }

def validate_and_fix_geometry(geom: Union[Polygon, MultiPolygon], min_area_sqm: float = None) -> Union[Polygon, MultiPolygon]:
    """
    Validate and fix common geometry issues that cause Mapbox rendering problems
    
    Args:
        geom: Input geometry
        min_area_sqm: Minimum area in square meters to keep polygons (default: auto-calculated)
        
    Returns:
        Fixed geometry
    """
    try:
        if not geom or geom.is_empty:
            return geom
            
        # Fix invalid geometries
        if not geom.is_valid:
            fixed = geom.buffer(0)
            if fixed.is_valid:
                geom = fixed
            else:
                logger.warning("Could not fix invalid geometry with buffer(0)")
        
        # Set appropriate minimum area threshold
        if min_area_sqm is None:
            # Default thresholds based on typical solar farm requirements
            # Solar panels typically need at least 100-500 m² for meaningful installation
            min_area_sqm = 100  # 100 square meters ≈ 0.025 acres ≈ 1,076 sq ft
        
        # Convert square meters to square degrees (approximate at equator)
        # 1 degree ≈ 111,319.5 meters at equator
        # 1 square degree ≈ (111,319.5)² square meters
        meters_per_degree = 111319.5
        sqm_per_sq_degree = meters_per_degree ** 2
        min_area_degrees = min_area_sqm / sqm_per_sq_degree
        
        removed_count = 0
        total_removed_area = 0.0
        
        if isinstance(geom, MultiPolygon):
            valid_polygons = []
            for poly in geom.geoms:
                poly_area_sqm = poly.area * sqm_per_sq_degree
                if poly.area > min_area_degrees and poly.is_valid:
                    valid_polygons.append(poly)
                else:
                    removed_count += 1
                    total_removed_area += poly_area_sqm
            
            if valid_polygons:
                if len(valid_polygons) == 1:
                    geom = valid_polygons[0]
                else:
                    geom = MultiPolygon(valid_polygons)
                    
                if removed_count > 0:
                    logger.info(f"Removed {removed_count} small polygons totaling {total_removed_area:.2f} m² (< {min_area_sqm} m² each)")
            else:
                logger.warning(f"All polygons in MultiPolygon were smaller than {min_area_sqm} m² threshold")
                
        elif isinstance(geom, Polygon):
            poly_area_sqm = geom.area * sqm_per_sq_degree
            if geom.area <= min_area_degrees:
                logger.warning(f"Single polygon area ({poly_area_sqm:.2f} m²) smaller than {min_area_sqm} m² threshold")
                
        return geom
        
    except Exception as e:
        logger.error(f"Error validating geometry: {str(e)}")
        return geom

class DatabaseConnectionError(Exception):
    """Custom exception for database connection issues"""
    pass

class DataProcessingError(Exception):
    """Custom exception for data processing issues"""
    pass

@contextmanager
def get_db_connection_with_retry(max_retries=3, retry_delay=1):
    """Context manager for database connections with retry logic."""
    db = None
    last_error = None
    
    for attempt in range(max_retries):
        try:
            db = next(get_db())
            yield db
            # Success path - connection will be closed in finally block
            break
        except (OperationalError, DatabaseError, DisconnectionError, psycopg2.OperationalError) as e:
            last_error = e
            logger.warning(f"Database connection attempt {attempt + 1}/{max_retries} failed: {str(e)}")
            
            # Clean up failed connection
            if db:
                try:
                    db.close()
                except Exception as cleanup_error:
                    logger.warning(f"Error cleaning up failed connection: {cleanup_error}")
                finally:
                    db = None
            
            # If this was the last attempt, raise the error
            if attempt == max_retries - 1:
                logger.error(f"All {max_retries} database connection attempts failed")
                raise DatabaseConnectionError(f"Database connection failed after {max_retries} attempts: {str(last_error)}")
            
            # Wait before retrying with exponential backoff
            time.sleep(retry_delay * (attempt + 1))
            
        except Exception as e:
            last_error = e
            logger.error(f"Unexpected database error on attempt {attempt + 1}: {str(e)}")
            
            # Clean up connection on unexpected error
            if db:
                try:
                    db.close()
                except Exception as cleanup_error:
                    logger.warning(f"Error cleaning up connection after unexpected error: {cleanup_error}")
                finally:
                    db = None
            raise
        finally:
            # Ensure connection is always closed after successful use or final failure
            if db and (attempt == max_retries - 1 or last_error is None):
                try:
                    db.close()
                except Exception as cleanup_error:
                    logger.warning(f"Error in final connection cleanup: {cleanup_error}")

@contextmanager
def get_db_connection():
    """Context manager for database connections."""
    db = None
    try:
        db = next(get_db())
        yield db
    except Exception as e:
        logger.error(f"Database connection error: {str(e)}")
        raise
    finally:
        if db:
            db.close()

def reproject_geoms(
    geoms: List[Union[Polygon, MultiPolygon]],
    src_crs: Union[str, int],
    dst_crs: str
) -> List[Union[Polygon, MultiPolygon]]:
    """Reproject a list of Shapely geometries via a temporary GeoSeries."""
    try:
        return list(
            gpd.GeoSeries(geoms, crs=src_crs)
               .to_crs(dst_crs)
               .values
        )
    except Exception as e:
        logger.error(f"Error reprojecting geometries: {str(e)}")
        raise

def clean_polygons(
    geoms: List[Union[Polygon, MultiPolygon]]
) -> List[Union[Polygon, MultiPolygon]]:
    """Drop non-polygons and fix invalids via a zero-width buffer."""
    cleaned: List[Union[Polygon, MultiPolygon]] = []
    for g in geoms:
        try:
            if not isinstance(g, (Polygon, MultiPolygon)):
                continue
            if not g.is_valid:
                g = g.buffer(0)
            if g.is_valid and not g.is_empty:
                cleaned.append(g)
        except Exception as e:
            logger.warning(f"Error cleaning polygon: {str(e)}")
            continue
    return cleaned

def union_geoms(
    geoms: List[Union[Polygon, MultiPolygon]],
    chunk_size: int = 50
) -> Union[Polygon, MultiPolygon]:
    """
    Union a list of polygons.
    For very large lists, you can union in batches to save memory.
    """
    try:
        if not geoms:
            raise ValueError("No geometries provided for union")
            
        if len(geoms) <= chunk_size:
            return unary_union(geoms)
            
        batches = [
            unary_union(geoms[i : i + chunk_size])
            for i in range(0, len(geoms), chunk_size)
        ]
        return unary_union(batches)
    except Exception as e:
        logger.error(f"Error in union_geoms: {str(e)}")
        raise

def calc_acreage(
    geom: Union[Polygon, MultiPolygon]
) -> float:
    """Return area in acres for a polygon or multipolygon."""
    try:
        if not geom or geom.is_empty:
            return 0.0
        # 1 acre = 4046.8564 m^2
        return geom.area / 4046.8564
    except Exception as e:
        logger.error(f"Error calculating acreage: {str(e)}")
        return 0.0

def remove_sliver_spikes(
    geom: Union[Polygon, MultiPolygon],
    eps_m: float = 0.25,
    projected_crs: str = "EPSG:5070",
) -> Union[Polygon, MultiPolygon]:
    """
    Drop zero-width spikes left behind by the exclusion difference.

    Subtracting a union of overlapping buffers leaves hairlines where two boundaries
    almost coincide: the ring runs out and doubles straight back on itself. They
    carry no area, so every area-based filter keeps them and GEOS still reports the
    polygon as valid - but the map draws the buildable outline as its own line layer,
    so each spike shows up as a stray line across the site, and Mapbox quantises the
    two arms onto the same tile coordinate, which collapses the ring and makes the
    tessellator fan one large spurious triangle across the fill.

    An opening (erode then dilate) at eps removes anything thinner than 2*eps. The
    mitre join leaves real corners sharp, so only the spike goes.
    """
    try:
        if geom is None or geom.is_empty:
            return geom

        g_proj = reproject_geoms([geom], "EPSG:4326", projected_crs)[0]
        opened = g_proj.buffer(
            -eps_m, join_style=JOIN_STYLE.mitre, mitre_limit=10.0
        ).buffer(
            eps_m, join_style=JOIN_STYLE.mitre, mitre_limit=10.0
        )

        if opened.is_empty or not opened.is_valid:
            logger.warning("Spike removal produced an unusable geometry; keeping the original")
            return geom

        return reproject_geoms([opened], projected_crs, "EPSG:4326")[0]
    except Exception as e:
        logger.warning(f"Spike removal skipped: {str(e)}")
        return geom

def clip_project_wetlands(boundary_wkb_hex: str, country_code: str = "US") -> Dict[str, Any]:
    """
    Clip wetlands against an AOI provided as WKB hex,
    then clean each clipped polygon via clean_polygons,
    and return a GeoJSON FeatureCollection.

    Note: the wetland table uses SRID 4326 (WGS84)
    
    Raises:
        DatabaseConnectionError: If database connection fails after retries
        DataProcessingError: If data processing fails
    """
    wetland_table = section_data_source_resolver.get_table_sync(
        country_code, "constraint_map_analysis", "wetland"
    )
    sql = text(f"""
    WITH aoi AS (
      SELECT ST_SetSRID(ST_GeomFromWKB(decode(:wkb, 'hex')), 4326) AS geom
    )
    SELECT jsonb_build_object(
      'type', 'FeatureCollection',
      'features', COALESCE(jsonb_agg(
        jsonb_build_object(
          'type', 'Feature',
          'geometry', ST_AsGeoJSON(
            ST_Force2D(
              ST_ForcePolygonCCW(
                ST_ReducePrecision(
                  ST_Intersection(w.wkb_geometry, aoi.geom),
                  0.000001
                )
              )
            )
          )::jsonb,
          'properties', to_jsonb(w) - 'wkb_geometry'
        )
      ), '[]'::jsonb)
    )
    FROM {wetland_table} w, aoi
    WHERE ST_Intersects(w.wkb_geometry, aoi.geom);
    """)
    
    try:
        with get_db_connection_with_retry() as conn:
            logger.info("Executing wetland clipping query")
            geojson = conn.execute(sql, {"wkb": boundary_wkb_hex}).scalar()
            logger.info(f"Wetland query completed, got {len(geojson.get('features', [])) if geojson else 0} features")

        # Ensure we have a FeatureCollection
        fc = geojson or {"type": "FeatureCollection", "features": []}

        # Clean & validate each feature's geometry
        validated = []
        for feat in fc["features"]:
            try:
                original = shape(feat["geometry"])
                cleaned_list = clean_polygons([original])
                if not cleaned_list:
                    continue
                # replace with the cleaned geometry
                feat["geometry"] = mapping(cleaned_list[0])
                validated.append(feat)
            except Exception as e:
                logger.warning(f"Error processing wetland feature: {str(e)}")
                continue

        logger.info(f"Successfully processed {len(validated)} wetland features")
        return {"type": "FeatureCollection", "features": validated}
        
    except DatabaseConnectionError:
        logger.error("Database connection failed for wetland clipping")
        raise
    except Exception as e:
        logger.error(f"Error in clip_project_wetlands: {str(e)}")
        raise DataProcessingError(f"Failed to process wetland data: {str(e)}")

def clip_project_federal_wetlands(boundary_wkb_hex: str, country_code: str = "US") -> Dict[str, Any]:
    """
    Clip the floodland layer against an AOI provided as WKB hex,
    filter out Zone X areas (minimal flood hazard) and Zone D areas (unknown risk),
    as these should not be treated as development constraints.
    Attach a reference_code to each feature, clean invalid geometries,
    and return a GeoJSON FeatureCollection.

    Note: the wetland table uses SRID 4326 (WGS84)
    
    Raises:
        DatabaseConnectionError: If database connection fails after retries
        DataProcessingError: If data processing fails
    """
    wetland_table = section_data_source_resolver.get_table_sync(
        country_code, "constraint_map_analysis", "wetland"
    )
    sql = text(f"""
    WITH aoi AS (
      SELECT ST_SetSRID(ST_GeomFromWKB(decode(:wkb, 'hex')), 4326) AS geom
    )
    SELECT jsonb_build_object(
      'type', 'FeatureCollection',
      'features', COALESCE(jsonb_agg(
        jsonb_build_object(
          'type', 'Feature',
          'geometry', ST_AsGeoJSON(
            ST_Force2D(
              ST_ForcePolygonCCW(
                ST_ReducePrecision(
                  ST_Intersection(fw.wkb_geometry, aoi.geom),
                  0.000001
                )
              )
            )
          )::jsonb,
          'properties', to_jsonb(fw) - 'wkb_geometry' || jsonb_build_object('wetlandType', 'federal')
        )
      ), '[]'::jsonb)
    )
    FROM {wetland_table} fw, aoi
    WHERE ST_Intersects(fw.wkb_geometry, aoi.geom);
    """)
    
    try:
        with get_db_connection_with_retry() as conn:
            logger.info("Executing federal wetland clipping query")
            geojson = conn.execute(sql, {"wkb": boundary_wkb_hex}).scalar()
            logger.info(f"Federal wetland query completed, got {len(geojson.get('features', [])) if geojson else 0} features")

        # Ensure we have a FeatureCollection
        fc = geojson or {"type": "FeatureCollection", "features": []}

        # Clean & validate each feature's geometry
        validated = []
        for feat in fc["features"]:
            try:
                original = shape(feat["geometry"])
                cleaned_list = clean_polygons([original])
                if not cleaned_list:
                    continue
                # replace with the cleaned geometry
                feat["geometry"] = mapping(cleaned_list[0])
                validated.append(feat)
            except Exception as e:
                logger.warning(f"Error processing federal wetland feature: {str(e)}")
                continue

        logger.info(f"Successfully processed {len(validated)} federal wetland features")
        return {"type": "FeatureCollection", "features": validated}
        
    except DatabaseConnectionError:
        logger.error("Database connection failed for federal wetland clipping")
        raise
    except Exception as e:
        logger.error(f"Error in clip_project_federal_wetlands: {str(e)}")
        raise DataProcessingError(f"Failed to process federal wetland data: {str(e)}")

def clip_project_local_wetlands(boundary_wkb_hex: str, country_code: str = "US") -> Dict[str, Any]:
    """
    Clip local/state wetlands against an AOI provided as WKB hex,
    then clean each clipped polygon via clean_polygons,
    and return a GeoJSON FeatureCollection.
    
    Note: state_wetlands table uses SRID 4326 (WGS84)
    
    Raises:
        DatabaseConnectionError: If database connection fails after retries
        DataProcessingError: If data processing fails
    """
    
    # Using optimized query that fixes coordinate system issue and improves performance
    state_wetlands_table = section_data_source_resolver.get_table_sync(
        country_code, "constraint_map_analysis", "state_wetlands"
    )
    
    try:
        with get_db_connection_with_retry() as conn:
            # Go directly to the working approach (CRS fix) with optimizations
            logger.info("Executing optimized local wetland clipping query")
            
            # Optimized query that leverages GiST index for fast spatial filtering
            sql_optimized = text(f"""
            WITH aoi AS (
              SELECT ST_SetSRID(ST_GeomFromWKB(decode(:wkb, 'hex')), 4326) AS geom
            )
            SELECT jsonb_build_object(
              'type', 'FeatureCollection',
              'features', COALESCE(jsonb_agg(
                jsonb_build_object(
                  'type', 'Feature',
                  'geometry', ST_AsGeoJSON(
                    ST_Force2D(
                      ST_ForcePolygonCCW(
                        ST_ReducePrecision(
                          ST_Intersection(lw.geometry, aoi.geom),
                          0.000001
                        )
                      )
                    )
                  )::jsonb,
                  'properties', jsonb_build_object(
                    'id', lw.id,
                    'wetland_code', lw.wetland_code,
                    'wetland_type', lw.wetland_type,
                    'state', lw.state,
                    'updated_at', lw.updated_at,
                    'wetlandType', 'local',
                    'source', 'state_wetlands'
                  )
                )
              ), '[]'::jsonb)
            )
            FROM {state_wetlands_table} lw, aoi
            WHERE lw.geometry && aoi.geom                    -- Fast bounding box check (uses GiST index)
              AND ST_Intersects(lw.geometry, aoi.geom);     -- Precise intersection test
            """)
            
            geojson = conn.execute(sql_optimized, {"wkb": boundary_wkb_hex}).scalar()
            features_count = len(geojson.get('features', [])) if geojson else 0
            logger.info(f"Optimized local wetland query completed, got {features_count} features")

        # Ensure we have a FeatureCollection
        fc = geojson or {"type": "FeatureCollection", "features": []}

        # Clean & validate each feature's geometry
        validated = []
        for feat in fc["features"]:
            try:
                original = shape(feat["geometry"])
                cleaned_list = clean_polygons([original])
                if not cleaned_list:
                    continue
                # replace with the cleaned geometry
                feat["geometry"] = mapping(cleaned_list[0])
                validated.append(feat)
            except Exception as e:
                logger.warning(f"Error processing local wetland feature: {str(e)}")
                continue

        logger.info(f"Successfully processed {len(validated)} local wetland features")
        return {"type": "FeatureCollection", "features": validated}
        
    except DatabaseConnectionError:
        logger.error("Database connection failed for local wetland clipping")
        raise
    except Exception as e:
        logger.error(f"Error in clip_project_local_wetlands: {str(e)}")
        raise DataProcessingError(f"Failed to process local wetland data: {str(e)}")

def clip_project_waterbodies(boundary_wkb_hex: str, country_code: str = "US") -> Dict[str, Any]:
    """
    Clip water bodies against an AOI provided as WKB hex,
    then clean each clipped polygon via clean_polygons,
    and return a GeoJSON FeatureCollection.

    Note: the waterbodies table uses SRID 4326 (WGS84)
    """
    waterbodies_table = section_data_source_resolver.get_table_sync(
        country_code, "waterbodies", "waterbodies"
    )
    sql = text(f"""
    WITH aoi AS (
      SELECT ST_SetSRID(ST_GeomFromWKB(decode(:wkb, 'hex')), 4326) AS geom
    )
    SELECT jsonb_build_object(
      'type', 'FeatureCollection',
      'features', COALESCE(jsonb_agg(
        jsonb_build_object(
          'type', 'Feature',
          'geometry', ST_AsGeoJSON(
            ST_Force2D(
              ST_ForcePolygonCCW(
                ST_ReducePrecision(
                  ST_Intersection(w.geom, aoi.geom),
                  0.000001
                )
              )
            )
          )::jsonb,
          'properties', jsonb_build_object(
            'id3dhp', w.id3dhp,
            'featuretypelabel', w.featuretypelabel,
            'source', 'waterbodies'
          )
        )
      ), '[]'::jsonb)
    )
    FROM {waterbodies_table} w, aoi
    WHERE w.geom && aoi.geom
      AND ST_Intersects(w.geom, aoi.geom);
    """)

    try:
        with get_db_connection_with_retry() as conn:
            logger.info("Executing water bodies clipping query")
            geojson = conn.execute(sql, {"wkb": boundary_wkb_hex}).scalar()
            logger.info(f"Water bodies query completed, got {len(geojson.get('features', [])) if geojson else 0} features")

        # Ensure we have a FeatureCollection
        fc = geojson or {"type": "FeatureCollection", "features": []}

        # Clean & validate each feature's geometry
        validated = []
        for feat in fc["features"]:
            try:
                original = shape(feat["geometry"])
                cleaned_list = clean_polygons([original])
                if not cleaned_list:
                    continue
                # replace with the cleaned geometry
                feat["geometry"] = mapping(cleaned_list[0])
                validated.append(feat)
            except Exception as e:
                logger.warning(f"Error processing water body feature: {str(e)}")
                continue

        logger.info(f"Successfully processed {len(validated)} water body features")
        return {"type": "FeatureCollection", "features": validated}

    except DatabaseConnectionError:
        logger.error("Database connection failed for water bodies clipping")
        raise
    except Exception as e:
        logger.error(f"Error in clip_project_waterbodies: {str(e)}")
        raise DataProcessingError(f"Failed to process water body data: {str(e)}")

def clip_project_transmission(boundary_wkb_hex: str, country_code: str = "US") -> Dict[str, Any]:
    """
    Clip transmission lines against an AOI provided as WKB hex,
    and return a GeoJSON FeatureCollection.
    
    Transmission data is stored in EPSG:4326 (WGS84) coordinate system.
    
    Raises:
        DatabaseConnectionError: If database connection fails after retries
        DataProcessingError: If data processing fails
    """
    transmission_table = section_data_source_resolver.get_table_sync(
        country_code, "constraint_map_analysis", "transmission_lines"
    )
    sql = text(f"""
    WITH aoi AS (
      SELECT ST_SetSRID(
               ST_GeomFromWKB(decode(:wkb, 'hex')),
               4326
             ) AS geom
    )
    SELECT jsonb_build_object(
      'type', 'FeatureCollection',
      'features', COALESCE(jsonb_agg(
        jsonb_build_object(
          'type', 'Feature',
          'geometry', ST_AsGeoJSON(
            ST_Force2D(
              ST_ReducePrecision(
                ST_Intersection(t.geom, aoi.geom),
                0.000001
              )
            )
          )::jsonb,
          'properties', to_jsonb(t) - 'geom'
        )
      ), '[]'::jsonb)
    )
    FROM {transmission_table} t, aoi
    WHERE ST_Intersects(t.geom, aoi.geom);
    """)
    
    try:
        with get_db_connection_with_retry() as conn:
            logger.info("Executing transmission clipping query")
            geojson = conn.execute(sql, {"wkb": boundary_wkb_hex}).scalar()
            logger.info(f"Transmission query completed, got {len(geojson.get('features', [])) if geojson else 0} features")

        # Ensure we have a FeatureCollection
        fc = geojson or {"type": "FeatureCollection", "features": []}

        # Clean & validate each feature's geometry
        validated = []
        for feat in fc["features"]:
            try:
                # Transmission lines are typically LineString geometries
                original = shape(feat["geometry"])
                # For lines, we don't need clean_polygons
                feat["geometry"] = mapping(original)
                validated.append(feat)
            except Exception as e:
                logger.warning(f"Error processing transmission feature: {str(e)}")
                continue

        logger.info(f"Successfully processed {len(validated)} transmission features")
        return {"type": "FeatureCollection", "features": validated}
        
    except DatabaseConnectionError:
        logger.error("Database connection failed for transmission clipping")
        raise
    except Exception as e:
        logger.error(f"Error in clip_project_transmission: {str(e)}")
        raise DataProcessingError(f"Failed to process transmission data: {str(e)}")


def clip_project_roads(
    boundary_wkb_hex: str,
    table_name: str = None,
    geom_column: str = "geom",
    country_code: str = "US",
) -> Dict[str, Any]:
    """
    Clip road centerlines against an AOI provided as WKB hex, and return a GeoJSON FeatureCollection.

    Table name defaults to country-configured constraint_map_analysis.roads.
    Adjust `table_name` and `geom_column` if your schema differs.

    Raises:
        DatabaseConnectionError: If database connection fails after retries
        DataProcessingError: If data processing fails
    """
    if not table_name:
        table_name = section_data_source_resolver.get_table_sync(
            country_code, "constraint_map_analysis", "roads"
        )
    # Build SQL dynamically with safe identifier interpolation for table/column
    sql = text(f"""
    WITH aoi AS (
      SELECT ST_SetSRID(
               ST_GeomFromWKB(decode(:wkb, 'hex')),
               4326
             ) AS geom
    )
    SELECT jsonb_build_object(
      'type', 'FeatureCollection',
      'features', COALESCE(jsonb_agg(
        jsonb_build_object(
          'type', 'Feature',
          'geometry', ST_AsGeoJSON(
            ST_Force2D(
              ST_ReducePrecision(
                ST_Intersection(r.{geom_column}, aoi.geom),
                0.000001
              )
            )
          )::jsonb,
          'properties', to_jsonb(r) - '{geom_column}' || jsonb_build_object('source', :source_table)
        )
      ), '[]'::jsonb)
    )
    FROM {table_name} r, aoi
    WHERE ST_Intersects(r.{geom_column}, aoi.geom);
    """)

    try:
        with get_db_connection_with_retry() as conn:
            logger.info(f"Executing roads clipping query ({table_name})")
            geojson = conn.execute(sql, {"wkb": boundary_wkb_hex, "source_table": table_name}).scalar()
            logger.info(f"Roads query completed, got {len(geojson.get('features', [])) if geojson else 0} features")

        # Ensure we have a FeatureCollection
        fc = geojson or {"type": "FeatureCollection", "features": []}

        # Validate each feature geometry (lines), no polygon cleaning needed
        validated = []
        for feat in fc["features"]:
            try:
                original = shape(feat["geometry"])
                feat["geometry"] = mapping(original)
                validated.append(feat)
            except Exception as e:
                logger.warning(f"Error processing road feature: {str(e)}")
                continue

        logger.info(f"Successfully processed {len(validated)} road features")
        return {"type": "FeatureCollection", "features": validated}

    except DatabaseConnectionError:
        logger.error("Database connection failed for roads clipping")
        raise
    except Exception as e:
        logger.error(f"Error in clip_project_roads: {str(e)}")
        raise DataProcessingError(f"Failed to process roads data: {str(e)}")


def clip_project_buildings(boundary_wkb_hex: str, country_code: str = "US") -> Dict[str, Any]:
    """
    Clip building footprints against an AOI provided as WKB hex, and return a GeoJSON FeatureCollection.

    Source table comes from country-configured constraint_map_analysis.buildings
    (geometry column: geom, SRID: 4326).

    Raises:
        DatabaseConnectionError: If database connection fails after retries
        DataProcessingError: If data processing fails
    """
    buildings_table = section_data_source_resolver.get_table_sync(
        country_code, "constraint_map_analysis", "buildings"
    )
    sql = text(f"""
    WITH aoi AS (
      SELECT ST_SetSRID(
               ST_GeomFromWKB(decode(:wkb, 'hex')),
               4326
             ) AS geom
    )
    SELECT jsonb_build_object(
      'type', 'FeatureCollection',
      'features', COALESCE(jsonb_agg(
        jsonb_build_object(
          'type', 'Feature',
          'geometry', ST_AsGeoJSON(
            ST_Force2D(
              ST_ForcePolygonCCW(
                ST_ReducePrecision(
                  ST_Intersection(b.geom, aoi.geom),
                  0.000001
                )
              )
            )
          )::jsonb,
          'properties', jsonb_build_object(
            'source', 'us_buildings'
          )
        )
      ), '[]'::jsonb)
    )
    FROM {buildings_table} b, aoi
    WHERE ST_Intersects(b.geom, aoi.geom);
    """)

    try:
        with get_db_connection_with_retry() as conn:
            logger.info(f"Executing buildings clipping query ({buildings_table})")
            geojson = conn.execute(sql, {"wkb": boundary_wkb_hex}).scalar()
            logger.info(f"Buildings query completed, got {len(geojson.get('features', [])) if geojson else 0} features")

        # Ensure we have a FeatureCollection
        fc = geojson or {"type": "FeatureCollection", "features": []}

        # Clean & validate each feature's geometry
        validated = []
        for feat in fc["features"]:
            try:
                original = shape(feat["geometry"])
                cleaned_list = clean_polygons([original])
                if not cleaned_list:
                    continue
                feat["geometry"] = mapping(cleaned_list[0])
                validated.append(feat)
            except Exception as e:
                logger.warning(f"Error processing building feature: {str(e)}")
                continue

        logger.info(f"Successfully processed {len(validated)} building features")
        return {"type": "FeatureCollection", "features": validated}

    except DatabaseConnectionError:
        logger.error("Database connection failed for buildings clipping")
        raise
    except Exception as e:
        logger.error(f"Error in clip_project_buildings: {str(e)}")
        raise DataProcessingError(f"Failed to process building data: {str(e)}")

def clip_project_floodlands(boundary_wkb_hex: str, country_code: str = "US") -> Dict[str, Any]:
    """
    Clip floodlands against an AOI provided as WKB hex,
    keep only zones excluded from buildable area (see app.services.flood_zone_policy),
    then return a GeoJSON FeatureCollection.
    
    Raises:
        DatabaseConnectionError: If database connection fails after retries
        DataProcessingError: If data processing fails
    """
    floodland_table = section_data_source_resolver.get_table_sync(
        country_code, "constraint_map_analysis", "floodland"
    )
    try:
        with get_db_connection_with_retry() as conn:
            logger.info("Clipping floodlands against project boundary")
            
            # Test the connection first
            conn.execute(text("SELECT 1")).scalar()
            
            # Main query - floodland table uses SRID 4326
            sql = text(f"""
            WITH aoi AS (
              SELECT ST_SetSRID(
                       ST_GeomFromWKB(decode(:wkb, 'hex')),
                       4326
                     ) AS geom
            )
            SELECT jsonb_build_object(
              'type', 'FeatureCollection',
              'features', COALESCE(jsonb_agg(
                jsonb_build_object(
                  'type', 'Feature',
                  'geometry', ST_AsGeoJSON(
                    ST_Force2D(
                      ST_ForcePolygonCCW(
                        ST_ReducePrecision(
                          ST_Intersection(f.geom, aoi.geom),
                          0.000001
                        )
                      )
                    )
                  )::jsonb,
                  'properties', jsonb_build_object(
                    'fld_zone', f.fld_zone,
                    'zone_subty', f.zone_subty,
                    'sfha_tf', f.sfha_tf,
                    'static_bfe', f.static_bfe,
                    'depth', f.depth,
                    'velocity', f.velocity,
                    'source_cit', f.source_cit,
                    'state', f.state,
                    'gfid', f.gfid,
                    'reference_code', f.gfid
                  )
                )
              ), '[]'::jsonb)
            )
            FROM {floodland_table} f, aoi
            WHERE ST_Intersects(f.geom, aoi.geom)
              AND {excluded_flood_zone_sql("f.fld_zone")};
            """)
            
            result = conn.execute(sql, {"wkb": boundary_wkb_hex})
            result_data = result.scalar()
            
            if not result_data:
                logger.info("No floodlands found within project boundary")
                return {
                    "type": "FeatureCollection",
                    "features": []
                }
            
            logger.info(f"Successfully clipped floodlands: {len(result_data.get('features', []))} features")
            return result_data
            
    except DatabaseConnectionError:
        raise
    except Exception as e:
        logger.error(f"Error clipping floodlands: {str(e)}")
        raise DataProcessingError(f"Failed to process floodland data: {str(e)}")

def query_osm_roads(boundary_geom: Union[Polygon, MultiPolygon]) -> Dict[str, Any]:
    """
    Query roads from OpenStreetMap using Overpass API within the project boundary
    
    Args:
        boundary_geom: Shapely geometry representing the project boundary
        
    Returns:
        GeoJSON FeatureCollection of roads
    """
    import requests
    import json
    
    try:
        # Get bounding box from geometry
        bounds = boundary_geom.bounds  # (minx, miny, maxx, maxy)
        bbox = f"{bounds[1]},{bounds[0]},{bounds[3]},{bounds[2]}"  # south,west,north,east for Overpass
        
        # Overpass query for roads within bounding box
        overpass_query = f"""
        [out:json][timeout:60][bbox:{bbox}];
        (
          way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service)$"];
          way["railway"~"^(rail|light_rail|subway|tram)$"];
        );
        out geom;
        """
        
        # Query Overpass API
        overpass_url = "https://overpass-api.de/api/interpreter"
        
        response = requests.post(
            overpass_url,
            data=overpass_query,
            timeout=120,
            headers={'User-Agent': 'EPSA-Solar-Constraint-Analysis/1.0'}
        )
        
        if response.status_code != 200:
            logger.error(f"Overpass API error: {response.status_code}")
            return {"type": "FeatureCollection", "features": []}
            
        osm_data = response.json()
        
        # Convert OSM data to GeoJSON features
        features = []
        
        for element in osm_data.get('elements', []):
            if element.get('type') == 'way' and 'geometry' in element:
                # Create LineString geometry from OSM way
                coordinates = [[point['lon'], point['lat']] for point in element['geometry']]
                
                if len(coordinates) < 2:
                    continue
                    
                # Determine road type and importance
                tags = element.get('tags', {})
                highway = tags.get('highway', '')
                railway = tags.get('railway', '')
                
                road_type = railway if railway else highway
                name = tags.get('name', f'Unnamed {road_type}')
                
                # Create feature
                feature = {
                    "type": "Feature",
                    "geometry": {
                        "type": "LineString",
                        "coordinates": coordinates
                    },
                    "properties": {
                        "osm_id": element.get('id'),
                        "road_type": road_type,
                        "highway": highway,
                        "railway": railway,
                        "name": name,
                        "constraint_type": "road",
                        "source": "OpenStreetMap"
                    }
                }
                
                features.append(feature)
        
        logger.info(f"Retrieved {len(features)} road features from OpenStreetMap")
        
        return {
            "type": "FeatureCollection",
            "features": features
        }
        
    except requests.RequestException as e:
        logger.error(f"Error querying Overpass API for roads: {str(e)}")
        return {"type": "FeatureCollection", "features": []}
    except Exception as e:
        logger.error(f"Error processing OSM road data: {str(e)}")
        return {"type": "FeatureCollection", "features": []}

def query_osm_buildings(boundary_geom: Union[Polygon, MultiPolygon]) -> Dict[str, Any]:
    """
    Query buildings from OpenStreetMap using Overpass API within the project boundary
    
    Args:
        boundary_geom: Shapely geometry representing the project boundary
        
    Returns:
        GeoJSON FeatureCollection of buildings
    """
    import requests
    import json
    
    try:
        # Get bounding box from geometry
        bounds = boundary_geom.bounds  # (minx, miny, maxx, maxy)
        bbox = f"{bounds[1]},{bounds[0]},{bounds[3]},{bounds[2]}"  # south,west,north,east for Overpass
        
        # Overpass query for buildings and developed areas within bounding box
        overpass_query = f"""
        [out:json][timeout:60][bbox:{bbox}];
        (
          way["building"];
          relation["building"];
          way["landuse"~"^(residential|commercial|industrial|retail)$"];
          relation["landuse"~"^(residential|commercial|industrial|retail)$"];
        );
        out geom;
        """
        
        # Query Overpass API
        overpass_url = "https://overpass-api.de/api/interpreter"
        
        response = requests.post(
            overpass_url,
            data=overpass_query,
            timeout=120,
            headers={'User-Agent': 'EPSA-Solar-Constraint-Analysis/1.0'}
        )
        
        if response.status_code != 200:
            logger.error(f"Overpass API error: {response.status_code}")
            return {"type": "FeatureCollection", "features": []}
            
        osm_data = response.json()
        
        # Convert OSM data to GeoJSON features
        features = []
        
        for element in osm_data.get('elements', []):
            geometry = None
            
            if element.get('type') == 'way' and 'geometry' in element:
                # Create Polygon geometry from OSM way
                coordinates = [[point['lon'], point['lat']] for point in element['geometry']]
                
                # Close polygon if not already closed
                if len(coordinates) >= 3:
                    if coordinates[0] != coordinates[-1]:
                        coordinates.append(coordinates[0])
                    
                    geometry = {
                        "type": "Polygon",
                        "coordinates": [coordinates]
                    }
                    
            elif element.get('type') == 'relation':
                # Handle multipolygon relations (complex buildings/landuse)
                # For now, skip relations - they're more complex to process
                continue
                
            if not geometry:
                continue
                
            # Determine building/landuse type
            tags = element.get('tags', {})
            building = tags.get('building', '')
            landuse = tags.get('landuse', '')
            
            building_type = landuse if landuse else building
            name = tags.get('name', f'Unnamed {building_type}')
            
            # Create feature
            feature = {
                "type": "Feature",
                "geometry": geometry,
                "properties": {
                    "osm_id": element.get('id'),
                    "building_type": building_type,
                    "building": building,
                    "landuse": landuse,
                    "name": name,
                    "constraint_type": "building",
                    "source": "OpenStreetMap"
                }
            }
            
            features.append(feature)
        
        logger.info(f"Retrieved {len(features)} building features from OpenStreetMap")
        
        return {
            "type": "FeatureCollection",
            "features": features
        }
        
    except requests.RequestException as e:
        logger.error(f"Error querying Overpass API for buildings: {str(e)}")
        return {"type": "FeatureCollection", "features": []}
    except Exception as e:
        logger.error(f"Error processing OSM building data: {str(e)}")
        return {"type": "FeatureCollection", "features": []}

def clip_and_process_osm_data(boundary_geom: Union[Polygon, MultiPolygon], osm_features: List[dict], data_type: str) -> Dict[str, Any]:
    """
    Clip OSM features to project boundary and calculate areas
    
    Args:
        boundary_geom: Project boundary geometry
        osm_features: List of OSM GeoJSON features
        data_type: Type of data ('roads' or 'buildings')
        
    Returns:
        Processed FeatureCollection with clipped features
    """
    try:
        from shapely.geometry import shape, mapping
        from shapely.ops import unary_union
        
        clipped_features = []
        total_area = 0.0
        
        for feature in osm_features:
            try:
                osm_geom = shape(feature['geometry'])
                
                # Check if geometry intersects with boundary
                if boundary_geom.intersects(osm_geom):
                    # Clip to boundary
                    clipped_geom = boundary_geom.intersection(osm_geom)
                    
                    if not clipped_geom.is_empty and clipped_geom.is_valid:
                        # For roads (LineStrings), we might get points or lines
                        if data_type == 'roads' and clipped_geom.geom_type in ['LineString', 'MultiLineString']:
                            # Keep line geometry
                            feature_geom = clipped_geom
                            area_m2 = 0  # Roads don't have area in our constraint calculation
                        elif data_type == 'buildings' and clipped_geom.geom_type in ['Polygon', 'MultiPolygon']:
                            # Calculate area for buildings
                            feature_geom = clipped_geom
                            # Convert from square degrees to square meters (approximate)
                            area_m2 = clipped_geom.area * (111319.5 ** 2)
                            total_area += area_m2
                        else:
                            continue
                            
                        # Create clipped feature
                        clipped_feature = {
                            "type": "Feature",
                            "geometry": mapping(feature_geom),
                            "properties": {
                                **feature['properties'],
                                "area_m2": area_m2,
                                "area_acres": area_m2 / 4046.8564 if area_m2 > 0 else 0
                            }
                        }
                        
                        clipped_features.append(clipped_feature)
                        
            except Exception as e:
                logger.warning(f"Error processing {data_type} feature {feature.get('properties', {}).get('osm_id', 'unknown')}: {str(e)}")
                continue
        
        logger.info(f"Clipped {len(clipped_features)} {data_type} features, total area: {total_area / 4046.8564:.2f} acres")
        
        return {
            "type": "FeatureCollection",
            "features": clipped_features
        }
        
    except Exception as e:
        logger.error(f"Error clipping {data_type} data: {str(e)}")
        return {"type": "FeatureCollection", "features": []}

def get_min_area_threshold(constraint_type: str = "buildable") -> float:
    """
    Get appropriate minimum area threshold for different constraint types in solar development
    
    Args:
        constraint_type: Type of constraint (buildable, wetland, floodland, setback, roads, buildings)
        
    Returns:
        Minimum area in square meters
    """
    thresholds = {
        "buildable": 500,      # 500 m² ≈ 0.12 acres - minimum for small solar array
        "wetland": 10,         # 10 m² ≈ 108 sq ft - small wetland features matter
        "floodland": 25,       # 25 m² ≈ 269 sq ft - flood zones matter for planning
        "treeCanopy": 100,     # 100 m² - filter tiny canopy artifacts after polygonization
        "exclusion": 10,       # 10 m² ≈ 108 sq ft - user exclusions should be preserved
        "setback": 50,         # 50 m² ≈ 538 sq ft - setback areas for visibility
        "buildingSetback": 50, # 50 m² ≈ 538 sq ft - building setback areas
        "roadSetback": 50,     # 50 m² ≈ 538 sq ft - road setback areas  
        "roads": 0,            # 0 m² - roads are lines, no area threshold needed
        "buildings": 25,       # 25 m² ≈ 269 sq ft - small buildings/sheds matter
        "default": 100         # 100 m² ≈ 0.025 acres - general purpose
    }
    
    return thresholds.get(constraint_type, thresholds["default"])

def smooth_polygons(
    gdf,
    smoothing_distance,
    projected_crs='EPSG:5070'
):
    """
    Smooth polygon edges by buffering outwards then inwards.

    Parameters:
        gdf (GeoDataFrame): Input with geometries to smooth.
        smoothing_distance (float): Buffer distance in units of projected_crs.
        projected_crs (str): CRS for buffering (must be metric).

    Returns:
        GeoDataFrame: Smoothed geometries in original CRS.
    """
    original_crs = gdf.crs
    # project to metric CRS if needed
    if original_crs != projected_crs:
        gdf_proj = gdf.to_crs(projected_crs)
    else:
        gdf_proj = gdf.copy()

    # buffer out and in to smooth edges
    gdf_proj['geometry'] = gdf_proj.geometry.buffer(smoothing_distance)
    gdf_proj['geometry'] = gdf_proj.geometry.buffer(-smoothing_distance)

    # reproject back to original CRS
    return gdf_proj.to_crs(original_crs)

def clip_project_tree_canopy(
    boundary_wkb_hex: str,
    canopy_threshold: int = 0,
    min_area_sqm: float = None,
    edge_trim_m: float = 0.0,
    country_code: str = "US",
) -> Dict[str, Any]:
    """
    Clip USA tree canopy raster to AOI and trace the canopy boundary as a smooth
    contour, then drop tiny slivers and return a GeoJSON FeatureCollection.

    The source raster is ~30 m, so polygonizing the mask straight off the grid gives
    an outline built from long axis-aligned pixel faces and square corners - a run of
    eight canopy pixels becomes one 240 m straight edge. Instead the binary mask is
    resampled to half a pixel and cut at its half-way value, which places the boundary
    between pixel centres and follows the shape of the stand rather than the grid.
    Corner cutting then rounds what is left. Unlike the buffer-based smoothing this
    replaces, nothing here dilates the canopy or bridges separate stands together.

    Args:
        boundary_wkb_hex: AOI WKB hex string (EPSG:4326)
        canopy_threshold: Minimum canopy percent (0-100) considered as canopy
        min_area_sqm: Minimum polygon area to retain in square meters
        edge_trim_m: Optional inward trim in meters to drop fringe appendages

    Returns:
        GeoJSON FeatureCollection of canopy polygons
    """
    if min_area_sqm is None:
        min_area_sqm = get_min_area_threshold("treeCanopy")

    # Ensure sane threshold
    canopy_threshold = max(0, min(100, int(canopy_threshold)))

    # Map canopy % threshold → raw pixel value ranges based on SLD
    # SLD classes:
    # 1–20%  → 1–51
    # 20–40% → 52–102
    # 40–60% → 103–152
    # 60–80% → 153–203
    # 80–100%→ 204–254
    SLD_CLASS_LIMITS = {
        0: 1,     # include everything
        20: 20,   # start of 20–40%
        40: 40,  # start of 40–60%
        60: 60,  # start of 60–80%
        80: 80   # start of 80–100%
    }

    # Determine pixel cutoff for given threshold
    hi = SLD_CLASS_LIMITS.get(canopy_threshold, 1)
    lo = max(0, hi - 1)

    # Reclassify to a binary mask at 0/200. This dataset stores "no canopy" as nodata
    # rather than 0, so nodata has to fold into the 0 class or the resampling below
    # would spread canopy into it.
    mask_expr = f"255-255:0, 0-{lo}:0, {hi}-254:200"

    tree_canopy_table = section_data_source_resolver.get_table_sync(
        country_code, "constraint_map_analysis", "usa_tree_canopy"
    )

    # Pad the AOI by ~3 canopy pixels so the resampling below sees real neighbouring
    # pixels at the AOI edge instead of inventing a boundary there. This is done here
    # rather than as ST_Buffer() in the query: a computed geometry in the tile join
    # predicate is not index-usable, and the planner falls back to scanning every
    # tile in the table.
    pad_wkb_hex = wkb.loads(bytes.fromhex(boundary_wkb_hex)).buffer(0.001).wkb_hex

    # Build SQL to: clip → binary mask → resample to half a pixel → cut at the
    # half-way contour → polygonize → dissolve → corner-cut smooth → filter by
    # area → final clip → to GeoJSON
    sql = text(f"""
        WITH aoi AS (
            SELECT ST_SetSRID(ST_GeomFromWKB(decode(:wkb, 'hex')), 4326) AS geom
        ),
        aoi5070 AS (
            SELECT ST_Transform(geom, 5070) AS geom FROM aoi
        ),
        pad AS (
            SELECT ST_SetSRID(ST_GeomFromWKB(decode(:pad_wkb, 'hex')), 4326) AS geom
        ),
        -- One raster for the whole pad: resampling tile by tile has no neighbours at
        -- each tile edge, which cut a thin strip out of the canopy along every seam.
        tiles AS (
            SELECT ST_Union(ST_Clip(rast, pad.geom, TRUE)) AS rast
            FROM {tree_canopy_table} t, pad
            WHERE ST_Intersects(t.rast, pad.geom)
        ),
        -- Binary canopy mask. Clearing the nodata flag first lets the 255 pixels
        -- reclass into the 0 class rather than drop out of the resampling.
        mask AS (
            SELECT ST_Reclass(
                ST_SetBandNoDataValue(rast, 1, NULL),
                1,
                :mask,
                '8BUI',
                NULL
            ) AS rast
            FROM tiles
        ),
        -- Half-pixel resample, then cut at the half-way value. The contour lands
        -- between pixel centres, so the edge follows the stand instead of the grid.
        upsampled AS (
            SELECT ST_Rescale(rast, ST_ScaleX(rast) / 2.0, ST_ScaleY(rast) / 2.0, 'Bilinear') AS rast
            FROM mask
        ),
        -- Below the half-way contour becomes nodata, not 0, so the polygonize step
        -- below skips it instead of emitting a polygon per non-canopy pixel.
        bin AS (
            SELECT ST_Reclass(rast, 1, '0-99:255, 100-255:1', '8BUI', 255) AS rast
            FROM upsampled
        ),
        polys AS (
            SELECT (dp).geom AS geom, (dp).val AS val
            FROM (
                SELECT ST_DumpAsPolygons(rast) AS dp FROM bin
            ) d
            WHERE (dp).val = 1
        ),
        -- Dissolve contiguous pixels, and work in metres from here on
        dissolved AS (
            SELECT ST_Transform(ST_Union(geom), 5070) AS geom FROM polys
        ),
        -- Optional pre-trim to remove fringe appendages (off by default)
        trimmed AS (
            SELECT CASE WHEN :trim_m > 0
                        THEN ST_Buffer(geom, -:trim_m, 'endcap=round join=round quad_segs=8')
                        ELSE geom
                   END AS geom
            FROM dissolved
        ),
        -- Corner cutting rounds off what the half-pixel grid still leaves square.
        -- It only moves existing vertices, so unlike a buffer it cannot inflate the
        -- canopy or bridge two stands into one.
        smoothed AS (
            SELECT ST_ChaikinSmoothing(geom, 2) AS geom FROM trimmed
        ),
        -- Explode multipolygons to individual parts
        exploded AS (
            SELECT (ST_Dump(geom)).geom AS geom
            FROM smoothed
        ),
        -- Filter tiny pieces by area in meters^2 (already in 5070)
        filtered AS (
            SELECT e.geom
            FROM exploded e
            WHERE ST_Area(e.geom) >= :min_area
        ),
        -- Clip last, against the real AOI rather than the padded one
        clipped AS (
            SELECT ST_SnapToGrid(
                       ST_Transform(
                           ST_CollectionExtract(
                               ST_MakeValid(ST_Intersection(f.geom, a.geom)), 3
                           ),
                           4326
                       ),
                       0.000001
                   ) AS geom
            FROM filtered f, aoi5070 a
            WHERE ST_Intersects(f.geom, a.geom)
        ),
        nonempty AS (
            SELECT geom FROM clipped
            WHERE geom IS NOT NULL AND NOT ST_IsEmpty(geom)
        )
        SELECT jsonb_build_object(
            'type','FeatureCollection',
            'features', COALESCE(jsonb_agg(
                jsonb_build_object(
                    'type','Feature',
                    'geometry', ST_AsGeoJSON(geom)::jsonb,
                    'properties', jsonb_build_object(
                        'constraint_type','treeCanopy',
                        'source','usa_tree_canopy',
                        'canopyThreshold', :thr
                    )
                )
            ), '[]'::jsonb)
        )
        FROM nonempty;
    """)

    try:
        with get_db_connection_with_retry() as conn:
            logger.info("Executing tree canopy clipping and polygonization query")
            geojson = conn.execute(sql, {
                "wkb": boundary_wkb_hex,
                "pad_wkb": pad_wkb_hex,
                "thr": canopy_threshold,
                "mask": mask_expr,
                "min_area": float(min_area_sqm),
                "trim_m": edge_trim_m
            }).scalar()

        fc = geojson or {"type": "FeatureCollection", "features": []}

        # Clean and validate geometries
        validated = []
        for feat in fc["features"]:
            try:
                original = shape(feat["geometry"])
                cleaned_list = clean_polygons([original])
                if not cleaned_list:
                    continue
                feat["geometry"] = mapping(cleaned_list[0])
                validated.append(feat)
            except Exception as e:
                logger.warning(f"Error processing tree canopy feature: {str(e)}")
                continue

        # ---- AOI-relative MMU filter (post-smoothing) ----
        try:
            # AOI area in meters²
            aoi_geom = wkb.loads(bytes.fromhex(boundary_wkb_hex))
            to5070 = Transformer.from_crs("EPSG:4326", "EPSG:5070", always_xy=True).transform
            aoi_area_m2 = transform(to5070, aoi_geom).area

            # Tunable thresholds (play later)
            mmu_frac = 0.005          # 0.5% of AOI
            floor_m2 = 1800.0        # 2 pixels at 30m (900 m²/px); 3 pixels dropped
                                     # stands that are plainly there on the imagery
            cap_m2 = 10000.0         # 1 ha - above this we drop real stands, not speckle

            mmu_m2 = max(floor_m2, min(cap_m2, mmu_frac * aoi_area_m2))

            kept, max_feat, max_area = [], None, -1.0
            for feat in validated:
                g = shape(feat["geometry"])
                area_m2 = transform(to5070, g).area
                if area_m2 >= mmu_m2:
                    kept.append(feat)
                if area_m2 > max_area:
                    max_area, max_feat = area_m2, feat

            # Safety net: if all filtered, keep the largest polygon
            if not kept and max_feat is not None:
                kept = [max_feat]
            validated = kept
        except Exception as e:
            logger.warning(f"AOI-relative MMU filter skipped: {e}")
        
        logger.info(f"Successfully processed {len(validated)} tree canopy features")
        return {"type": "FeatureCollection", "features": validated}

    except DatabaseConnectionError:
        logger.error("Database connection failed for tree canopy clipping")
        raise
    except Exception as e:
        logger.error(f"Error in clip_project_tree_canopy: {str(e)}")
        raise DataProcessingError(f"Failed to process tree canopy data: {str(e)}")
    
def clip_raster_by_geom(
    geom,
    geom_crs='EPSG:4326',
    schema_table=None,
    column='rast',
    pixel_size=30,
    country_code: str = "US",
):
    if not schema_table:
        schema_table = section_data_source_resolver.get_table_sync(
            country_code, "topography", "slope_percentage"
        )
    transformer = Transformer.from_crs(geom_crs, 'EPSG:5070', always_xy=True)
    geom5070 = transform(transformer.transform, geom)
    wkt5070  = geom5070.wkt
    half     = pixel_size / 2.0
    buffered = f"ST_Buffer(ST_GeomFromText('{wkt5070}',5070), {half})"

    schema, table = schema_table.split('.', 1)
    sql = f"""
    SELECT ST_AsGDALRaster(
      ST_Clip(
        ST_Union({column}),
        {buffered},
        TRUE
      ),
      'GTiff'
    )
    FROM {schema}.{table}
    WHERE ST_Intersects({column}, {buffered});
    """

    with get_db_connection() as conn:
        blob = conn.execute(text(sql)).scalar()

    if not blob:
        raise RuntimeError("No raster returned for the given geometry")

    with MemoryFile(bytes(blob)) as mem:
        with mem.open() as src:
            data = src.read()
            meta = src.meta.copy()
            meta['driver'] = 'GTiff'

    return data, meta

def compute_processed_aoi(
    boundary_geojson: Union[str, Dict[str, Any]],
    exclusion_geojson: Union[str, Dict[str, Any]],
    floodland_setback: float = 0.0,
    boundary_setback: float = 0.0,
    building_setback: float = 10.0,
    road_setback: float = 10.0,
    constraint_types: Dict[str, bool] = None,
    federal_wetland_setback: float = 0.0,
    local_wetland_setback: float = 0.0,
    water_body_setback: float = 0.0,
    transmission_setback: float = 0.0,
    tree_canopy_setback: float = 0.0,
    tree_canopy_threshold: int = 0,
) -> Dict[str, Any]:
    """
    Returns two things:
    1) A dict "geojson" containing FeatureCollections for:
         - boundary (with original properties)
         - exclusion (with original properties)
         - wetland  (clipped from DB, with all attributes plus area_acres)
         - floodland (clipped from DB, with all attributes plus area_acres)
         - buildable (the result of boundary minus all exclusions, with area_acres)
    2) A dict "areas_acres" summarizing total acres for each type
    
    Args:
      boundary_geojson: GeoJSON FeatureCollection (string or dict) of boundary features  
      exclusion_geojson: GeoJSON FeatureCollection (string or dict) of exclusion features
      wetland_setback: Setback distance in feet for wetlands
      floodland_setback: Setback distance in feet for floodlands
      boundary_setback: Setback distance in feet for boundaries
    """
    try:
        # 1. Load FeatureCollections
        boundary_fc = (
            json.loads(boundary_geojson)
            if isinstance(boundary_geojson, str)
            else boundary_geojson
        )
        exclusion_fc = (
            json.loads(exclusion_geojson)
            if isinstance(exclusion_geojson, str)
            else exclusion_geojson
        )

        # 2. Extract Shapely geometries from boundary & exclusion
        boundary_shapes = [
            shape(g)
            for g in boundary_fc.get("geometries", [])
            if isinstance(g, dict) and "type" in g
        ]
        exclusion_shapes = [
            shape(g)
            for g in exclusion_fc.get("geometries", [])
            if isinstance(g, dict) and "type" in g
        ]

        # 3. Clean invalid or non-polygon geometries
        b_clean = clean_polygons(boundary_shapes)
        e_clean = clean_polygons(exclusion_shapes)

        if not b_clean:
            raise ValueError("No valid boundary geometries after cleaning")

        # 4. Union your project boundary into one shape
        boundary_union = union_geoms(b_clean)

        # 4a. Clip user-drawn exclusions to the boundary to avoid over-counting
        #     This ensures exclusion acreage is only measured within the AOI
        try:
            clipped_exclusions = []
            min_excl_area = get_min_area_threshold("exclusion")
            for ex in e_clean:
                try:
                    if boundary_union.intersects(ex):
                        inter = boundary_union.intersection(ex)
                        if inter and not inter.is_empty:
                            inter = validate_and_fix_geometry(inter, min_excl_area)
                            if inter and not inter.is_empty and inter.is_valid:
                                clipped_exclusions.append(inter)
                except Exception as clip_err:
                    logger.warning(f"Error clipping exclusion geometry: {clip_err}")
                    continue
            e_clean = clipped_exclusions
        except Exception as e_clip_all:
            logger.warning(f"Failed to clip some exclusions to boundary: {e_clip_all}")

        # 5. Fetch all constraint data in parallel for better performance
        logger.info("Fetching constraint data in parallel (wetlands, floodlands, transmission, OSM)")
        
        # Default constraint types (old "wetlands" is now federalWetlands)
        if constraint_types is None:
            constraint_types = {
                "federalWetlands": True,  # Old wetlands constraint is now federal wetlands
                "localWetlands": True,   # Enable local/state wetlands by default
                "floodlands": True,
                "waterBodies": True,
                "transmission": False,
                "distributionSolar": False,
                "distributionBess": False,
                "roads": True,
                "buildings": True,
                "treeCanopy": True
            }
        
        # Backward compatibility: if old "wetlands" constraint is used, map it to federalWetlands
        if "wetlands" in constraint_types:
            constraint_types["federalWetlands"] = constraint_types.get("wetlands", True)
            logger.info("Converting legacy 'wetlands' constraint to 'federalWetlands' for backward compatibility")
        
        distribution_solar_fc = {"type": "FeatureCollection", "features": []}
        distribution_bess_fc = {"type": "FeatureCollection", "features": []}

        try:
            constraint_data = parallel_data_fetch(boundary_union, constraint_types, tree_canopy_threshold)
            federal_wetland_fc = constraint_data["federalWetlands"]
            local_wetland_fc = constraint_data["localWetlands"]
            floodland_fc = constraint_data["floodlands"]
            water_body_fc = constraint_data["waterBodies"]
            transmission_fc = constraint_data["transmission"]
            distribution_solar_fc = constraint_data.get(
                "distributionSolar", {"type": "FeatureCollection", "features": []}
            )
            distribution_bess_fc = constraint_data.get(
                "distributionBess", {"type": "FeatureCollection", "features": []}
            )
            roads_fc = constraint_data["roads"]
            buildings_fc = constraint_data["buildings"]
            tree_canopy_fc = constraint_data.get("treeCanopy", {"type": "FeatureCollection", "features": []})
            
            logger.info(f"Parallel fetch completed: {len(federal_wetland_fc['features'])} federal wetlands, {len(local_wetland_fc['features'])} local wetlands, {len(floodland_fc['features'])} floodlands, {len(water_body_fc['features'])} water bodies, {len(transmission_fc['features'])} transmission, {len(roads_fc['features'])} roads, {len(buildings_fc['features'])} buildings")
        except Exception as e:
            logger.error(f"Error in parallel data fetch, falling back to sequential: {str(e)}")
            # Fallback to sequential processing
            union_wkb = boundary_union.wkb_hex
            
            # Initialize empty collections
            federal_wetland_fc = {"type": "FeatureCollection", "features": []}
            local_wetland_fc = {"type": "FeatureCollection", "features": []}
            floodland_fc = {"type": "FeatureCollection", "features": []}
            water_body_fc = {"type": "FeatureCollection", "features": []}
            transmission_fc = {"type": "FeatureCollection", "features": []}
            distribution_solar_fc = {"type": "FeatureCollection", "features": []}
            distribution_bess_fc = {"type": "FeatureCollection", "features": []}
            roads_fc = {"type": "FeatureCollection", "features": []}
            buildings_fc = {"type": "FeatureCollection", "features": []}
            tree_canopy_fc = {"type": "FeatureCollection", "features": []}
            
            # Fetch each constraint type if enabled
            try:
                if constraint_types.get("federalWetlands", False):
                    federal_wetland_fc = clip_project_federal_wetlands(union_wkb)
                if constraint_types.get("localWetlands", False):
                    local_wetland_fc = clip_project_local_wetlands(union_wkb)
                if constraint_types.get("floodlands", False):
                    floodland_fc = clip_project_floodlands(union_wkb)
                if constraint_types.get("waterBodies", False):
                    water_body_fc = clip_project_waterbodies(union_wkb)
                if constraint_types.get("transmission", False):
                    transmission_fc = clip_project_transmission(union_wkb)
                if constraint_types.get("distributionSolar", False):
                    from app.api.v1.electric_infra import clip_project_distribution_lines
                    distribution_solar_fc = clip_project_distribution_lines(union_wkb, 1.0)
                if constraint_types.get("distributionBess", False):
                    from app.api.v1.electric_infra import clip_project_bess_distribution_lines
                    distribution_bess_fc = clip_project_bess_distribution_lines(union_wkb, 1.0)
                    
                if constraint_types.get("roads", False):
                    roads_fc = clip_project_roads(union_wkb)
                    
                if constraint_types.get("buildings", False):
                    buildings_fc = clip_project_buildings(union_wkb)
                if constraint_types.get("treeCanopy", False):
                    tree_canopy_fc = clip_project_tree_canopy(union_wkb, canopy_threshold=tree_canopy_threshold)
            except Exception as osm_e:
                logger.error(f"Error fetching constraint data (non-fatal): {str(osm_e)}")

        # 6. Reproject and compute per-feature area_acres
        to5070 = "EPSG:5070"
        # Boundary
        b5070 = reproject_geoms([boundary_union], "EPSG:4326", to5070)[0]
        boundary_area = calc_acreage(b5070)
        
        # Exclusions
        e5070 = reproject_geoms(e_clean, "EPSG:4326", to5070)
        exclusion_area = sum(calc_acreage(g) for g in e5070)
        
        # Process wetlands (federal and local)
        federal_wet_shapes = [shape(f["geometry"]) for f in federal_wetland_fc["features"]]
        local_wet_shapes = [shape(f["geometry"]) for f in local_wetland_fc["features"]]
        
        federal_wet5070 = reproject_geoms(federal_wet_shapes, "EPSG:4326", to5070)
        local_wet5070 = reproject_geoms(local_wet_shapes, "EPSG:4326", to5070)
        
        # Calculate areas for federal wetlands
        federal_wetlands_area = 0.0
        for feat, geom5070 in zip(federal_wetland_fc["features"], federal_wet5070):
            a = calc_acreage(geom5070)
            feat["properties"]["areaAcres"] = a
            feat["properties"]["wetlandType"] = "federal"
            federal_wetlands_area += a
            
        # Calculate areas for local wetlands
        local_wetlands_area = 0.0
        for feat, geom5070 in zip(local_wetland_fc["features"], local_wet5070):
            a = calc_acreage(geom5070)
            feat["properties"]["areaAcres"] = a
            feat["properties"]["wetlandType"] = "local"
            local_wetlands_area += a
            
        # Floodlands
        fld_shapes = [shape(f["geometry"]) for f in floodland_fc["features"]]
        fld5070 = reproject_geoms(fld_shapes, "EPSG:4326", to5070)
        floodlands_area = 0.0
        for feat, geom5070 in zip(floodland_fc["features"], fld5070):
            a = calc_acreage(geom5070)
            feat["properties"]["areaAcres"] = a
            floodlands_area += a

        # Water bodies
        water_body_shapes = [shape(f["geometry"]) for f in water_body_fc["features"]]
        water_body5070 = reproject_geoms(water_body_shapes, "EPSG:4326", to5070)
        water_bodies_area = 0.0
        for feat, geom5070 in zip(water_body_fc["features"], water_body5070):
            a = calc_acreage(geom5070)
            feat["properties"]["areaAcres"] = a
            water_bodies_area += a

        # Transmission lines
        transmission_shapes = [shape(f["geometry"]) for f in transmission_fc["features"]]
        transmission5070 = reproject_geoms(transmission_shapes, "EPSG:4326", to5070) if transmission_shapes else []
        transmission_area = 0.0
        
        for i, feat in enumerate(transmission_fc["features"]):
            # Calculate transmission area based on a standard transmission line width buffer
            transmission_width_feet = transmission_setback if transmission_setback > 0 else 50.0  # Use setback or default corridor width
            transmission_width_m = transmission_width_feet * 0.3048
            
            if i < len(transmission5070):
                trans_geom = transmission5070[i]
                if trans_geom.geom_type in ['LineString', 'MultiLineString']:
                    # Buffer the transmission line to get area
                    trans_buffer = trans_geom.buffer(transmission_width_m / 2)  # Half width on each side
                    trans_area = calc_acreage(trans_buffer) if trans_buffer.is_valid else 0.0
                else:
                    trans_area = 0.0
            else:
                trans_area = 0.0
                
            feat["properties"].update({
                "areaAcres": trans_area,
                "setbackFeet": transmission_setback,
                "hasSetback": transmission_setback > 0,
                "transmissionWidthFeet": transmission_width_feet
            })
            transmission_area += trans_area

        # Buildings (OSM data)
        building_shapes = [shape(f["geometry"]) for f in buildings_fc["features"]]
        buildings5070 = reproject_geoms(building_shapes, "EPSG:4326", to5070) if building_shapes else []
        buildings_area = 0.0

        # Tree canopy polygons
        tree_canopy_shapes = [shape(f["geometry"]) for f in tree_canopy_fc["features"]]
        tree_canopy5070 = reproject_geoms(tree_canopy_shapes, "EPSG:4326", to5070) if tree_canopy_shapes else []
        tree_canopy_area = 0.0
        
        # 7. Apply setbacks only for exclusion calculations, keep original constraint geometries
        # Keep original federal wetland features unchanged for display
        for feat, geom5070 in zip(federal_wetland_fc["features"], federal_wet5070):
            area = calc_acreage(geom5070)
            feat["properties"].update({
                "areaAcres": area,
                "setbackFeet": federal_wetland_setback,
                "hasSetback": federal_wetland_setback > 0,
                "wetlandType": "federal"
            })
            
        # Keep original local wetland features unchanged for display
        for feat, geom5070 in zip(local_wetland_fc["features"], local_wet5070):
            area = calc_acreage(geom5070)
            feat["properties"].update({
                "areaAcres": area,
                "setbackFeet": local_wetland_setback,
                "hasSetback": local_wetland_setback > 0,
                "wetlandType": "local"
            })
            


        # Keep original floodland features unchanged for display
        for feat, geom5070 in zip(floodland_fc["features"], fld5070):
            area = calc_acreage(geom5070)
            feat["properties"].update({
                "areaAcres": area,
                "setbackFeet": floodland_setback,
                "hasSetback": floodland_setback > 0
            })

        # Keep original water body features unchanged for display
        for feat, geom5070 in zip(water_body_fc["features"], water_body5070):
            area = calc_acreage(geom5070)
            feat["properties"].update({
                "areaAcres": area,
                "setbackFeet": water_body_setback,
                "hasSetback": water_body_setback > 0
            })

        # Keep original building features unchanged for display
        for feat, geom5070 in zip(buildings_fc["features"], buildings5070):
            area = calc_acreage(geom5070)
            feat["properties"].update({
                "areaAcres": area,
                "setbackFeet": building_setback,
                "hasSetback": building_setback > 0
            })

        # Keep original tree canopy features unchanged for display
        for feat, geom5070 in zip(tree_canopy_fc["features"], tree_canopy5070):
            area = calc_acreage(geom5070)
            feat["properties"].update({
                "areaAcres": area,
                "setbackFeet": tree_canopy_setback,
                "hasSetback": tree_canopy_setback > 0,
                "constraintType": "treeCanopy"
            })

        # Keep original road features and calculate their buffer area for display
        road_shapes = [shape(f["geometry"]) for f in roads_fc["features"]]
        roads5070 = reproject_geoms(road_shapes, "EPSG:4326", to5070)
        
        for i, feat in enumerate(roads_fc["features"]):
            # Calculate road area based on a standard road width buffer
            # Use road setback if specified, otherwise use standard 12-foot road width
            road_width_feet = max(road_setback, 12.0)  # Minimum 12 feet for standard road width
            road_width_m = road_width_feet * 0.3048
            
            if i < len(roads5070):
                road_geom = roads5070[i]
                if road_geom.geom_type in ['LineString', 'MultiLineString']:
                    # Buffer the road to get area
                    road_buffer = road_geom.buffer(road_width_m / 2)  # Half width on each side
                    road_area = calc_acreage(road_buffer) if road_buffer.is_valid else 0.0
                else:
                    road_area = 0.0
            else:
                road_area = 0.0
                
            feat["properties"].update({
                "areaAcres": road_area,
                "setbackFeet": road_setback,
                "hasSetback": road_setback > 0,
                "roadWidthFeet": road_width_feet
            })

        # Create buffered geometries ONLY for exclusion calculations
        exclusion_geometries = e_clean.copy()  # Start with existing exclusions

        # Add federal wetlands and their setbacks to exclusions
        exclusion_geometries.extend(federal_wet_shapes)
        if federal_wetland_setback > 0:
            buf_m = federal_wetland_setback * 0.3048
            for geom5070 in federal_wet5070:
                buffered = geom5070.buffer(buf_m)
                if not buffered.is_empty and buffered.is_valid:
                    buffered_4326 = reproject_geoms([buffered], to5070, "EPSG:4326")[0]
                    exclusion_geometries.append(buffered_4326)
                    
        # Add local wetlands and their setbacks to exclusions
        exclusion_geometries.extend(local_wet_shapes)
        if local_wetland_setback > 0:
            buf_m = local_wetland_setback * 0.3048
            for geom5070 in local_wet5070:
                buffered = geom5070.buffer(buf_m)
                if not buffered.is_empty and buffered.is_valid:
                    buffered_4326 = reproject_geoms([buffered], to5070, "EPSG:4326")[0]
                    exclusion_geometries.append(buffered_4326)



        # Add original floodlands to exclusions
        exclusion_geometries.extend(fld_shapes)

        # Add floodland setback buffers to exclusions if specified
        if floodland_setback > 0:
            buf_m = floodland_setback * 0.3048
            for geom5070 in fld5070:
                buffered = geom5070.buffer(buf_m)
                if not buffered.is_empty and buffered.is_valid:
                    buffered_4326 = reproject_geoms([buffered], to5070, "EPSG:4326")[0]
                    exclusion_geometries.append(buffered_4326)

        # Add original water bodies to exclusions
        exclusion_geometries.extend(water_body_shapes)

        # Add water body setback buffers to exclusions if specified
        if water_body_setback > 0:
            buf_m = water_body_setback * 0.3048
            for geom5070 in water_body5070:
                buffered = geom5070.buffer(buf_m)
                if not buffered.is_empty and buffered.is_valid:
                    buffered_4326 = reproject_geoms([buffered], to5070, "EPSG:4326")[0]
                    exclusion_geometries.append(buffered_4326)

        # Add buildings to exclusions (original size)
        building_shapes = [shape(f["geometry"]) for f in buildings_fc["features"]]
        exclusion_geometries.extend(building_shapes)

        # Add building setback buffers to exclusions if specified
        if building_setback > 0:
            building_buffer_m = building_setback * 0.3048
            for building_geom in buildings5070:
                buffered = building_geom.buffer(building_buffer_m)
                if not buffered.is_empty and buffered.is_valid:
                    buffered_4326 = reproject_geoms([buffered], to5070, "EPSG:4326")[0]
                    exclusion_geometries.append(buffered_4326)

        # Add road buffers to exclusions (roads always occupy space)
        road_shapes = [shape(f["geometry"]) for f in roads_fc["features"]]
        roads5070_exclusion = reproject_geoms(road_shapes, "EPSG:4326", to5070)
        
        # Always add road buffers as exclusions (minimum road width or setback, whichever is larger)
        road_buffer_m = max(road_setback, 12.0) * 0.3048 / 2  # Half width on each side
        for road_geom in roads5070_exclusion:
            if road_geom.geom_type in ['LineString', 'MultiLineString']:
                buffered = road_geom.buffer(road_buffer_m)
                if not buffered.is_empty and buffered.is_valid:
                    buffered_4326 = reproject_geoms([buffered], to5070, "EPSG:4326")[0]
                    exclusion_geometries.append(buffered_4326)

        # Add transmission line buffers to exclusions
        transmission_shapes = [shape(f["geometry"]) for f in transmission_fc["features"]]
        transmission5070_exclusion = reproject_geoms(transmission_shapes, "EPSG:4326", to5070)
        
        # Add transmission buffers as exclusions (use setback or default corridor width)
        transmission_buffer_m = (transmission_setback if transmission_setback > 0 else 50.0) * 0.3048 / 2  # Half width on each side
        for trans_geom in transmission5070_exclusion:
            if trans_geom.geom_type in ['LineString', 'MultiLineString']:
                buffered = trans_geom.buffer(transmission_buffer_m)
                if not buffered.is_empty and buffered.is_valid:
                    buffered_4326 = reproject_geoms([buffered], to5070, "EPSG:4326")[0]
                    exclusion_geometries.append(buffered_4326)

        # Apply boundary setback directly to the boundary
        # Add tree canopy to exclusions (original polygons)
        exclusion_geometries.extend(tree_canopy_shapes)

        # Add tree canopy setback buffers to exclusions if specified
        if tree_canopy_setback > 0 and tree_canopy5070:
            tree_buf_m = tree_canopy_setback * 0.3048
            for geom5070 in tree_canopy5070:
                buffered = geom5070.buffer(tree_buf_m)
                if not buffered.is_empty and buffered.is_valid:
                    buffered_4326 = reproject_geoms([buffered], to5070, "EPSG:4326")[0]
                    exclusion_geometries.append(buffered_4326)

        boundary_buffer = None
        if boundary_setback > 0:
            buf_m = boundary_setback * 0.3048
            boundary_buffer = b5070.buffer(-buf_m)  # Negative buffer to shrink boundary

        # 8. Union all exclusions (original constraints + setback buffers)
        all_exclusions = exclusion_geometries
        
        # Check if there are any exclusions to union
        cleaned_exclusions = clean_polygons(all_exclusions)
        if cleaned_exclusions:
            excl_union = union_geoms(cleaned_exclusions)
        else:
            # No exclusions found - create an empty geometry for difference operation
            excl_union = Polygon()  # Empty polygon

        # 9. Apply boundary setback to the boundary itself, then subtract exclusions
        working_boundary = boundary_union
        if boundary_buffer and boundary_buffer.is_valid and not boundary_buffer.is_empty:
            # Apply boundary setback (reduces boundary area)
            boundary_buf_4326 = reproject_geoms([boundary_buffer], to5070, "EPSG:4326")[0]
            working_boundary = boundary_buf_4326
        
        working_boundary = validate_and_fix_geometry(working_boundary, get_min_area_threshold("buildable"))

        # Clip final exclusions to the working boundary so exclusion area cannot exceed boundary
        try:
            if excl_union and not excl_union.is_empty:
                excl_union = working_boundary.intersection(excl_union)
        except Exception as e:
            logger.warning(f"Error clipping exclusion union to working boundary: {e}")
            # If clipping fails, continue with original excl_union; difference below still safe
            pass

        buildable_union = working_boundary.difference(excl_union)

        # The difference leaves zero-width spikes wherever the boundary and an
        # exclusion edge almost coincide. They carry no area, so nothing below
        # filters them out, but they draw as stray lines on the map.
        buildable_union = remove_sliver_spikes(buildable_union)

        # Validate and fix buildable geometry before area calculation
        # Use appropriate minimum area threshold for buildable areas (500 m²)
        min_area_sqm = get_min_area_threshold("buildable")
        buildable_union = validate_and_fix_geometry(buildable_union, min_area_sqm)
        
        bld5070 = reproject_geoms([buildable_union], "EPSG:4326", to5070)[0]
        buildable_area = calc_acreage(bld5070)

        # 10. Build the final "buildable" FeatureCollection with single feature
        buildable_fc = {
            "type": "FeatureCollection",
            "features": []
        }
        
        # Always create just ONE buildable feature (works for both Polygon and MultiPolygon)
        if not buildable_union.is_empty and buildable_union.is_valid:
            # Create optimized buildable feature for Mapbox rendering
            buildable_properties = {
                "areaAcres": buildable_area,
                "constraintType": "buildable",
                "fillColor": "#32cd32",  # Match the styling from geoprocessing.py
                "fillOpacity": 0.4,
                "strokeColor": "#32cd32",
                "strokeWidth": 2
            }
            
            # Use optimized geometry creation
            optimized_feature = create_zoom_optimized_geojson(buildable_union, buildable_properties)
            buildable_fc["features"].append(optimized_feature)

        # 11. Calculate total exclusions and boundary setback impact
        # Total exclusions = constraints + constraint setbacks (NOT boundary setback)
        total_exclusions_area = 0.0
        boundary_setback_impact = 0.0
        
        # Only calculate boundary setback impact if there's actually a setback
        if boundary_setback > 0:
            # Calculate setback impact as the difference between original and buffered boundary
            if boundary_buffer and boundary_buffer.is_valid and not boundary_buffer.is_empty:
                buffered_area = calc_acreage(boundary_buffer)
                boundary_setback_impact = boundary_area - buffered_area
            else:
                # If buffer failed, calculate approximate setback area
                # For small setbacks, this is approximately: perimeter * setback_distance
                boundary_setback_impact = 0.0
        else:
            boundary_setback_impact = 0.0  # No setback = no impact
        
        try:
            # Calculate exclusions area from the unioned constraints
            if excl_union and not excl_union.is_empty and excl_union.is_valid:
                excl_union_5070 = reproject_geoms([excl_union], "EPSG:4326", to5070)[0]
                total_exclusions_area = calc_acreage(excl_union_5070)
            else:
                # Calculate areas from the updated feature collections
                federal_wetlands_total_area = sum(feat["properties"]["areaAcres"] for feat in federal_wetland_fc["features"])
                local_wetlands_total_area = sum(feat["properties"]["areaAcres"] for feat in local_wetland_fc["features"])
                floodlands_total_area = sum(feat["properties"]["areaAcres"] for feat in floodland_fc["features"])
                water_bodies_total_area = sum(feat["properties"]["areaAcres"] for feat in water_body_fc["features"])
                buildings_total_area = sum(feat["properties"]["areaAcres"] for feat in buildings_fc["features"])
                roads_total_area = sum(feat["properties"]["areaAcres"] for feat in roads_fc["features"])  # Calculate actual road areas
                tree_canopy_total_area = sum(feat["properties"]["areaAcres"] for feat in tree_canopy_fc["features"])                
                
                total_exclusions_area = (
                    exclusion_area
                    + federal_wetlands_total_area
                    + local_wetlands_total_area
                    + floodlands_total_area  
                    + water_bodies_total_area
                    + buildings_total_area
                    + roads_total_area
                    + tree_canopy_total_area
                )
                logger.warning("Used fallback arithmetic calculation for total exclusions due to invalid union geometry")
            
        except Exception as e:
            logger.error(f"Error calculating exclusions area: {str(e)}")
            # Fallback to arithmetic sum (excluding boundary setback from total exclusions)
            federal_wetlands_total_area = sum(feat["properties"]["areaAcres"] for feat in federal_wetland_fc["features"])
            local_wetlands_total_area = sum(feat["properties"]["areaAcres"] for feat in local_wetland_fc["features"])
            floodlands_total_area = sum(feat["properties"]["areaAcres"] for feat in floodland_fc["features"])
            water_bodies_total_area = sum(feat["properties"]["areaAcres"] for feat in water_body_fc["features"])
            buildings_total_area = sum(feat["properties"]["areaAcres"] for feat in buildings_fc["features"])
            roads_total_area = sum(feat["properties"]["areaAcres"] for feat in roads_fc["features"])  # Calculate actual road areas
            tree_canopy_total_area = sum(feat["properties"]["areaAcres"] for feat in tree_canopy_fc["features"])            
            
            total_exclusions_area = (
                exclusion_area
                + federal_wetlands_total_area
                + local_wetlands_total_area
                + floodlands_total_area  
                + water_bodies_total_area
                + buildings_total_area
                + roads_total_area
                + tree_canopy_total_area
            )
            # Only recalculate if there's actually a setback
            if boundary_setback <= 0:
                boundary_setback_impact = 0.0

        # Ensure all values are valid numbers (not None or NaN)
        def safe_float(value):
            try:
                result = float(value) if value is not None else 0.0
                return result if not (result != result) else 0.0  # Check for NaN
            except (TypeError, ValueError):
                return 0.0

        # Exclusion derived from boundary minus buildable (summary exclusion)
        exclusion_from_boundary = max(boundary_area - buildable_area, 0.0)

        # Calculate final areas from feature collections (original constraint sizes)
        federal_wetlands_final_area = sum(feat["properties"]["areaAcres"] for feat in federal_wetland_fc["features"])
        local_wetlands_final_area = sum(feat["properties"]["areaAcres"] for feat in local_wetland_fc["features"])
        floodlands_final_area = sum(feat["properties"]["areaAcres"] for feat in floodland_fc["features"])
        water_bodies_final_area = sum(feat["properties"]["areaAcres"] for feat in water_body_fc["features"])
        transmission_final_area = sum(feat["properties"]["areaAcres"] for feat in transmission_fc["features"])
        buildings_final_area = sum(feat["properties"]["areaAcres"] for feat in buildings_fc["features"])
        roads_final_area = sum(feat["properties"]["areaAcres"] for feat in roads_fc["features"])  # Use calculated road areas
        tree_canopy_final_area = sum(feat["properties"]["areaAcres"] for feat in tree_canopy_fc["features"])  

        areas_acres = {
            "boundary":       safe_float(boundary_area),
            "exclusion":      safe_float(exclusion_from_boundary),
            "drawnExclusion": safe_float(exclusion_area),
            "federalWetlands": safe_float(federal_wetlands_final_area),
            "localWetlands":  safe_float(local_wetlands_final_area),
            "floodlands":     safe_float(floodlands_final_area),
            "waterBodies":    safe_float(water_bodies_final_area),
            "transmission":   safe_float(transmission_final_area),
            "buildings":      safe_float(buildings_final_area),
            "roads":          safe_float(roads_final_area),
            "treeCanopy":     safe_float(tree_canopy_final_area),
            "boundarySetback": safe_float(boundary_setback_impact),
            "buildable": safe_float(buildable_area)
        }

        # Drawn exclusions arrive as a GeometryCollection, which the callers'
        # styling loops skip because it has no "features" - so they never reached
        # the map or the KML export. Emit the cleaned, boundary-clipped shapes
        # that were actually subtracted.
        exclusion_feature_fc = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "geometry": mapping(geom),
                    "properties": {
                        "constraintType": "exclusion",
                        "areaAcres": safe_float(calc_acreage(geom5070)),
                    },
                }
                for geom, geom5070 in zip(e_clean, e5070)
                if geom and not geom.is_empty
            ],
        }

        return {
            "geojson": {
                "exclusion": exclusion_feature_fc,
                "federalWetlands": federal_wetland_fc,  # Changed to plural to match request
                "localWetlands": local_wetland_fc,      # Changed to plural to match request
                "floodlands": floodland_fc,             # Changed to plural to match request
                "waterBodies": water_body_fc,
                "transmission": transmission_fc,
                "distributionSolar": distribution_solar_fc,
                "distributionBess": distribution_bess_fc,
                "buildings": buildings_fc,
                "roads": roads_fc,
                "treeCanopy": tree_canopy_fc,
                "buildable": buildable_fc
            },
            "areasAcres": areas_acres
        }
    except Exception as e:
        logger.error(f"Error in compute_processed_aoi: {str(e)}")
        raise

# Add caching for expensive geometry operations
@lru_cache(maxsize=128)
def cached_union_geoms_key(geom_wkts: tuple, chunk_size: int = 50) -> str:
    """
    Cache key generator for union operations based on geometry WKT strings
    """
    return hash(geom_wkts + (chunk_size,))

def parallel_data_fetch(boundary_union: Union[Polygon, MultiPolygon], constraint_types: Dict[str, bool] = None, tree_canopy_threshold: int = 20) -> Dict[str, Any]:
    """
    Fetch constraint data in parallel for better performance
    Only fetch data for enabled constraint types
    
    Args:
        boundary_union: The unified boundary geometry
        constraint_types: Dictionary of constraint types and whether they're enabled
        
    Returns:
        Dictionary with all fetched constraint data
    """
    import concurrent.futures
    
    # Default to enabled constraint types
    if constraint_types is None:
        constraint_types = {
            "federalWetlands": True,
            "localWetlands": True,   # Enable local/state wetlands by default
            "floodlands": True,
            "waterBodies": True,
            "transmission": False,
            "distributionSolar": False,
            "distributionBess": False,
            "roads": True,
            "buildings": True,
            "treeCanopy": True
        }
    
    # Backward compatibility: if old "wetlands" constraint is used, map it to federalWetlands
    if "wetlands" in constraint_types:
        constraint_types["federalWetlands"] = constraint_types.get("wetlands", True)
        logger.info("Converting legacy 'wetlands' constraint to 'federalWetlands' for backward compatibility")
    
    union_wkb = boundary_union.wkb_hex
    
    def fetch_federal_wetlands():
        if constraint_types.get('federalWetlands', False):
            try:
                return clip_project_federal_wetlands(union_wkb)
            except Exception as e:
                logger.error(f"Error fetching federal wetlands: {str(e)}")
                return {"type": "FeatureCollection", "features": []}
        return {"type": "FeatureCollection", "features": []}
    
    def fetch_local_wetlands():
        if constraint_types.get('localWetlands', False):
            try:
                return clip_project_local_wetlands(union_wkb)
            except Exception as e:
                logger.error(f"Error fetching local wetlands: {str(e)}")
                return {"type": "FeatureCollection", "features": []}
        return {"type": "FeatureCollection", "features": []}
        

    
    def fetch_floodlands():
        if constraint_types.get('floodlands', False):
            try:
                return clip_project_floodlands(union_wkb)
            except Exception as e:
                logger.error(f"Error fetching floodlands: {str(e)}")
                return {"type": "FeatureCollection", "features": []}
        return {"type": "FeatureCollection", "features": []}
        
    def fetch_waterbodies():
        if constraint_types.get('waterBodies', False):
            try:
                return clip_project_waterbodies(union_wkb)
            except Exception as e:
                logger.error(f"Error fetching water bodies: {str(e)}")
                return {"type": "FeatureCollection", "features": []}
        return {"type": "FeatureCollection", "features": []}

    def fetch_transmission():
        if constraint_types.get('transmission', False):
            try:
                return clip_project_transmission(union_wkb)
            except Exception as e:
                logger.error(f"Error fetching transmission: {str(e)}")
                return {"type": "FeatureCollection", "features": []}
        return {"type": "FeatureCollection", "features": []}

    def fetch_distribution_solar():
        if constraint_types.get("distributionSolar", False):
            try:
                from app.api.v1.electric_infra import clip_project_distribution_lines
                return clip_project_distribution_lines(union_wkb, 1.0)
            except Exception as e:
                logger.error(f"Error fetching solar distribution lines: {str(e)}")
                return {"type": "FeatureCollection", "features": []}
        return {"type": "FeatureCollection", "features": []}

    def fetch_distribution_bess():
        if constraint_types.get("distributionBess", False):
            try:
                from app.api.v1.electric_infra import clip_project_bess_distribution_lines
                return clip_project_bess_distribution_lines(union_wkb, 1.0)
            except Exception as e:
                logger.error(f"Error fetching BESS distribution lines: {str(e)}")
                return {"type": "FeatureCollection", "features": []}
        return {"type": "FeatureCollection", "features": []}
    
    def fetch_roads():
        if constraint_types.get('roads', False):
            try:
                return clip_project_roads(union_wkb)
            except Exception as e:
                logger.error(f"Error fetching roads from DB: {str(e)}")
                return {"type": "FeatureCollection", "features": []}
        return {"type": "FeatureCollection", "features": []}
    
    def fetch_buildings():
        if constraint_types.get('buildings', False):
            try:
                return clip_project_buildings(union_wkb)
            except Exception as e:
                logger.error(f"Error fetching buildings from DB: {str(e)}")
                return {"type": "FeatureCollection", "features": []}
        return {"type": "FeatureCollection", "features": []}

    def fetch_tree_canopy():
        if constraint_types.get('treeCanopy', False):
            try:
                return clip_project_tree_canopy(union_wkb, canopy_threshold=tree_canopy_threshold)
            except Exception as e:
                logger.error(f"Error fetching tree canopy: {str(e)}")
                return {"type": "FeatureCollection", "features": []}
        return {"type": "FeatureCollection", "features": []}
    
    # Execute all fetches in parallel
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as executor:
        future_federal_wetlands = executor.submit(fetch_federal_wetlands)
        future_local_wetlands = executor.submit(fetch_local_wetlands)
        future_floodlands = executor.submit(fetch_floodlands)
        future_waterbodies = executor.submit(fetch_waterbodies)
        future_transmission = executor.submit(fetch_transmission)
        future_distribution_solar = executor.submit(fetch_distribution_solar)
        future_distribution_bess = executor.submit(fetch_distribution_bess)
        future_roads = executor.submit(fetch_roads)
        future_buildings = executor.submit(fetch_buildings)
        future_tree_canopy = executor.submit(fetch_tree_canopy)
        
        # Wait for all to complete
        federal_wetlands_fc = future_federal_wetlands.result()
        local_wetlands_fc = future_local_wetlands.result()
        floodlands_fc = future_floodlands.result()
        waterbodies_fc = future_waterbodies.result()
        transmission_fc = future_transmission.result()
        distribution_solar_fc = future_distribution_solar.result()
        distribution_bess_fc = future_distribution_bess.result()
        roads_fc = future_roads.result()
        buildings_fc = future_buildings.result()
        tree_canopy_fc = future_tree_canopy.result()
    
    logger.info(f"Parallel data fetch completed: {len(federal_wetlands_fc['features'])} federal wetlands, {len(local_wetlands_fc['features'])} local wetlands, {len(floodlands_fc['features'])} floodlands, {len(waterbodies_fc['features'])} water bodies, {len(transmission_fc['features'])} transmission, {len(roads_fc['features'])} roads, {len(buildings_fc['features'])} buildings")
    
    return {
        "federalWetlands": federal_wetlands_fc,
        "localWetlands": local_wetlands_fc,
        "floodlands": floodlands_fc,
        "waterBodies": waterbodies_fc,
        "transmission": transmission_fc,
        "distributionSolar": distribution_solar_fc,
        "distributionBess": distribution_bess_fc,
        "roads": roads_fc,
        "buildings": buildings_fc,
        "treeCanopy": tree_canopy_fc
    }

def clip_raster_to_polygons(
    geom,                   # now accepts a Shapely geometry
    geom_crs='EPSG:4326'   # CRS of that geometry
):
    """
    Clip the raster stored in PostGIS to the polygon(s) in `polygon_path`,
    polygonize, clip to boundary, split into slope classes, union them,
    compute area in acres, smooth, and optionally save to GeoJSON.
    """
    # 1) Load your boundary polygons
    union_geom = unary_union([geom]) if geom.geom_type != 'MultiPolygon' else geom

    # 2) Fetch clipped raster array + metadata from PostGIS
    arr, meta = clip_raster_by_geom(union_geom, geom_crs=geom_crs)

    # 4) Polygonize the clipped raster
    band = arr[0]
    mask_arr = band != meta['nodata']
    shapes_gen = shapes(band, mask=mask_arr, transform=meta['transform'])

    geoms, vals = [], []
    for geom_dict, val in shapes_gen:
        geoms.append(shape(geom_dict))
        vals.append(val)

    gdf = gpd.GeoDataFrame({'value': vals}, geometry=geoms, crs=meta['crs'])

    # 5) Clip vector to original boundary if needed
    boundary_gdf = gpd.GeoDataFrame(
        geometry=[union_geom],
        crs=geom_crs
    )
    # Reproject that boundary into the raster‐clip CRS
    boundary_gdf = boundary_gdf.to_crs(meta['crs'])
    # Finally, cut out any polygons outside the true boundary
    gdf_clipped = gpd.clip(gdf, boundary_gdf)

    # 6) Compute area in acres in equal-area
    aea = gdf_clipped.to_crs('EPSG:5070')
    aea['areaAcreage'] = aea.geometry.area * 0.000247105

    # 7) Classify slope
    bins  = [0, 10, 15, np.inf]
    labels= ['<10%', '10-15%', '>15%']
    aea['slopeCategory'] = pd.cut(aea['value'], bins=bins, labels=labels, right=False)

    # 8) Union & summarize by category
    def union_category(df, cat):
        dfc = df[df['slopeCategory']==cat]
        if dfc.empty:
            return gpd.GeoDataFrame(
                {'slopeCategory':[cat],'areaAcreage':[0.0]},
                geometry=[None], crs=df.crs
            )
        union_geom = unary_union(dfc.geometry)
        total_ac  = dfc['areaAcreage'].sum()
        return gpd.GeoDataFrame(
            {'slopeCategory':[cat],'areaAcreage':[total_ac]},
            geometry=[union_geom], crs=df.crs
        )

    gdf_lt10   = union_category(aea, '<10%')
    gdf_10_15  = union_category(aea, '10-15%')
    gdf_gt15   = union_category(aea, '>15%')

    # 9) Smooth edges
    gdf_lt10  = smooth_polygons(gdf_lt10, 40)
    gdf_10_15 = smooth_polygons(gdf_10_15, 40)
    gdf_gt15  = smooth_polygons(gdf_gt15, 40)

    # build unified geometries
    lt10_union   = unary_union(gdf_lt10.geometry)
    ten15_union  = unary_union(gdf_10_15.geometry)

    # subtract <10% area from 10-15%
    gdf_10_15['geometry'] = gdf_10_15.geometry.map(lambda geom: geom.difference(lt10_union) if geom is not None else None)
    # subtract both <10% and 10-15% from >15%
    gdf_gt15['geometry'] = gdf_gt15.geometry.map(
        lambda geom: geom.difference(lt10_union.union(ten15_union)) if geom is not None else None
    )

    # add the constant constraintType property
    for df in (gdf_lt10, gdf_10_15, gdf_gt15):
        df['constraintType'] = 'topography_analysis'

    # 10) Reproject outputs back to WGS84
    gdf_lt10  = gdf_lt10.to_crs('EPSG:4326')
    gdf_10_15 = gdf_10_15.to_crs('EPSG:4326')
    gdf_gt15  = gdf_gt15.to_crs('EPSG:4326')

    # 11) Explode any MultiPolygons into single Polygons
    #     (index_parts=False keeps your original area_ac & properties)
    gdf_lt10   = gdf_lt10.explode(index_parts=False).reset_index(drop=True)
    gdf_10_15  = gdf_10_15.explode(index_parts=False).reset_index(drop=True)
    gdf_gt15   = gdf_gt15.explode(index_parts=False).reset_index(drop=True)

    return gdf_lt10, gdf_10_15, gdf_gt15
