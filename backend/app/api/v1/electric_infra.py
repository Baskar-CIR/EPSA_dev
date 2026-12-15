from typing import Any, Dict, List
from sqlalchemy import text
from sqlalchemy.exc import OperationalError, DatabaseError, DisconnectionError
from app.core.database import get_db
from app.services.section_data_source_resolver import section_data_source_resolver
import logging
from contextlib import contextmanager
import time
import psycopg2
from shapely.geometry import shape
from shapely.ops import unary_union
from shapely.wkb import loads as load_wkb
from shapely.ops import transform
from pyproj import Transformer
from concurrent.futures import ThreadPoolExecutor, as_completed
from decimal import Decimal
from datetime import date, datetime

# Set up logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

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

def clip_project_transmission_lines(boundary_wkb_hex: str, miles: float, order_by_distance: bool = False, center_lat: float = None, center_lng: float = None) -> Dict[str, Any]:
    """
    Clip transmission lines from transmission_lines_june2025 table within specified radius.
    
    Args:
        boundary_wkb_hex: WKB hex string of the project boundary
        miles: Search radius in miles
        order_by_distance: Whether to order results by distance from project boundary
        
    Returns:
        GeoJSON FeatureCollection with transmission lines and distance_from_edge property
    """
    # convert miles → meters (for buffer in EPSG:3857)
    buffer_m = miles * 1609.34
    transmission_table = section_data_source_resolver.get_table_sync(
        "US",
        "electrical",
        "transmission_lines",
    )

    # Use provided center coordinates or calculate from boundary
    if center_lat is not None and center_lng is not None:
        sql = text(f"""
        WITH 
          aoi AS (
            SELECT 
              ST_SetSRID(
                ST_GeomFromWKB(decode(:wkb, 'hex')),
                4326
              ) AS geom
          ),
          centroid AS (
            SELECT ST_SetSRID(ST_MakePoint(:center_lng, :center_lat), 4326) AS geom
          ),
          buffer_3857 AS (
            SELECT ST_Buffer(
                     ST_Transform(centroid.geom, 3857),
                     :buffer_m
                   ) AS geom_3857
            FROM centroid
          ),
          search_area AS (
            SELECT ST_Transform(geom_3857, 4326) AS geom
            FROM buffer_3857
          ),
          intersecting_lines AS (
            SELECT 
              t.*,
              ST_Distance(
                ST_Transform(ST_Boundary(aoi.geom), 5070),
                ST_Transform(t.geom, 5070)
              ) / 1609.34 AS distance_from_edge
            FROM {transmission_table} t
            JOIN search_area s ON ST_Intersects(t.geom, s.geom)
            JOIN aoi ON true
            WHERE ST_IsValid(t.geom)
          )
        SELECT jsonb_build_object(
          'type', 'FeatureCollection',
          'features', COALESCE(jsonb_agg(
            jsonb_build_object(
              'type', 'Feature',
              'geometry', ST_AsGeoJSON(geom)::jsonb,
              'properties', to_jsonb(intersecting_lines) - 'geom'
            ) ORDER BY CASE WHEN :order_by_distance THEN distance_from_edge END
          ), '[]'::jsonb)
        ) AS geojson
        FROM intersecting_lines
        """)
    else:
        # Fallback to original query using ST_Centroid
        sql = text(f"""
        WITH 
          aoi AS (
            SELECT 
              ST_SetSRID(
                ST_GeomFromWKB(decode(:wkb, 'hex')),
                4326
              ) AS geom
          ),
          centroid AS (
            SELECT ST_Centroid(geom) AS geom FROM aoi
          ),
          buffer_3857 AS (
            SELECT ST_Buffer(
                     ST_Transform(centroid.geom, 3857),
                     :buffer_m
                   ) AS geom_3857
            FROM centroid
          ),
          search_area AS (
            SELECT ST_Transform(geom_3857, 4326) AS geom
            FROM buffer_3857
          ),
          intersecting_lines AS (
            SELECT 
              t.*,
              ST_Distance(
                ST_Transform(ST_Boundary(aoi.geom), 5070),
                ST_Transform(t.geom, 5070)
              ) / 1609.34 AS distance_from_edge
            FROM {transmission_table} t
            JOIN search_area s ON ST_Intersects(t.geom, s.geom)
            JOIN aoi ON true
            WHERE ST_IsValid(t.geom)
          )
        SELECT jsonb_build_object(
          'type', 'FeatureCollection',
          'features', COALESCE(jsonb_agg(
            jsonb_build_object(
              'type', 'Feature',
              'geometry', ST_AsGeoJSON(geom)::jsonb,
              'properties', to_jsonb(intersecting_lines) - 'geom'
            ) ORDER BY CASE WHEN :order_by_distance THEN distance_from_edge END
          ), '[]'::jsonb)
        ) AS geojson
        FROM intersecting_lines
        """)

    try:
        with get_db_connection_with_retry() as conn:
            logger.info(f"Selecting transmission lines within {miles}-mile radius, ordered by distance: {order_by_distance}")
            params = {
                "wkb": boundary_wkb_hex, 
                "buffer_m": buffer_m,
                "order_by_distance": order_by_distance
            }
            if center_lat is not None and center_lng is not None:
                params.update({
                    "center_lat": center_lat,
                    "center_lng": center_lng
                })
            
            result = conn.execute(sql, params).scalar()
            geojson = result or {"type": "FeatureCollection", "features": []}

            logger.info(f"Got {len(geojson['features'])} transmission lines back from DB")
            return geojson

    except DatabaseConnectionError:
        logger.error("Database connection failed during transmission-lines clipping")
        raise
    except Exception as e:
        logger.error(f"Error in clip_project_transmission_lines: {e}")
        raise DataProcessingError(f"Failed to process transmission lines: {e}")

