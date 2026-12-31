from typing import Any, Dict, List, Optional
from sqlalchemy import text
from sqlalchemy.exc import OperationalError, DatabaseError, DisconnectionError
from app.core.database import get_db
from app.services.section_data_source_resolver import section_data_source_resolver
import logging
import re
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
          intersecting_geom AS (
            SELECT 
              d.owner_name,
              d.raw_data,
              d.geom AS geometry,
              ST_Distance(
                ST_Transform((SELECT ST_Centroid(aoi.geom)), 5070),
                ST_Transform(d.geom, 5070)
              ) / 1609.34 AS distance_from_edge
            FROM {distribution_table} d
            JOIN search_area s ON ST_Intersects(d.geom, s.geom)
            JOIN aoi ON true
            WHERE ST_IsValid(d.geom)
            ORDER BY distance_from_edge
            LIMIT 10
          )
        SELECT jsonb_build_object(
          'type', 'FeatureCollection',
          'features', COALESCE(jsonb_agg(
            jsonb_build_object(
              'type', 'Feature',
              'geometry', ST_AsGeoJSON(geometry)::jsonb,
              'properties', jsonb_build_object(
                'owner_name', owner_name
              ) || (COALESCE(raw_data, '{{}}'::jsonb) - ARRAY['id', 'geom_type', 'has_geojson', 'distance_from_edge']) -- Merge raw_data attributes into properties
            ) ORDER BY distance_from_edge
          ), '[]'::jsonb)
        ) AS geojson
        FROM intersecting_geom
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
          intersecting_geom AS (
            SELECT 
              d.owner_name,
              d.raw_data,
              d.geom AS geometry,
              ST_Distance(
                ST_Transform((SELECT ST_Centroid(aoi.geom)), 5070),
                ST_Transform(d.geom, 5070)
              ) / 1609.34 AS distance_from_edge
            FROM {distribution_table} d
            JOIN search_area s ON ST_Intersects(d.geom, s.geom)
            JOIN aoi ON true
            WHERE ST_IsValid(d.geom)
            ORDER BY distance_from_edge
            LIMIT 10
          )
        SELECT jsonb_build_object(
          'type', 'FeatureCollection',
          'features', COALESCE(jsonb_agg(
            jsonb_build_object(
              'type', 'Feature',
              'geometry', ST_AsGeoJSON(geometry)::jsonb,
              'properties', jsonb_build_object(
                'owner_name', owner_name
              ) || (COALESCE(raw_data, '{{}}'::jsonb) - ARRAY[ 'geom_type', 'has_geojson', 'distance_from_edge']) -- Merge raw_data attributes into properties
            ) ORDER BY distance_from_edge
          ), '[]'::jsonb)
        ) AS geojson
        FROM intersecting_geom
        """)

    try:
        with get_db_connection_with_retry() as conn:
            logger.info(f"Selecting distribution lines within {miles}-mile radius")
            params = {"wkb": boundary_wkb_hex, "buffer_m": buffer_m}
            if center_lat is not None and center_lng is not None:
                params.update({
                    "center_lat": center_lat,
                    "center_lng": center_lng
                })
            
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

def _blank_to_none(value: Any) -> Any:
    """Blank strings read as missing, so the report says "Not stated" instead of "NA"."""
    if isinstance(value, str):
        return value if value.strip() else None
    if isinstance(value, dict):
        return {k: _blank_to_none(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_blank_to_none(v) for v in value]
    return value

# The procedure table stores these utilities by their short names; reports show the full name.
INTERCONNECTION_FULL_NAMES = {
    "comed_il": "Commonwealth Edison",
    "con_edison_ny": "Consolidated Edison",
    "nyseg_and_rg_e_ny": "New York State Electric & Gas and Rochester Gas and Electric",
    "pepco_md": "Potomac Electric Power Company",
    "pepco_dc": "Potomac Electric Power Company",
    "dte_mi": "DTE Energy",
    "cmp_me": "Central Maine Power",
}


_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_PHONE = re.compile(
    r"(?<!\d)(?:1[-. ])?(?:\(\d{3}\)\s?|\d{3}[-. ])\d{3}[-. ]\d{4}(?:\s*ext\.?\s*\d+)?"
)
# A line with any of these is contact text, not application text.
_CONTACT_LINE = (_EMAIL, _PHONE, re.compile(r"P\.?O\.? Box|\b[A-Z]{2} \d{5}\b|[Mm]ailing address"))
# Where a postal address ends: state, ZIP and any "Attn" that follows it.
_ADDRESS_END = re.compile(r"\b(?:[A-Z]{2}|Virginia)\s+\d{5}(?:-\d+)?(?:,\s*Attn:?[^.;]*)?")
# The wording that leads into an address. The colon after "Attn" or "Attention" is part of it.
_ADDRESS_LEAD = re.compile(
    r"(?:(?<![Aa]ttn)(?<![Aa]ttention)(?<!ATTN):|\bto(?: the)?\b:?|\bat\b|\b[Aa]ddress\b:?|\blists\b)\s+"
)


def _bare_contacts(lines: List[str]) -> List[Dict[str, str]]:
    """The e-mail addresses, numbers and postal addresses in the lines, with no wording around them."""
    found: Dict[str, List[str]] = {"Email": [], "Phone": [], "Fax": [], "Mail": []}
    for line in lines:
        found["Email"].extend(_EMAIL.findall(line))
        for match in _PHONE.finditer(line):
            is_fax = "fax" in line[max(0, match.start() - 8):match.start()].lower()
            found["Fax" if is_fax else "Phone"].append(match.group().strip())
        for part in line.split(";"):
            end = _ADDRESS_END.search(part)
            if end:
                address = part[:end.end()]
                leads = list(_ADDRESS_LEAD.finditer(address[:end.start()]))
                address = address[leads[-1].end() if leads else 0:]
                found["Mail"].append(re.sub(r"^\W*(?:mail\b\W*)?", "", address, flags=re.IGNORECASE).strip())

    contacts = []
    for kind, values in found.items():
        kept: List[str] = []
        for value in sorted(values, key=len, reverse=True):  # a shorter copy of one already kept is dropped
            if not any(value.lower() in other.lower() for other in kept):
                kept.append(value)
        for value in values:
            if value in kept:  # first mention order, once each
                kept.remove(value)
                contacts.append({"type": kind, "detail": value})
    return contacts


def _split_contacts(procedure: Dict[str, Any]) -> None:
    """
    Move mailing address, phone and e-mail lines out of the application text, and list
    only the addresses and numbers in `contacts`, so reports can show them as a table.
    """
    lines: List[str] = []
    for field in ("pre_application_report", "online_application_and_documentation"):
        kept = []
        for line in str(procedure.get(field) or "").split("\n"):
            (lines if any(pattern.search(line) for pattern in _CONTACT_LINE) else kept).append(line)
        procedure[field] = "\n".join(kept).strip() or None
    procedure["contacts"] = _bare_contacts(lines)
    procedure["contacts_format"] = 2  # cached reports without this still carry the full wording


# operator_id -> the names its utility has in the retail service territory table. That table's
# state column is the utility's head office, not where it serves, so only names are compared.
INTERCONNECTION_TERRITORIES = {
    "garkane_energy_az": ("GARKANE ENERGY COOP, INC",),
    "los_angeles_department_of_water_and_power_ca": ("LOS ANGELES DEPARTMENT OF WATER & POWER",),
    "pacific_gas_electric_ca": ("PACIFIC GAS & ELECTRIC CO.",),
    "san_diego_gas_electric_ca": ("SAN DIEGO GAS & ELECTRIC CO",),
    "southern_california_edison_ca": ("SOUTHERN CALIFORNIA EDISON CO",),
    "xcel_energy_co": ("PUBLIC SERVICE CO OF COLORADO",),
    "eversource_ct": ("CONNECTICUT LIGHT & POWER CO",),
    "united_illuminating_ct": ("UNITED ILLUMINATING CO",),
    "pepco_dc": ("POTOMAC ELECTRIC POWER CO",),
    "delmarva_power_de": ("DELMARVA POWER",),
    "georgia_power_ga": ("GEORGIA POWER CO",),
    "hawaiian_electric_hi": ("HAWAIIAN ELECTRIC CO INC", "HAWAII ELECTRIC LIGHT CO INC", "MAUI ELECTRIC CO LTD"),
    "avista_id": ("AVISTA CORP",),
    "comed_il": ("COMMONWEALTH EDISON CO",),
    "eversource_ma": ("NSTAR ELECTRIC COMPANY",),
    "national_grid_ma": ("MASSACHUSETTS ELECTRIC CO", "NANTUCKET ELECTRIC CO"),
    "unitil_ma": ("FITCHBURG GAS & ELEC LIGHT CO",),
    "baltimore_gas_electric_md": ("BALTIMORE GAS & ELECTRIC CO",),
    "choptank_electric_cooperative_md": ("CHOPTANK ELECTRIC COOPERATIVE, INC",),
    "delmarva_power_md": ("DELMARVA POWER",),
    "pepco_md": ("POTOMAC ELECTRIC POWER CO",),
    "potomac_edison_md": ("THE POTOMAC EDISON COMPANY",),
    "southern_maryland_electric_cooperative_md": ("SOUTHERN MARYLAND ELEC COOP INC",),
    "cmp_me": ("CENTRAL MAINE POWER CO",),
    "versant_power_me": ("VERSANT POWER",),
    "consumers_energy_mi": ("CONSUMERS ENERGY CO",),
    "dte_mi": ("DTE ELECTRIC COMPANY",),
    "xcel_energy_mi": ("NORTHERN STATES POWER CO", "NORTHERN STATES POWER CO - MINNESOTA"),
    "xcel_energy_mn": ("NORTHERN STATES POWER CO", "NORTHERN STATES POWER CO - MINNESOTA"),
    "dominion_energy_nc": ("VIRGINIA ELECTRIC & POWER CO",),
    "xcel_energy_nd": ("NORTHERN STATES POWER CO", "NORTHERN STATES POWER CO - MINNESOTA"),
    "eversource_nh": ("PUBLIC SERVICE CO OF NH",),
    "liberty_utilities_nh": ("LIBERTY UTILITIES (GRANITE STATE ELECTRI",),
    "new_hampshire_electric_co_op_nh": ("NEW HAMPSHIRE ELEC COOP INC",),
    "atlantic_city_electric_nj": ("ATLANTIC CITY ELECTRIC CO",),
    "jersey_central_power_light_nj": ("JERSEY CENTRAL POWER & LT CO",),
    "public_service_electric_gas_company_nj": ("PUBLIC SERVICE ELEC & GAS CO",),
    "xcel_energy_nm": ("SOUTHWESTERN PUBLIC SERVICE CO",),
    "nv_energy_nv": ("NEVADA POWER CO", "SIERRA PACIFIC POWER CO"),
    "central_hudson_gas_electric_ny": ("CENTRAL HUDSON GAS & ELEC CORP",),
    "con_edison_ny": ("CONSOLIDATED EDISON CO-NY INC",),
    "national_grid_ny": ("NIAGARA MOHAWK POWER CORP.",),
    "nyseg_and_rg_e_ny": ("NEW YORK STATE ELEC & GAS CORP", "ROCHESTER GAS & ELECTRIC CORP"),
    "orange_rockland_electric_company_ny": ("ORANGE & ROCKLAND UTILS INC",),
    "pseg_long_island_ny": ("LONG ISLAND POWER AUTHORITY",),
    "idaho_power_or": ("IDAHO POWER CO",),
    "pacific_power_or": ("PACIFICORP",),
    "portland_general_electric_or": ("PORTLAND GENERAL ELECTRIC CO",),
    "luma_pr": ("PUERTO RICO ELECTRIC PWR AUTHORITY",),
    "rhode_island_energy_ri": ("THE NARRAGANSETT ELECTRIC CO",),
    "xcel_energy_sd": ("NORTHERN STATES POWER CO", "NORTHERN STATES POWER CO - MINNESOTA"),
    "xcel_energy_tx": ("SOUTHWESTERN PUBLIC SERVICE CO",),
    "garkane_energy_ut": ("GARKANE ENERGY COOP, INC",),
    "dominion_energy_va": ("VIRGINIA ELECTRIC & POWER CO",),
    "burlington_electric_vt": ("CITY OF BURLINGTON ELECTRIC - (VT)",),
    "green_mountain_power_vt": ("GREEN MOUNTAIN POWER CORP",),
    "avista_wa": ("AVISTA CORP",),
    "puget_sound_energy_wa": ("PUGET SOUND ENERGY INC",),
    "xcel_energy_wi": ("NORTHERN STATES POWER CO", "NORTHERN STATES POWER CO - MINNESOTA"),
}


# operator_id -> its utility's spellings on the coverage map (public.utility_coverage).
COVERAGE_NAMES = {
    "los_angeles_department_of_water_and_power_ca": ("LADWP", "Los Angeles Department of Water & Power"),
    "pacific_gas_electric_ca": ("Pacific Gas & Electric Company",),
    "san_diego_gas_electric_ca": ("San Diego Gas & Electric",),
    "southern_california_edison_ca": ("Southern California Edison",),
    "xcel_energy_co": ("Xcel_energy",),
    "eversource_ct": ("Eversource",),
    "united_illuminating_ct": ("AvanGrid",),
    "pepco_dc": ("Exelon(PEPCO,DPL,ACE)",),
    "delmarva_power_de": ("Exelon Energy(DPL,PEPCO,ACE)",),
    "hawaiian_electric_hi": ("Hawaiian Electric",),
    "comed_il": ("COMMONWEALTH EDISON CO",),
    "eversource_ma": ("Eversource",),
    "unitil_ma": ("Unitil",),
    "baltimore_gas_electric_md": ("BGE",),
    "delmarva_power_md": ("Exelon(DPL,PEPCO,ACE)",),
    "pepco_md": ("Exelon(DPL,PEPCO,ACE)",),
    "southern_maryland_electric_cooperative_md": ("SMECO",),
    "cmp_me": ("Central Maine Power Co.",),
    "dte_mi": ("DTE Electric Company",),
    "xcel_energy_mn": ("Xcel_Energy",),
    "eversource_nh": ("Eversource",),
    "liberty_utilities_nh": ("Liberty Utilities",),
    "jersey_central_power_light_nj": ("Jersey Central Power & Light",),
    "public_service_electric_gas_company_nj": ("Public Service Electric & Gas Co.",),
    "central_hudson_gas_electric_ny": ("Central Hudson Gas and Electric",),
    "con_edison_ny": ("Con Edision",),
    "national_grid_ny": ("National Grid",),
    "nyseg_and_rg_e_ny": ("NYSEG & RG&E",),
    "orange_rockland_electric_company_ny": ("Orange & Rockland Electric",),
    "portland_general_electric_or": ("Portland Gas Electric",),
    "luma_pr": ("LUMA",),
    "rhode_island_energy_ri": ("Rhode Island Energy",),
    "burlington_electric_vt": ("Burlington_Electirc",),
    "green_mountain_power_vt": ("Green Mountain Power",),
    "puget_sound_energy_wa": ("Puget Sound Energy",),
}

# Federal wholesale suppliers in the territory table. They do not connect distributed generation,
# so a site covered only by them still has no utility.
_WHOLESALE_SUPPLIERS = ("WAPA", "BONNEVILLE", "TENNESSEE VALLEY")


def _retail_territories(service_territories: Dict[str, Any]) -> Dict[str, float]:
    """Upper-cased utility name -> share of the site, for each retail utility that covers it."""
    covered: Dict[str, float] = {}
    for feature in service_territories.get("features") or []:
        properties = feature.get("properties") or {}
        name = str(properties.get("service_territory_name") or "").strip().upper()
        if name and not name.startswith(_WHOLESALE_SUPPLIERS):
            covered[name] = max(covered.get(name, 0), float(properties.get("coverage_percent") or 0))
    return covered


def get_coverage_utilities(boundary_wkb_hex: str) -> Dict[str, float]:
    """Utility name -> share of the site, from the Distribution Network Coverage map."""
    coverage_table = section_data_source_resolver.get_table_sync("US", "electrical", "utility_coverage")
    sql = text(f"""
    WITH aoi AS (SELECT ST_SetSRID(ST_GeomFromWKB(decode(:wkb, 'hex')), 4326) AS geom)
    SELECT u.name,
           SUM(ST_Area(ST_Intersection(ST_MakeValid(u.geometry), aoi.geom))
               / NULLIF(ST_Area(aoi.geom), 0) * 100) AS percent
    FROM {coverage_table} u
    JOIN aoi ON u.geometry && aoi.geom AND ST_Intersects(ST_MakeValid(u.geometry), aoi.geom)
    GROUP BY u.name
    """)
    with get_db_connection_with_retry() as conn:
        rows = conn.execute(sql, {"wkb": boundary_wkb_hex}).mappings().all()
    return {row["name"]: float(row["percent"] or 0) for row in rows if row["name"]}


def find_coverage_utilities(
    service_territories: Dict[str, Any], boundary_wkb_hex: str
) -> Optional[Dict[str, float]]:
    """The coverage map fallback: queried only when no territory has a utility. None if it failed."""
    if _retail_territories(service_territories):
        return {}
    try:
        return get_coverage_utilities(boundary_wkb_hex)
    except Exception as e:
        logger.error(f"Error in get_coverage_utilities: {e}")
        return None


def interconnection_source(
    service_territories: Optional[Dict[str, Any]], coverage_utilities: Optional[Dict[str, float]]
) -> Optional[str]:
    """Where the site's utility came from; None if a lookup needed for it failed."""
    if service_territories is None:
        return None
    if _retail_territories(service_territories):
        return "service_territory"
    if coverage_utilities is None:
        return None
    return "coverage_map" if coverage_utilities else "unidentified"