def clip_project_distribution_lines(boundary_wkb_hex: str, miles: float, center_lat: float = None, center_lng: float = None) -> Dict[str, Any]:
    """
    Clip distribution lines handling mixed geometry types and dissolving MULTILINESTRING 
    features with same attributes.
    
    Args:
        boundary_wkb_hex: WKB hex string of the project boundary
        miles: Search radius in miles
        
    Returns:
        GeoJSON FeatureCollection with distribution lines and distance_from_edge property
    """
    # convert miles → meters (for EPSG:3857)
    buffer_m = miles * 1609.34
    distribution_table = section_data_source_resolver.get_table_sync(
        "US",
        "electrical",
        "distribution_lines",
    )

    # 1-mile search area = buffer outward from the project AOI (not a pin-centered circle).
    sql = text(f"""
        WITH 
          aoi AS (
            SELECT ST_SetSRID(
                     ST_GeomFromWKB(decode(:wkb, 'hex')),
                     4326
                   ) AS geom
          ),
          search_area AS (
            SELECT ST_Transform(
              ST_Buffer(ST_Transform(ST_MakeValid(aoi.geom), 3857), :buffer_m),
              4326
            ) AS geom
            FROM aoi
          ),
          intersecting_geom AS (
            SELECT 
              d.owner_name,
              d.raw_data,
              d.geom AS geometry,
              ST_Distance(
                ST_Transform(aoi.geom, 5070),
                ST_Transform(d.geom, 5070)
              ) / 1609.34 AS distance_from_edge
            FROM {distribution_table} d
            JOIN search_area s ON ST_Intersects(d.geom, s.geom)
            CROSS JOIN aoi
            WHERE ST_IsValid(d.geom)
            ORDER BY distance_from_edge
          )
        SELECT jsonb_build_object(
          'type', 'FeatureCollection',
          'features', COALESCE(jsonb_agg(
            jsonb_build_object(
              'type', 'Feature',
              'geometry', ST_AsGeoJSON(geometry)::jsonb,
              'properties', (
                COALESCE(raw_data, '{{}}'::jsonb)
                - ARRAY['id', 'geom', 'geometry', 'geom_type', 'has_geojson', 'distance_from_edge']
              ) || jsonb_build_object(
                'owner_name', owner_name,
                'distance_from_edge', distance_from_edge
              )
            ) ORDER BY distance_from_edge
          ), '[]'::jsonb)
        ) AS geojson
        FROM intersecting_geom
        """)

    try:
        with get_db_connection_with_retry() as conn:
            logger.info(f"Selecting all distribution lines that intersect the {miles}-mile search area")
            params = {"wkb": boundary_wkb_hex, "buffer_m": buffer_m}
            result = conn.execute(sql, params).scalar()
            geojson = result or {"type": "FeatureCollection", "features": []}

            # Debug logging
            feature_count = len(geojson.get('features', []))
            debug_info = geojson.get('debug_info', {})
            logger.info(f"Got {feature_count} distribution lines back from DB")
            logger.info(f"Debug info: {debug_info}")
            
            # Log first feature for debugging
            if feature_count > 0:
                first_feature = geojson['features'][0]
                props = first_feature.get('properties', {})
                logger.info(f"First feature has geometry: {first_feature.get('geometry') is not None}")
                logger.info(f"First feature properties keys: {list(props.keys())}")
                logger.info(f"First feature owner_name: {props.get('owner_name')}")
                logger.info(f"First feature distance_from_edge: {props.get('distance_from_edge')}")
            
            return geojson

    except DatabaseConnectionError:
        logger.error("Database connection failed during distribution-lines clipping")
        raise
    except Exception as e:
        logger.error(f"Error in clip_project_distribution_lines: {e}")
        raise DataProcessingError(f"Failed to process distribution lines: {e}")


def clip_project_bess_distribution_lines(
    boundary_wkb_hex: str, miles: float, center_lat: float = None, center_lng: float = None
) -> Dict[str, Any]:
    """Clip BESS distribution lines (charging/discharging) within radius; merge `raw` jsonb into properties."""
    buffer_m = miles * 1609.34
    bess_table = section_data_source_resolver.get_table_sync(
        "US",
        "electrical",
        "bess_distribution_lines",
    )

    # One feature per line: same feeder + owner + category, or touching pieces
    # when the feeder id is empty. Attributes come from the nearest piece.
    sql = text(f"""
        WITH
          aoi AS (
            SELECT ST_SetSRID(ST_GeomFromWKB(decode(:wkb, 'hex')), 4326) AS geom
          ),
          search_area AS (
            SELECT ST_Transform(
              ST_Buffer(ST_Transform(ST_MakeValid(aoi.geom), 3857), :buffer_m),
              4326
            ) AS geom
            FROM aoi
          ),
          intersecting_geom AS (
            SELECT
              b.owner_name,
              b.sub_category,
              b.raw,
              b.geom AS geometry,
              LOWER(COALESCE(
                NULLIF(TRIM(b.category), ''),
                NULLIF(TRIM(LOWER(b.raw->>'category')), ''),
                NULLIF(TRIM(LOWER(b.raw->>'Category')), ''),
                ''
              )) AS resolved_category,
              ST_Distance(
                ST_Transform(aoi.geom, 5070),
                ST_Transform(b.geom, 5070)
              ) / 1609.34 AS distance_from_edge,
              COALESCE(
                NULLIF(TRIM(b.raw->>'feeder_circuit_designation_file'), ''),
                NULLIF(TRIM(b.raw->>'feeder_id'), ''),
                NULLIF(TRIM(b.raw->>'circuit_id'), ''),
                ''
              ) AS feeder_key
            FROM {bess_table} b
            JOIN search_area s ON ST_Intersects(b.geom, s.geom)
            CROSS JOIN aoi
            WHERE ST_IsValid(b.geom)
          ),
          clustered AS (
            SELECT
              *,
              ST_ClusterDBSCAN(geometry, 0, 1) OVER (
                PARTITION BY COALESCE(owner_name, ''), resolved_category, feeder_key
              ) AS cluster_id
            FROM intersecting_geom
          ),
          keyed AS (
            SELECT
              *,
              CASE
                WHEN feeder_key <> '' THEN feeder_key
                ELSE 'cluster:' || cluster_id::text
              END AS line_key
            FROM clustered
          ),
          grouped AS (
            SELECT
              COALESCE(owner_name, '') AS owner_name,
              resolved_category,
              COUNT(*)::int AS segment_count,
              MIN(distance_from_edge) AS distance_from_edge,
              (array_agg(sub_category ORDER BY distance_from_edge))[1] AS sub_category,
              (array_agg(raw ORDER BY distance_from_edge))[1] AS raw,
              (array_agg(feeder_key ORDER BY distance_from_edge))[1] AS feeder_key,
              CASE
                WHEN COUNT(*) FILTER (
                  WHERE GeometryType(geometry) IN ('LINESTRING', 'MULTILINESTRING')
                ) > 0
                THEN ST_LineMerge(
                  ST_UnaryUnion(ST_Collect(ST_CollectionExtract(geometry, 2)))
                )
                ELSE ST_UnaryUnion(ST_Collect(geometry))
              END AS geometry
            FROM keyed
            GROUP BY COALESCE(owner_name, ''), resolved_category, line_key
          )
        SELECT jsonb_build_object(
          'type', 'FeatureCollection',
          'features', COALESCE(jsonb_agg(
            jsonb_build_object(
              'type', 'Feature',
              'geometry', ST_AsGeoJSON(geometry)::jsonb,
              'properties', (
                COALESCE(raw, '{{}}'::jsonb)
                - ARRAY['geom', 'geometry', 'owner_name', 'category', 'sub_category', 'distance_from_edge', 'segment_count']
              ) || jsonb_build_object(
                'owner_name', NULLIF(owner_name, ''),
                'category', resolved_category,
                'sub_category', sub_category,
                'distance_from_edge', distance_from_edge,
                'segment_count', segment_count
              ) || CASE
                WHEN feeder_key <> '' THEN jsonb_build_object(
                  'feeder_circuit_designation_file', feeder_key
                )
                ELSE '{{}}'::jsonb
              END
            ) ORDER BY distance_from_edge
          ), '[]'::jsonb)
        ) AS geojson
        FROM grouped
        WHERE geometry IS NOT NULL AND NOT ST_IsEmpty(geometry)
        """)

    try:
        with get_db_connection_with_retry() as conn:
            logger.info(f"Selecting BESS distribution lines within {miles}-mile radius")
            params: Dict[str, Any] = {"wkb": boundary_wkb_hex, "buffer_m": buffer_m}
            result = conn.execute(sql, params).scalar()
            geojson = result or {"type": "FeatureCollection", "features": []}
            for feature in geojson.get("features", []):
                props = feature.get("properties") or {}
                cat = str(props.get("category") or "").strip().lower()
                if not cat:
                    sub = str(props.get("sub_category") or "").lower()
                    if "discharg" in sub:
                        props["category"] = "discharging"
                    elif "charg" in sub:
                        props["category"] = "charging"
                else:
                    if "discharg" in cat:
                        props["category"] = "discharging"
                    elif "charg" in cat:
                        props["category"] = "charging"
                    else:
                        props["category"] = cat
                feature["properties"] = props
            features = geojson.get("features") or []
            total_segments = 0
            charging_segments = 0
            discharging_segments = 0
            for feature in features:
                props = feature.get("properties") or {}
                try:
                    count = int(props.get("segment_count") or 1)
                except (TypeError, ValueError):
                    count = 1
                total_segments += count
                if props.get("category") == "discharging":
                    discharging_segments += count
                elif props.get("category") == "charging":
                    charging_segments += count
            geojson["total_segments"] = total_segments
            geojson["charging_segments"] = charging_segments
            geojson["discharging_segments"] = discharging_segments
            geojson["line_count"] = len(features)
            logger.info(
                "Got %s BESS lines (%s segments) within %s mile",
                len(features),
                total_segments,
                miles,
            )
            return geojson
    except DatabaseConnectionError:
        logger.error("Database connection failed during BESS distribution-lines clipping")
        raise
    except Exception as e:
        logger.error(f"Error in clip_project_bess_distribution_lines: {e}")
        raise DataProcessingError(f"Failed to process BESS distribution lines: {e}")