def _serving_the_site(
    procedures: List[Dict[str, Any]], covered: Dict[str, float], names_by_operator: Dict[str, tuple], source: str
) -> List[Dict[str, Any]]:
    """The procedures of utilities found on the site, the one covering the largest share first."""
    covered = {name.upper(): share for name, share in covered.items()}
    matched = []
    for procedure in procedures:
        names = [n for n in names_by_operator.get(procedure.get("operator_id"), ()) if n.upper() in covered]
        if names:
            procedure["matched_territory"] = "; ".join(names)
            procedure["matched_by"] = source
            matched.append((sum(covered[n.upper()] for n in names), procedure))
    return [procedure for _, procedure in sorted(matched, key=lambda item: -item[0])]


def get_interconnection_procedures(
    state_code: str,
    service_territories: Optional[Dict[str, Any]],
    coverage_utilities: Optional[Dict[str, float]] = {},
) -> Optional[List[Dict[str, Any]]]:
    """
    Distribution interconnection procedures of the utility that serves the project site.

    The table has no geometry, so rows are picked by the project's state and then matched by
    name to the service territories that intersect the site.

    Args:
        state_code: State of the project site, e.g. "IL"
        service_territories: Result of get_service_territories, or None if that lookup failed
        coverage_utilities: Result of find_coverage_utilities; used only when no territory has a utility

    Returns:
        One entry per matched utility, the one covering most of the site first. An empty list
        means none is on file for the utility serving the site; None means a lookup failed.
    """
    project_state = (state_code or "").strip().upper()
    if not project_state:
        return []
    source = interconnection_source(service_territories, coverage_utilities)
    if source is None:
        return None
    if source == "coverage_map":
        covered, names_by_operator = coverage_utilities, COVERAGE_NAMES
    else:
        covered, names_by_operator = _retail_territories(service_territories), INTERCONNECTION_TERRITORIES

    try:
        procedure_table = section_data_source_resolver.get_table_sync(
            "US", "electrical", "interconnection_procedure"
        )
        sql = text(f"""
        SELECT operator_id, operator_name, state, summary_of_findings,
               process_flow, timeline, small_generator_interconnection_framework,
               qualification_for_application, application_and_fees, pre_application_report,
               online_application_and_documentation
        FROM {procedure_table}
        WHERE state = :state
        ORDER BY operator_name
        """)
        with get_db_connection_with_retry() as conn:
            rows = conn.execute(sql, {"state": project_state}).mappings().all()
        procedures = [_blank_to_none(dict(row)) for row in rows]
        for procedure in procedures:
            full_name = INTERCONNECTION_FULL_NAMES.get(procedure.get("operator_id"))
            if full_name:
                procedure["operator_name"] = full_name
            _split_contacts(procedure)
        return _serving_the_site(procedures, covered, names_by_operator, source)

    except Exception as e:
        logger.error(f"Error in get_interconnection_procedures: {e}")
        return None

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
    
    # Use project coordinates if available, otherwise use centroid from union
    if project_coordinates and len(project_coordinates) == 2:
        center_lat = float(project_coordinates[0])
        center_lng = float(project_coordinates[1])
        logger.info(f"Using stored project center point: lat={center_lat}, lng={center_lng}")
    else:
        # Fallback to centroid from union
        center_point = aoi_union.centroid
        center_lat = center_point.y
        center_lng = center_point.x
        logger.info(f"Using calculated center point: lat={center_lat}, lng={center_lng}")

    # Get service territories first (applies to all project types)
    try:
        service_territories = get_service_territories(boundary_wkb_hex)
        logger.info(f"Found {len(service_territories['features'])} intersecting service territories")
    except Exception as e:
        logger.warning(f"Failed to get service territories: {e}")
        service_territories = {"type": "FeatureCollection", "features": []}
        service_territories_failed = True
    else:
        service_territories_failed = False
    coverage_utilities = (
        None if service_territories_failed else find_coverage_utilities(service_territories, boundary_wkb_hex)
    )

    # Initialize result structure
    result: Dict[str, Any] = {
        "capacity_mw_ac": mw_ac,
        "project_type": "small" if mw_ac < 10 else "large",
        "service_territories": service_territories,
        "service_territories_failed": service_territories_failed,
        "coverage_utilities": coverage_utilities,
    }

    try:
        # Define infrastructure queries based on project type
        queries = []
        
        if mw_ac < 10:
            # SMALL PROJECT QUERIES
            logger.info("Processing small project electrical infrastructure with parallel queries")
            queries = [
                ("distribution", boundary_wkb_hex, center_lat, center_lng, 1.0),
                ("transmission", boundary_wkb_hex, center_lat, center_lng, 5.0, True),
                ("substations", boundary_wkb_hex, center_lat, center_lng, 5.0),
            ]
        else:
            # LARGE PROJECT QUERIES
            logger.info("Processing large project electrical infrastructure with parallel queries")
            queries = [
                ("distribution", boundary_wkb_hex, center_lat, center_lng, 1.0),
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
            transmission_5mi = query_results.get("transmission_5mi", {"type": "FeatureCollection", "features": []})
            substations_5mi = query_results.get("substations_5mi", {"type": "FeatureCollection", "features": []})
            
            result.update({
                "distribution_1mi": distribution_1mi,
                "transmission_5mi": transmission_5mi,
                "substations_5mi": substations_5mi
            })
            
        else:
            # LARGE PROJECT PROCESSING
            distribution_1mi = query_results.get("distribution_1mi", {"type": "FeatureCollection", "features": []})
            transmission_5mi = query_results.get("transmission_5mi", {"type": "FeatureCollection", "features": []})
            substations_5mi = query_results.get("substations_5mi", {"type": "FeatureCollection", "features": []})
            
            # Calculate gen-tie distance using transmission lines
            gen_tie_distance = calculate_gen_tie_distance(transmission_5mi, aoi_union)
            
            result.update({
                "distribution_1mi": distribution_1mi,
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