def clip_project_substations(boundary_wkb_hex: str, miles: float, center_lat: float = None, center_lng: float = None) -> Dict[str, Any]:
    """
    Clip substations within specified radius, ordered by distance from project boundary.
    
    Args:
        boundary_wkb_hex: WKB hex string of the project boundary
        miles: Search radius in miles
        
    Returns:
        GeoJSON FeatureCollection with substations ordered by distance_from_edge
    """
    # convert miles → meters (for buffering in EPSG:3857)
    buffer_m = miles * 1609.34
    substations_table = section_data_source_resolver.get_table_sync(
        "US",
        "electrical",
        "substations",
    )

    # Use provided center coordinates or calculate from boundary
    if center_lat is not None and center_lng is not None:
        sql = text(f"""
        WITH 
          aoi AS (
            SELECT ST_SetSRID(
                     ST_GeomFromWKB(decode(:wkb, 'hex')),
                     4326
                   ) AS geom
          ),
          centroid AS (
            SELECT ST_SetSRID(ST_MakePoint(:center_lng, :center_lat), 4326) AS geom
          ),
          buffer_3857 AS (
            SELECT ST_Buffer(
                     ST_Transform(centroid.geom, 3857),
                     :buffer_m
                   ) AS geom_3857
            FROM centroid
          ),
          search_area AS (
            SELECT ST_Transform(geom_3857, 4326) AS geom
            FROM buffer_3857
          ),
          intersecting_substations AS (
            SELECT 
              s.name,
              s.substation,
              s.frequency,
              s.operator,
              s.max_volt,
              s.min_volt,
              s.geom,
              ST_Distance(
                ST_Transform(ST_Boundary(aoi.geom), 5070),
                ST_Transform(s.geom, 5070)
              ) / 1609.34 AS distance_from_edge
            FROM {substations_table} s
            JOIN search_area sa ON ST_Intersects(s.geom, sa.geom)
            JOIN aoi ON true
            WHERE ST_IsValid(s.geom)
          )
        SELECT jsonb_build_object(
          'type', 'FeatureCollection',
          'features', COALESCE(jsonb_agg(
            jsonb_build_object(
              'type', 'Feature',
              'geometry', ST_AsGeoJSON(geom)::jsonb,
              'properties', to_jsonb(intersecting_substations) - 'geom'
            ) ORDER BY distance_from_edge
          ), '[]'::jsonb)
        ) AS geojson
        FROM intersecting_substations
        """)
    else:
        # Fallback to original query using ST_Centroid
        sql = text(f"""
        WITH 
          aoi AS (
            SELECT ST_SetSRID(
                     ST_GeomFromWKB(decode(:wkb, 'hex')),
                     4326
                   ) AS geom
          ),
          centroid AS (
            SELECT ST_Centroid(geom) AS geom FROM aoi
          ),
          buffer_3857 AS (
            SELECT ST_Buffer(
                     ST_Transform(centroid.geom, 3857),
                     :buffer_m
                   ) AS geom_3857
            FROM centroid
          ),
          search_area AS (
            SELECT ST_Transform(geom_3857, 4326) AS geom
            FROM buffer_3857
          ),
          intersecting_substations AS (
            SELECT 
              s.name,
              s.substation,
              s.frequency,
              s.operator,
              s.max_volt,
              s.min_volt,
              s.geom,
              ST_Distance(
                ST_Transform(ST_Boundary(aoi.geom), 5070),
                ST_Transform(s.geom, 5070)
              ) / 1609.34 AS distance_from_edge
            FROM {substations_table} s
            JOIN search_area sa ON ST_Intersects(s.geom, sa.geom)
            JOIN aoi ON true
            WHERE ST_IsValid(s.geom)
          )
        SELECT jsonb_build_object(
          'type', 'FeatureCollection',
          'features', COALESCE(jsonb_agg(
            jsonb_build_object(
              'type', 'Feature',
              'geometry', ST_AsGeoJSON(geom)::jsonb,
              'properties', to_jsonb(intersecting_substations) - 'geom'
            ) ORDER BY distance_from_edge
          ), '[]'::jsonb)
        ) AS geojson
        FROM intersecting_substations
        """)

    try:
        logger.info(f"Selecting substations within {miles}-mile radius, ordered by distance")
        with get_db_connection_with_retry() as conn:
            params = {"wkb": boundary_wkb_hex, "buffer_m": buffer_m}
            if center_lat is not None and center_lng is not None:
                params.update({
                    "center_lat": center_lat,
                    "center_lng": center_lng
                })
            
            result = conn.execute(sql, params).scalar()
            geojson = result or {"type": "FeatureCollection", "features": []}

            logger.info(f"Got {len(geojson['features'])} substations back from DB")
            return geojson
    except DatabaseConnectionError:
        logger.error("Database connection failed during substations clipping")
        raise
    except Exception as e:
        logger.error(f"Error in clip_project_substations: {e}")
        raise DataProcessingError(f"Failed to process substations: {e}")

def calculate_gen_tie_distance(transmission_lines: Dict[str, Any], aoi_boundary: Any) -> float:
    """
    Calculate the tentative gen-tie distance for large projects.
    
    Args:
        transmission_lines: GeoJSON of transmission lines
        aoi_boundary: Shapely geometry of project boundary
        
    Returns:
        Gen-tie distance in miles
    """
    if not transmission_lines.get('features'):
        return 0.0
    
    # Find the nearest transmission line
    nearest_line = transmission_lines['features'][0]  # Already ordered by distance
    gen_tie_distance = nearest_line['properties'].get('distance_from_edge', 0.0)
    
    logger.info(f"Calculated gen-tie distance: {gen_tie_distance:.2f} miles")
    return gen_tie_distance

def area_to_mw_ac(acres: float) -> float:
    """
    Convert a land area in acres to its approximate solar capacity in MW-AC.

    The calculation uses:
      1. DC capacity: assume 1 MW DC requires 4 acres  →  MW_DC = acres / 4
      2. AC derate: DC-to-AC ratio of 1.3          →  MW_AC = MW_DC / 1.3

    Args:
        acres: The site area in acres.

    Returns:
        The estimated capacity in MW-AC.

    Raises:
        ValueError: if acres is negative.
    """
    if acres < 0:
        raise ValueError(f"Area must be non-negative, got {acres}")

    # step 1: compute DC capacity
    mw_dc = acres / 4.0

    # step 2: apply DC→AC derate factor
    mw_ac = mw_dc / 1.3

    return mw_ac

def get_service_territories(boundary_wkb_hex: str) -> Dict[str, Any]:
    """
    Find electric retail service territories that intersect with the project boundary.
    
    Args:
        boundary_wkb_hex: WKB hex string of the project boundary
        
    Returns:
        GeoJSON FeatureCollection with intersecting service territories
    """
    service_territory_table = section_data_source_resolver.get_table_sync(
        "US",
        "electrical",
        "service_territory",
    )
    sql = text(f"""
    WITH 
      aoi AS (
        SELECT 
          ST_SetSRID(
            ST_GeomFromWKB(decode(:wkb, 'hex')),
            4326
          ) AS geom
      ),
      cands AS (
        -- Use the spatial index to narrow down candidate territories first.
        -- This keeps any geometry repair work bounded to a small set.
        SELECT st.*
        FROM {service_territory_table} st
        JOIN aoi ON st.geom && aoi.geom
      ),
      cleaned AS (
        -- Some service territory geometries are invalid but still spatially meaningful.
        -- ST_IsValid(st.geom) would filter them out entirely; instead, repair only invalid candidates.
        -- ST_Buffer(geom, 0) is a common and generally faster polygon repair than ST_MakeValid.
        SELECT
          cands.*,
          CASE
            WHEN ST_IsValid(cands.geom) THEN cands.geom
            ELSE ST_Buffer(cands.geom, 0)
          END AS geom_clean
        FROM cands
      ),
      intersecting_territories AS (
        SELECT 
          cleaned.*,
          ST_Area(ST_Intersection(cleaned.geom_clean, aoi.geom)) / ST_Area(aoi.geom) * 100 AS coverage_percent
        FROM cleaned
        JOIN aoi ON ST_Intersects(cleaned.geom_clean, aoi.geom)
        WHERE ST_IsValid(aoi.geom) AND NOT ST_IsEmpty(cleaned.geom_clean)
      )
    SELECT jsonb_build_object(
      'type', 'FeatureCollection',
      'features', COALESCE(jsonb_agg(
        jsonb_build_object(
          'type', 'Feature',
          'geometry', ST_AsGeoJSON(geom_clean)::jsonb,
          'properties', to_jsonb(intersecting_territories) - 'geom' - 'geom_clean'
        ) ORDER BY coverage_percent DESC
      ), '[]'::jsonb)
    ) AS geojson
    FROM intersecting_territories
    """)

    try:
        with get_db_connection_with_retry() as conn:
            logger.info("Selecting intersecting service territories")
            result = conn.execute(sql, {"wkb": boundary_wkb_hex}).scalar()
            geojson = result or {"type": "FeatureCollection", "features": []}

            logger.info(f"Got {len(geojson['features'])} intersecting service territories back from DB")
            
            # Add debug information
            for i, feature in enumerate(geojson['features']):
                props = feature.get('properties', {})
                logger.info(f"Territory {i+1}: {props.get('service_territory_name')} - Coverage: {props.get('coverage_percent', 0):.1f}%")

            return geojson

    except DatabaseConnectionError:
        logger.error("Database connection failed during service territory lookup")
        raise
    except Exception as e:
        logger.error(f"Error in get_service_territories: {e}")
        raise DataProcessingError(f"Failed to process service territories: {e}")

def _fetch_infrastructure_parallel(infrastructure_type: str, boundary_wkb_hex: str, center_lat: float, center_lng: float, *args) -> Dict[str, Any]:
    """
    Helper function to fetch infrastructure data in parallel threads.
    
    Args:
        infrastructure_type: Type of infrastructure ('transmission', 'distribution', 'substations')
        boundary_wkb_hex: WKB hex string of project boundary
        *args: Additional arguments specific to infrastructure type
    
    Returns:
        Dictionary with infrastructure type and result data
    """
    try:
        if infrastructure_type == "transmission":
            miles, order_by_distance = args
            result = clip_project_transmission_lines(boundary_wkb_hex, miles, order_by_distance, center_lat, center_lng)
        elif infrastructure_type == "distribution":
            miles = args[0]
            result = clip_project_distribution_lines(boundary_wkb_hex, miles, center_lat, center_lng)
        elif infrastructure_type == "bess_distribution":
            miles = args[0]
            result = clip_project_bess_distribution_lines(boundary_wkb_hex, miles, center_lat, center_lng)
        elif infrastructure_type == "substations":
            miles = args[0]
            result = clip_project_substations(boundary_wkb_hex, miles, center_lat, center_lng)
        else:
            raise ValueError(f"Unknown infrastructure type: {infrastructure_type}")
        
        return {
            "type": infrastructure_type,
            "args": args,
            "result": result,
            "success": True,
            "error": None
        }
    except Exception as e:
        logger.error(f"Error fetching {infrastructure_type}: {e}")
        return {
            "type": infrastructure_type,
            "args": args,
            "result": {"type": "FeatureCollection", "features": []},
            "success": False,
            "error": str(e)
        }

def fetch_interconnection_queue_data(state_code: str, county_name: str) -> List[Dict[str, Any]]:
    """
    Fetch interconnection queue rows for the given state/county.
    Table name comes from country sectionDataSources (electrical.interconnection_queue).
    """
    queue_table = section_data_source_resolver.get_table_sync(
        "US",
        "electrical",
        "interconnection_queue",
    )
    sql = text(f"""
        SELECT *
        FROM {queue_table}
        WHERE state  = :state_code
          AND county = :county_name
    """)
    try:
        with get_db_connection_with_retry() as conn:
            logger.info(f"Querying interconnection queue for {county_name}, {state_code}")
            result = conn.execute(sql, {
                "state_code": state_code,
                "county_name": county_name
            })
            raw_rows = [row._mapping for row in result.fetchall()]
            rows = []
            for row in raw_rows:
                clean_row = {}
                for k, v in row.items():
                    # JSON‐serialize Decimal → float
                    if isinstance(v, Decimal):
                        clean_row[k] = float(v)
                    # JSON‐serialize date/datetime → ISO string
                    elif isinstance(v, (date, datetime)):
                        clean_row[k] = v.isoformat()
                    else:
                        clean_row[k] = v
                rows.append(clean_row)
            logger.info(f"Retrieved {len(rows)} interconnection records")
            return rows
    except DatabaseConnectionError:
        logger.error("Database connection failed during interconnection-queue fetch")
        raise
    except Exception as e:
        logger.error(f"Error fetching interconnection queue data: {e}")
        raise DataProcessingError(f"Failed to fetch interconnection queue data: {e}")

def fetch_electricity_price_data(state_code: str) -> Dict[str, Any]:
    """
    Fetch average electricity price data for a state and USA from eia_monthly_average_electricity_price table.
    
    Args:
        state_code: Two-letter state code (e.g., "TN")
        
    Returns:
        Dictionary with state and USA price data by sector
    """
    try:
        with get_db_connection_with_retry() as db:
            eia_prices_table = section_data_source_resolver.get_table_sync(
                "US",
                "electrical",
                "eia_prices",
            )
            # Get the most recent period for both state and USA
            sql = text(f"""
                SELECT 
                    period,
                    stateid,
                    "stateDescription",
                    sectorid,
                    "sectorName",
                    price
                FROM {eia_prices_table}
                WHERE (stateid = :state_code OR stateid = 'US')
                AND period = (
                    SELECT MAX(period)
                    FROM {eia_prices_table}
                    WHERE stateid = :state_code OR stateid = 'US'
                )
                ORDER BY stateid, sectorid
            """)
            
            result = db.execute(sql, {"state_code": state_code.upper()}).fetchall()
            
            if not result:
                logger.warning(f"No electricity price data found for state: {state_code}")
                return {
                    "period": None,
                    "state_code": state_code.upper(),
                    "state_description": None,
                    "state_data": [],
                    "usa_data": []
                }
            
            # Organize data by state and USA
            state_data = []
            usa_data = []
            period = None
            state_description = None
            
            for row in result:
                if not period:
                    period = row.period
                
                price_entry = {
                    "sector_id": row.sectorid,
                    "sector_name": row.sectorName,
                    "price": float(row.price) if row.price is not None else None
                }
                
                if row.stateid == 'US':
                    usa_data.append(price_entry)
                else:
                    if not state_description:
                        state_description = row.stateDescription
                    state_data.append(price_entry)
            
            return {
                "period": period,
                "state_code": state_code.upper(),
                "state_description": state_description,
                "state_data": state_data,
                "usa_data": usa_data
            }
            
    except DatabaseConnectionError:
        raise
    except Exception as e:
        logger.error(f"Error fetching electricity price data: {e}")
        raise DataProcessingError(f"Failed to fetch electricity price data: {e}")

def electricinfra(
    buildable_geojson: Dict[str, Any],
    buildable_acreage: float,
    project_coordinates: List[float] = None
) -> Dict[str, Any]:
    """
    Computes electrical infrastructure analysis based on project capacity using parallel processing:
    
    Small Projects (< 10 MW AC):
      - Distribution Lines: 1-mile radius analysis
      - Transmission Lines: All lines within 5 miles ordered by distance
      - Substations: All substations within 5 miles ordered by distance
      
    Large Projects (≥ 10 MW AC):
      - Distribution Lines: 1-mile radius analysis
      - Transmission Lines: All lines within 5 miles ordered by distance
      - Substations: All substations within 5 miles ordered by distance
      - Gen-tie distance calculation
    """
    # Calculate project capacity
    try:
        mw_ac = area_to_mw_ac(buildable_acreage)
        logger.info(f"Project capacity: {mw_ac:.2f} MW AC")
    except Exception as e:
        raise DataProcessingError(f"Capacity calculation failed: {e}")

    # Build AOI geometry with repair
    try:
        from app.utils.geometry_repair import safe_unary_union
        
        shapes = [shape(f["geometry"]) for f in buildable_geojson["features"]]
        if not shapes:
            raise DataProcessingError("No buildable geometries provided")
        
        # Use safe union with geometry repair
        aoi_union = safe_unary_union(shapes)
        if aoi_union is None:
            raise DataProcessingError("Failed to create union geometry")
            
        boundary_wkb_hex = aoi_union.wkb_hex
    except Exception as e:
        raise DataProcessingError(f"Failed to union geometries: {e}")
    
    # 1-mile distribution/BESS clips use an AOI outward buffer (see clip SQL). Pin/centroid only
    # used for transmission/substation radius queries.
    center_point = aoi_union.centroid
    center_lat = float(center_point.y)
    center_lng = float(center_point.x)
    logger.info(
        f"AOI centroid for 5mi transmission/substation search: lat={center_lat}, lng={center_lng}"
    )
    if project_coordinates and len(project_coordinates) == 2:
        pin_lat = float(project_coordinates[0])
        pin_lng = float(project_coordinates[1])
        try:
            from shapely.geometry import Point

            pin_dist_mi = (
                center_point.distance(Point(pin_lng, pin_lat)) * 69.0
            )  # rough degrees→miles at US latitudes
            if pin_dist_mi > 0.25:
                logger.info(
                    f"Project pin is ~{pin_dist_mi:.2f} mi from AOI centroid; "
                    "electrical 1mi clips use AOI centroid (not pin)"
                )
        except Exception:
            pass

    # Get service territories first (applies to all project types)
    try:
        service_territories = get_service_territories(boundary_wkb_hex)
        logger.info(f"Found {len(service_territories['features'])} intersecting service territories")
    except Exception as e:
        logger.warning(f"Failed to get service territories: {e}")
        service_territories = {"type": "FeatureCollection", "features": []}

    # Initialize result structure
    result: Dict[str, Any] = {
        "capacity_mw_ac": mw_ac,
        "project_type": "small" if mw_ac < 10 else "large",
        "service_territories": service_territories
    }

    try:
        # Define infrastructure queries based on project type
        queries = []
        
        if mw_ac < 10:
            # SMALL PROJECT QUERIES
            logger.info("Processing small project electrical infrastructure with parallel queries")
            queries = [
                ("distribution", boundary_wkb_hex, center_lat, center_lng, 1.0),
                ("bess_distribution", boundary_wkb_hex, center_lat, center_lng, 1.0),
                ("transmission", boundary_wkb_hex, center_lat, center_lng, 5.0, True),
                ("substations", boundary_wkb_hex, center_lat, center_lng, 5.0),
            ]
        else:
            # LARGE PROJECT QUERIES
            logger.info("Processing large project electrical infrastructure with parallel queries")
            queries = [
                ("distribution", boundary_wkb_hex, center_lat, center_lng, 1.0),
                ("bess_distribution", boundary_wkb_hex, center_lat, center_lng, 1.0),
                ("transmission", boundary_wkb_hex, center_lat, center_lng, 5.0, True),
                ("substations", boundary_wkb_hex, center_lat, center_lng, 5.0),
            ]

        # Execute queries in parallel
        query_results = {}
        with ThreadPoolExecutor(max_workers=4) as executor:
            # Submit all queries
            future_to_query = {}
            for query in queries:
                future = executor.submit(_fetch_infrastructure_parallel, *query)
                future_to_query[future] = query
            
            # Collect results as they complete
            for future in as_completed(future_to_query):
                query = future_to_query[future]
                try:
                    query_result = future.result()
                    if not query_result["success"]:
                        logger.warning(f"Query failed for {query}: {query_result['error']}")
                    
                    # Create unique key for result
                    if query_result["type"] == "transmission":
                        key = f"transmission_{int(query_result['args'][0])}mi"
                    elif query_result["type"] == "distribution":
                        key = f"distribution_{int(query_result['args'][0])}mi"
                    elif query_result["type"] == "bess_distribution":
                        key = f"bess_distribution_{int(query_result['args'][0])}mi"
                    else:
                        key = f"{query_result['type']}_{int(query_result['args'][0])}mi"
                    
                    query_results[key] = query_result["result"]
                    
                except Exception as exc:
                    logger.error(f"Query {query} generated an exception: {exc}")
                    # Set empty result for failed queries
                    query_type, _, miles, *_ = query
                    key = f"{query_type}_{int(miles)}mi"
                    query_results[key] = {"type": "FeatureCollection", "features": []}

        # Process results based on project type
        if mw_ac < 10:
            # SMALL PROJECT PROCESSING
            distribution_1mi = query_results.get("distribution_1mi", {"type": "FeatureCollection", "features": []})
            bess_distribution_1mi = query_results.get(
                "bess_distribution_1mi", {"type": "FeatureCollection", "features": []}
            )
            transmission_5mi = query_results.get("transmission_5mi", {"type": "FeatureCollection", "features": []})
            substations_5mi = query_results.get("substations_5mi", {"type": "FeatureCollection", "features": []})
            
            result.update({
                "distribution_1mi": distribution_1mi,
                "bess_distribution_1mi": bess_distribution_1mi,
                "transmission_5mi": transmission_5mi,
                "substations_5mi": substations_5mi
            })
            
        else:
            # LARGE PROJECT PROCESSING
            distribution_1mi = query_results.get("distribution_1mi", {"type": "FeatureCollection", "features": []})
            bess_distribution_1mi = query_results.get(
                "bess_distribution_1mi", {"type": "FeatureCollection", "features": []}
            )
            transmission_5mi = query_results.get("transmission_5mi", {"type": "FeatureCollection", "features": []})
            substations_5mi = query_results.get("substations_5mi", {"type": "FeatureCollection", "features": []})
            
            # Calculate gen-tie distance using transmission lines
            gen_tie_distance = calculate_gen_tie_distance(transmission_5mi, aoi_union)
            
            result.update({
                "distribution_1mi": distribution_1mi,
                "bess_distribution_1mi": bess_distribution_1mi,
                "transmission_5mi": transmission_5mi,
                "substations_5mi": substations_5mi,
                "gen_tie_distance_miles": gen_tie_distance
            })

    except (DatabaseConnectionError, DataProcessingError):
        raise
    except Exception as e:
        raise DataProcessingError(f"Error in electricinfra logic: {e}")

    logger.info(f"Electrical infrastructure analysis completed for {result['project_type']} project using parallel processing")
    return result
