from fastapi import APIRouter, HTTPException, Depends, Query, BackgroundTasks
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, StreamingResponse, Response
from pydantic import BaseModel, Field
from typing import Dict, Any, List, Optional
from app.api.v1.processed_aoi import compute_processed_aoi, clip_raster_to_polygons, DatabaseConnectionError, DataProcessingError, get_db_connection
from app.services.flood_zone_policy import excluded_flood_zone_sql
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from datetime import datetime
import json
import re
import logging
import requests
import httpx
import urllib.parse
import math
import asyncio
import time
from concurrent.futures import ThreadPoolExecutor
from firebase_admin import firestore
from app.services.storage_service import storage_service
from app.services.kmz_export import (
    KMZ_MEDIA_TYPE,
    build_kmz,
    kmz_filename,
    legend_items_for,
    render_legend,
    screen_overlays_kml,
)
import hashlib

import geopandas as gpd
from shapely.geometry import shape
from shapely.ops import unary_union
from app.api.v1.electric_infra import electricinfra, fetch_interconnection_queue_data, fetch_electricity_price_data
from app.api.v1.powerplants import powerplantinfra
from app.api.v1.datacenters import datacenterinfra, get_state_datacenter_count
from app.api.v1.pipelines import pipelineinfra
from app.api.v1.waterbodies import waterbodiesinfra
from app.api.v1.fiber_optics import fiberopticsinfra
from app.api.v1.faa_obstacles import faa_obstacles_infra
from app.api.v1.fcc_tv_stations import fcc_tv_stations_infra
from app.core.database import get_db
from sqlalchemy.orm import Session
from app.services.fb_db_service import DatabaseService
from app.services.storage_access import require_project_access
from app.services.database_service import database_service
from app.services.parcel_search_job_service import (
    JOB_STATUS_COMPLETE,
    JOB_STATUS_FILTERING,
    JOB_STATUS_STREAMING,
    compute_filters_hash,
    parcel_search_job_service,
    require_redis,
)
import threading

from app.services.parcel_search_audit import run_incremental_filter_audit
from app.services.parcel_search_job_runner import run_filter_job, stream_job_events
from app.services.parcel_search_job_timing import start_job_timing
from sqlalchemy import text
from app.services.user_service import UserService
from app.services.cache_service import cache_service, cached
from app.services.logging_service import get_logger, log_performance, log_api_request
from app.services.reportall_usage_service import log_parcel_usage
from app.services.section_data_source_resolver import assert_safe_qualified_table, section_data_source_resolver
from app.api.dependencies import get_current_user
from app.core.subscription_auth import check_subscription_or_basic
from app.models.subscription import PlanType
from app.core.config import settings

# Set up logging
logger = get_logger(__name__)

router = APIRouter()

class ConstraintMapRequest(BaseModel):
    boundary_geojson: Dict[str, Any]  # Required AOI boundary GeoJSON
    exclusion_geojson: Optional[Dict[str, Any]] = None  # Optional exclusions GeoJSON
    
    # Individual constraint selections
    constraintTypes: Optional[Dict[str, bool]] = {
        "localWetlands": False,
        "federalWetlands": True,
        "floodlands": True,
        "waterBodies": True,
        "buildings": True,
        "roads": True,
        "transmission": False,
        "boundary": False,
        "treeCanopy": True,
    }
    
    # Individual setback values for each constraint type
    localWetlandSetback: Optional[float] = 0.0
    federalWetlandSetback: Optional[float] = 0.0
    floodlandSetback: Optional[float] = 0.0
    waterBodySetback: Optional[float] = 0.0
    boundarySetback: Optional[float] = 0.0
    buildingSetback: Optional[float] = 10.0  
    roadSetback: Optional[float] = 10.0      
    transmissionSetback: Optional[float] = 0.0
    treeCanopySetback: Optional[float] = 0.0
    treeCanopyThreshold: Optional[int] = 0
    
    project_id: Optional[str] = None  # Optional for saving results to Firebase

class ConstraintMapResponse(BaseModel):
    status: str
    message: str
    geojson: Optional[Dict[str, Any]] = None
    areasAcres: Optional[Dict[str, float]] = None
    setbacks: Optional[Dict[str, float]] = None
    analysis_summary: Optional[str] = None

class ConstraintMapStreamResponse(BaseModel):
    status: str
    message: str
    progress: float  # 0.0 to 1.0
    step: str
    geojson: Optional[Dict[str, Any]] = None
    areasAcres: Optional[Dict[str, float]] = None
    setbacks: Optional[Dict[str, float]] = None

class SoilRequest(BaseModel):
    geojson: Dict[str, Any]
    project_id: str

class SlopeAnalysisRequest(BaseModel):
    geojson: Dict[str, Any]
    project_id: str

class MapboxStaticRequest(BaseModel):
    geojson: Dict[str, Any]
    width: Optional[int] = 1000
    height: Optional[int] = 650
    zoom: Optional[float] = None
    center: Optional[List[float]] = None

# Financial incentives request model
class FinancialIncentivesRequest(BaseModel):
    geojson: Dict[str, Any]
    project_id: str

class ElectricalInfraRequest(BaseModel):
    project_id: str
    state_code: str      # e.g. "NC"
    county_name: str

class ElectricalInfraResponse(BaseModel):
    status: str
    message: str
    capacity_mw_ac: float
    project_type: str  # "small" or "large"
    
    # Service territories (for all projects)
    service_territories: Dict[str, Any]
    
    # Small projects (< 10 MW AC)
    distribution_1mi: Optional[Dict[str, Any]] = None
    
    # Common for both project types (5-mile radius)
    transmission_5mi: Optional[Dict[str, Any]] = None
    substations_5mi: Optional[Dict[str, Any]] = None
    
    # Large projects only
    gen_tie_distance_miles: Optional[float] = None
    note: Optional[str] = None
    
    # Project location information
    project_location: Optional[Dict[str, Any]] = None

    # Interconnection-queue
    interconnection_queue: List[Dict[str, Any]]
    
    # Electricity price data (for all projects)
    electricity_price_data: Optional[Dict[str, Any]] = None

class InterconnectionQueueRequest(BaseModel):
    state_code: str
    county_name: str

class PowerPlantInfraRequest(BaseModel):
    project_id: str


class PowerPlantInfraResponse(BaseModel):
    status: str
    message: str
    total_powerplants: int
    search_radius_miles: float
    powerplants: Dict[str, Any]
    wind_turbines: Dict[str, Any] = Field(
        default_factory=lambda: {"type": "FeatureCollection", "features": []}
    )
    project_location: Optional[Dict[str, Any]] = None


class ExistingDatacenterInfraRequest(BaseModel):
    project_id: str


class ExistingDatacenterInfraResponse(BaseModel):
    status: str
    message: str
    total_datacenters: int
    search_radius_miles: float
    datacenters: Dict[str, Any]
    project_location: Optional[Dict[str, Any]] = None


class GasPipelineInfraRequest(BaseModel):
    project_id: str


class GasPipelineInfraResponse(BaseModel):
    status: str
    message: str
    total_pipelines: int
    search_radius_miles: float
    pipelines: Dict[str, Any]
    project_location: Optional[Dict[str, Any]] = None

class WaterBodiesInfraRequest(BaseModel):
    project_id: str


class WaterBodiesInfraResponse(BaseModel):
    status: str
    message: str
    total_waterbodies: int
    search_radius_miles: float
    waterbodies: Dict[str, Any]
    project_location: Optional[Dict[str, Any]] = None

class FiberOpticsInfraRequest(BaseModel):
    project_id: str


class FiberOpticsInfraResponse(BaseModel):
    status: str
    message: str
    total_fiber_locations: int
    total_hexagons: Optional[int] = None  # FCC H3 hexagons touching the site that hold those locations
    search_radius_miles: float
    fiber_optics: Dict[str, Any]
    project_location: Optional[Dict[str, Any]] = None

class StateDatacenterStatsRequest(BaseModel):
    project_id: str

class StateDatacenterStatsResponse(BaseModel):
    status: str
    message: str
    state_code: str
    total_datacenters: int
    analysis_summary: str

class FaaObstaclesInfraRequest(BaseModel):
    project_id: str


class FaaObstaclesInfraResponse(BaseModel):
    status: str
    message: str
    total_obstacles: int
    search_radius_miles: float
    obstacles: Dict[str, Any]
    project_location: Optional[Dict[str, Any]] = None

class FccTvStationsInfraRequest(BaseModel):
    project_id: str


class FccTvStationsInfraResponse(BaseModel):
    status: str
    message: str
    total_towers: int
    total_tv_stations: int
    total_fm_stations: int
    total_am_stations: int
    total_asr_towers: int
    search_radius_miles: float
    tv_stations: Dict[str, Any]
    fm_stations: Dict[str, Any]
    am_stations: Dict[str, Any]
    asr_towers: Dict[str, Any]
    project_location: Optional[Dict[str, Any]] = None

# Add Roads functionality constants
GOOGLE_MAPS_API_KEY = settings.GOOGLE_MAPS_API_KEY

# Roads functionality functions
def road_name(place_id):
    url = (
        f"https://maps.googleapis.com/maps/api/place/details/json"
        f"?place_id={place_id}&fields=name&key={GOOGLE_MAPS_API_KEY}"
    )
    res = requests.get(url).json()
    return res.get("result", {}).get("name")

def snap(lat, lon):
    """Enhanced snap function with multiple path attempts"""
    # Try different path configurations to increase chances of snapping
    path_configs = [
        f"{lat},{lon}|{lat+0.0001},{lon}",  # tiny vertical path
        f"{lat},{lon}|{lat},{lon+0.0001}",  # tiny horizontal path
        f"{lat},{lon}|{lat+0.0005},{lon}",  # longer vertical path
        f"{lat},{lon}|{lat},{lon+0.0005}",  # longer horizontal path
        f"{lat},{lon}|{lat+0.0001},{lon+0.0001}",  # diagonal path
    ]
    
    for path in path_configs:
        url = f"https://roads.googleapis.com/v1/snapToRoads?path={path}&interpolate=false&key={GOOGLE_MAPS_API_KEY}"
        res = requests.get(url).json()
        
        if "snappedPoints" in res and res["snappedPoints"]:
            point = res["snappedPoints"][0]
            place_id = point.get("placeId")
            location = point.get("location", {})
            snapped_lat = location.get("latitude") or point["location"].get("latitude")
            snapped_lon = location.get("longitude") or point["location"].get("longitude")
            
            if place_id:
                road = road_name(place_id)
                if road and road.lower() not in ["unnamed road", "unknown", ""]:
                    return road, snapped_lat, snapped_lon
    
    return None, None, None

def nearby_road(lat, lon, radius=1000):
    """Search for nearby roads with increasing radius if needed"""
    # Try different road types and radii
    search_configs = [
        {"radius": radius, "type": "route"},
        {"radius": radius * 2, "type": "route"},
        {"radius": radius * 5, "type": "route"},
        {"radius": radius, "type": "establishment"},  # Sometimes roads are tagged as establishments
        {"radius": radius * 2, "type": "establishment"},
    ]
    
    for config in search_configs:
        url = (
            f"https://maps.googleapis.com/maps/api/place/nearbysearch/json"
            f"?location={lat},{lon}&radius={config['radius']}&type={config['type']}&key={GOOGLE_MAPS_API_KEY}"
        )
        res = requests.get(url).json()
        
        if res.get("results"):
            # Filter for results that are likely roads
            for result in res["results"]:
                name = result.get("name", "")
                types = result.get("types", [])
                
                # Skip if it's clearly not a road
                if any(skip_type in types for skip_type in ["lodging", "restaurant", "store", "hospital", "school"]):
                    continue
                    
                # Prefer results with "route" in types or road-like names
                if ("route" in types or 
                    any(road_word in name.lower() for road_word in ["road", "street", "avenue", "boulevard", "highway", "drive", "lane", "way", "parkway", "trail"])):
                    road_lat = result["geometry"]["location"]["lat"]
                    road_lon = result["geometry"]["location"]["lng"]
                    return name, road_lat, road_lon
            
            # If no obvious roads found, take the first result from route type searches
            if config["type"] == "route" and res["results"]:
                result = res["results"][0]
                road_name = result.get("name")
                road_lat = result["geometry"]["location"]["lat"]
                road_lon = result["geometry"]["location"]["lng"]
                if road_name:  # Only return if we have a name
                    return road_name, road_lat, road_lon
    
    return None, None, None

def fallback_geocode(lat, lon):
    """Enhanced geocoding with multiple attempts and road extraction"""
    url = (
        f"https://maps.googleapis.com/maps/api/geocode/json"
        f"?latlng={lat},{lon}&key={GOOGLE_MAPS_API_KEY}"
    )
    res = requests.get(url).json()
    
    if res.get("results"):
        # First, look through all results for route components
        for result in res["results"]:
            for comp in result.get("address_components", []):
                if "route" in comp["types"]:
                    route_name = comp["long_name"]
                    # Verify it looks like a road name
                    if any(road_word in route_name.lower() for road_word in 
                          ["road", "street", "avenue", "boulevard", "highway", "drive", "lane", "way", "parkway", "trail", "interstate", "state route", "county road"]):
                        return route_name
        
        # Second attempt: look for street numbers and nearby roads
        for result in res["results"]:
            formatted_address = result.get("formatted_address", "")
            # Extract road name from formatted address
            address_parts = formatted_address.split(",")
            if address_parts:
                first_part = address_parts[0].strip()
                # Check if first part contains a road name
                if any(road_word in first_part.lower() for road_word in 
                      ["road", "street", "avenue", "boulevard", "highway", "drive", "lane", "way", "parkway", "trail"]):
                    # Remove house numbers
                    import re
                    road_name = re.sub(r'^\d+\s*', '', first_part)
                    if road_name and len(road_name) > 3:
                        return road_name
        
        # Third attempt: try text search for nearby roads
        return text_search_nearby_roads(lat, lon)
    
    return None

def text_search_nearby_roads(lat, lon):
    """Use text search to find roads near the coordinates"""
    search_terms = ["road near", "street near", "highway near"]
    
    for term in search_terms:
        url = (
            f"https://maps.googleapis.com/maps/api/place/textsearch/json"
            f"?query={term} {lat},{lon}&radius=2000&key={GOOGLE_MAPS_API_KEY}"
        )
        res = requests.get(url).json()
        
        if res.get("results"):
            for result in res["results"]:
                name = result.get("name", "")
                types = result.get("types", [])
                
                # Look for route types or road-like names
                if ("route" in types or 
                    any(road_word in name.lower() for road_word in 
                       ["road", "street", "avenue", "boulevard", "highway", "drive", "lane", "way", "parkway", "trail"])):
                    return name
    
    return None

def get_nearest_road(lat, lon):
    """Enhanced road finding with multiple attempts and increasing search radius"""
    
    # First attempt: snap to roads
    road, snapped_lat, snapped_lon = snap(lat, lon)
    if road and road.lower() not in ["unnamed road", "unknown", ""]:
        return road, snapped_lat, snapped_lon
    
    # Second attempt: nearby search with increasing radius
    search_radii = [1000, 2000, 5000, 10000]  # 1km, 2km, 5km, 10km
    for radius in search_radii:
        road_name, road_lat, road_lon = nearby_road(lat, lon, radius)
        if road_name and road_name.lower() not in ["unnamed road", "unknown", ""]:
            return road_name, road_lat, road_lon
    
    # Third attempt: enhanced geocoding
    road = fallback_geocode(lat, lon)
    if road and road.lower() not in ["unnamed road", "unknown", ""]:
        return road, lat, lon
    
    # Fourth attempt: try major highway search
    highway_road = search_major_highways(lat, lon)
    if highway_road:
        return highway_road, lat, lon
    
    # Last resort: try administrative area names
    admin_road = get_administrative_road_info(lat, lon)
    if admin_road:
        return admin_road, lat, lon
    
    return "Unnamed Road", lat, lon


def search_major_highways(lat, lon):
    """Search for major highways and interstates in a wider area"""
    highway_terms = ["interstate", "highway", "state route", "us route", "freeway"]
    
    for term in highway_terms:
        url = (
            f"https://maps.googleapis.com/maps/api/place/textsearch/json"
            f"?query={term} near {lat},{lon}&radius=15000&key={GOOGLE_MAPS_API_KEY}"
        )
        res = requests.get(url).json()
        
        if res.get("results"):
            for result in res["results"]:
                name = result.get("name", "")
                if any(hw_word in name.lower() for hw_word in highway_terms):
                    return name
    
    return None

def get_administrative_road_info(lat, lon):
    """Get road information from administrative area as last resort"""
    url = (
        f"https://maps.googleapis.com/maps/api/geocode/json"
        f"?latlng={lat},{lon}&result_type=administrative_area_level_3|locality&key={GOOGLE_MAPS_API_KEY}"
    )
    res = requests.get(url).json()
    
    if res.get("results"):
        result = res["results"][0]
        formatted_address = result.get("formatted_address", "")
        # Return something like "Road near [City Name]"
        city_parts = formatted_address.split(",")
        if len(city_parts) > 1:
            city = city_parts[0].strip()
            return f"Road near {city}"
    
    return None

ADJACENT_MILES = 0.05  # closer than this to the site boundary counts as adjacent (reported as 0)


def geodesic_miles_to_site(aoi: Optional[Dict[str, Any]], lat: float, lon: float,
                           item_lat: float, item_lon: float) -> float:
    """Geodesic distance (miles) from the site to a point: to the site boundary when the AOI is known
    (0 inside it), else from the site centre. Adjacent (< ADJACENT_MILES) is reported as 0."""
    from pyproj import Geod
    from shapely.geometry import Point
    from shapely.ops import nearest_points

    target = Point(item_lon, item_lat)
    origin = Point(lon, lat)
    if aoi:
        try:
            site = shape(aoi)
            if site.contains(target):
                return 0.0
            origin = nearest_points(site, target)[0]
        except Exception:
            pass
    _, _, meters = Geod(ellps="WGS84").inv(origin.x, origin.y, target.x, target.y)
    miles = meters / 1609.344
    return 0.0 if miles < ADJACENT_MILES else round(miles, 2)


def get_nearest_named_road_db(lat: float, lon: float, aoi: Optional[Dict[str, Any]] = None,
                              country_code: str = "US") -> Optional[Dict[str, Any]]:
    """Nearest named road (TIGER full_name) to the site boundary, or to the point without one.

    Google's Roads/Places lookups return the nearest place whose name looks like a road, which
    is often a business or a road some way off; the road network table names the actual road.
    """
    roads = assert_safe_qualified_table(
        section_data_source_resolver.get_table_sync(country_code, "constraint_map_analysis", "roads")
    )
    site = json.dumps(aoi) if aoi else json.dumps({"type": "Point", "coordinates": [lon, lat]})
    db = next(get_db())
    try:
        row = db.execute(text(f"""
            WITH site AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON(:site), 4326) AS g),
            cand AS (
                SELECT r.full_name, r.geom FROM {roads} r
                WHERE r.full_name IS NOT NULL AND btrim(r.full_name) <> ''
                ORDER BY r.geom <-> ST_SetSRID(ST_GeomFromGeoJSON(:site), 4326)
                LIMIT 25
            )
            SELECT c.full_name AS name,
                   ST_Distance(c.geom::geography, site.g::geography) AS distance_m,
                   ST_Y(ST_ClosestPoint(c.geom, ST_Centroid(site.g))) AS lat,
                   ST_X(ST_ClosestPoint(c.geom, ST_Centroid(site.g))) AS lon
            FROM cand c CROSS JOIN site
            ORDER BY distance_m
            LIMIT 1
        """), {"site": site}).mappings().first()
    finally:
        db.close()
    if not row:
        return None
    return {"name": row["name"], "lat": row["lat"], "lon": row["lon"],
            "distance_miles": round(row["distance_m"] / 1609.344, 2), "source": "road network"}


def get_nearest_airport_db(lat: float, lon: float) -> Optional[Dict[str, Any]]:
    """Nearest public-use airport (not heliport) from the FAA NASR runway table."""
    from app.services.faa_notice_criteria import db_nearby_airports

    for airport in db_nearby_airports(lat, lon, radius_nm=75, use="Public", limit=25):
        if airport["type"] == "Airport":
            runway = f", longest runway {airport['longest_runway_ft']:,} ft" if airport.get("longest_runway_ft") else ""
            return {
                "name": f"{airport['name']} ({airport['id']})",
                "vicinity": f"Public-use airport{runway}, {airport['distance_mi']:.1f} mi {airport['direction']}",
                "lat": airport["lat"], "lon": airport["lon"],
            }
    return None


def get_nearest_airport(lat, lon):
    url = (
        f"https://maps.googleapis.com/maps/api/place/nearbysearch/json"
        f"?location={lat},{lon}&radius=20000&type=airport&key={GOOGLE_MAPS_API_KEY}"
    )
    res = requests.get(url).json()
    if res.get("results"):
        airport = res["results"][0]
        return {
            "name": airport.get("name", "Unknown"),
            "vicinity": airport.get("vicinity", "Unknown"),
            "lat": airport["geometry"]["location"]["lat"],
            "lon": airport["geometry"]["location"]["lng"]
        }
    return None

def get_nearest_port(lat, lon, country_code: str = "US", ports_table: Optional[str] = None):
    """Find the nearest port from country-configured Postgres table."""
    db = None
    try:
        if not ports_table:
            ports_table = section_data_source_resolver.get_table_sync(
                country_code, "site_access", "ports", required=False
            )
        if not ports_table:
            return None

        db = next(get_db())

        query = text(f"""
            SELECT 
                port,
                terminal,
                operated_by,
                address,
                city,
                state,
                zip,
                ST_X(geometry) as lon,
                ST_Y(geometry) as lat,
                ST_Distance(
                    geometry::geography, 
                    ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)::geography
                ) as distance_meters
            FROM {ports_table}
            WHERE geometry IS NOT NULL
            ORDER BY geometry::geography <-> ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)::geography
            LIMIT 1
        """)
        
        result = db.execute(query, {"lat": lat, "lon": lon})
        row = result.fetchone()
        
        if row:
            # Convert distance from meters to miles
            distance_miles = meters_to_miles(row.distance_meters)
            
            # Format address
            address_parts = []
            if row.address:
                address_parts.append(row.address)
            if row.city:
                address_parts.append(row.city)
            if row.state:
                address_parts.append(row.state)
            if row.zip:
                address_parts.append(row.zip)
            
            vicinity = ", ".join(address_parts) if address_parts else "Unknown"
            
            # Format port name
            port_name = row.port or "Unknown Port"
            if row.terminal:
                port_name += f" - {row.terminal}"
            
            return {
                "name": port_name,
                "vicinity": vicinity,
                "lat": float(row.lat),
                "lon": float(row.lon),
                "distance_miles": distance_miles,
                "operated_by": row.operated_by
            }
        
        return None
        
    except Exception as e:
        logger.error(f"Error finding nearest port from database: {e}")
        return None
    finally:
        if db:
            db.close()

def get_dist(origin_lat, origin_lon, dest_lat, dest_lon):
    url = (
        f"https://maps.googleapis.com/maps/api/distancematrix/json"
        f"?origins={origin_lat},{origin_lon}"
        f"&destinations={dest_lat},{dest_lon}"
        f"&mode=driving"
        f"&departure_time=now"
        f"&key={GOOGLE_MAPS_API_KEY}"
    )
    res = requests.get(url).json()
    
    # Check if we have valid response structure
    if (res.get("rows") and 
        len(res["rows"]) > 0 and 
        res["rows"][0].get("elements") and 
        len(res["rows"][0]["elements"]) > 0):
        
        element = res["rows"][0]["elements"][0]
        
        # Check element status
        if element.get("status") == "OK":
            # Ensure both distance and duration exist
            if "distance" in element and "duration" in element:
                distance_meters = element["distance"]["value"]
                duration_text = element["duration"]["text"]
                return distance_meters, duration_text
        
        # If we have duration but not distance, still return the duration
        if "duration" in element:
            duration_text = element["duration"]["text"]
            return None, duration_text
    
    return None, "Unavailable"

def meters_to_miles(meters):
    return round(meters * 0.000621371, 2)

def haversine(lat1, lon1, lat2, lon2):
    R = 6371000  # meters
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi/2)**2 + math.cos(phi1)*math.cos(phi2)*math.sin(dlambda/2)**2
    c = 2*math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return R * c

async def get_project_location(lat, lon, country_code: str = "US"):
    """Get project location name using PostGIS county boundary data"""
    try:
        # Get database connection
        db = next(get_db())
        county_boundary_table = section_data_source_resolver.get_table_sync(
            country_code, "county_sentiment_analysis", "boundary"
        )

        # Query to find which county contains the given coordinates
        query = text(f"""
            SELECT county_name, state_abbreviation
            FROM {county_boundary_table}
            WHERE ST_Contains(geom, ST_SetSRID(ST_MakePoint(:lon, :lat), 4326))
            LIMIT 1
        """)
        
        result = db.execute(query, {"lat": lat, "lon": lon})
        row = result.fetchone()
        
        if row:
            county_name = row[0]  # county_name column from PostGIS
            state_code = row[1]   # state_abbreviation column from PostGIS
            
            # Remove 'County' suffix if present
            if county_name and county_name.lower().endswith(" county"):
                county_name = county_name[:-7]
            
            # Construct location dictionary
            location = {
                "county": county_name or "Unknown County",
                "state_code": state_code or "Unknown State"
            }
            
            return location
        
        return {
            "county": "Unknown County",
            "state_code": "Unknown State"
        }
        
    except Exception as e:
        logger.error(f"Error getting project location from PostGIS: {str(e)}")
        return {
            "county": "Unknown County",
            "state_code": "Unknown State"
        }
    finally:
        if 'db' in locals():
            db.close()

class SiteAccessRequest(BaseModel):
    lat: float
    lon: float
    country_code: str = "US"
    # Site boundary (GeoJSON geometry); road distance is measured from it when given.
    aoi: Optional[Dict[str, Any]] = None

class SolarResourceRequest(BaseModel):
    lat: float
    lon: float

class SolarResourceResponse(BaseModel):
    location_info: Dict[str, Any]
    solar_data: Dict[str, Any]
    data_source: str
    annual_ghi: float
    monthly_ghi: List[float]

class GenerateMetadataRequest(BaseModel):
    project_id: str

class GenerateMetadataResponse(BaseModel):
    status: str
    message: str
    project_coordinates: List[float]
    project_location: Dict[str, Any]  # Changed from str to Dict[str, Any] to store key-value pairs

# Wetland type color mapping (consistent with frontend)
def get_wetland_color(wetland_type: str) -> str:
    """
    Get color for wetland based on wetland_type property
    
    Args:
        wetland_type: The type of wetland
        
    Returns:
        Hex color code for the wetland type
    """
    wetland_colors = {
        'Estuarine and Marine Deepwater': '#007C88',
        'Estuarine and Marine Wetland': '#66C2A5',
        'Freshwater Emergent Wetland': '#7FC31C',
        'Freshwater Forested/Shrub Wetland': '#008837',
        'Freshwater Pond': '#688CC0',
        'Lake': '#13007C',
        'Other': '#B28653',
        'Riverine': '#0190BF'
    }
    
    # Return specific color for wetland type, or default blue if not found
    return wetland_colors.get(wetland_type, '#0066CC')

async def slope_analysis(request: SlopeAnalysisRequest, current_user=Depends(get_current_user)):
    """
    Runs slopeâ€analysis (<10%, 10â€“15%, >15%) against your PostGIS raster.
    
    Args:
        request: SlopeAnalysisRequest containing GeoJSON and project_id
        
    Returns:
        Dict containing slope analysis results with three FeatureCollections:
        - lt10: Areas with slope < 10%
        - 10to15: Areas with slope between 10-15%
        - gt15: Areas with slope > 15%
        
    Raises:
        HTTPException: If GeoJSON is invalid or missing required data
    """
    try:
        # Validate GeoJSON input
        if not request.geojson:
            raise HTTPException(
                status_code=400,
                detail="GeoJSON is required but was not provided"
            )
            
        if not isinstance(request.geojson, dict):
            raise HTTPException(
                status_code=400,
                detail="Invalid GeoJSON format: Expected a GeoJSON object"
            )
            
        if request.geojson.get("type") != "FeatureCollection":
            raise HTTPException(
                status_code=400,
                detail="Invalid GeoJSON format: Expected a FeatureCollection"
            )
            
        feats = request.geojson.get("features", [])
        if not feats:
            raise HTTPException(
                status_code=400,
                detail="Invalid GeoJSON: FeatureCollection must contain at least one feature"
            )
            
        # Validate each feature has valid geometry
        for i, feat in enumerate(feats):
            if not feat.get("geometry"):
                raise HTTPException(
                    status_code=400,
                    detail=f"Invalid GeoJSON: Feature at index {i} is missing geometry"
                )
                
            geom_type = feat["geometry"].get("type")
            if geom_type not in ["Polygon", "MultiPolygon"]:
                raise HTTPException(
                    status_code=400,
                    detail=f"Invalid geometry type at index {i}: Expected Polygon or MultiPolygon, got {geom_type}"
                )

        # Convert features to Shapely geometries
        try:
            geoms = [shape(f["geometry"]) for f in feats]
        except Exception as e:
            raise HTTPException(
                status_code=400,
                detail=f"Error parsing GeoJSON geometries: {str(e)}"
            )

        # Union geometries with repair
        try:
            from app.utils.geometry_repair import safe_unary_union
            union_aoi = safe_unary_union(geoms)
            if union_aoi is None:
                raise HTTPException(
                    status_code=400,
                    detail="Failed to create union geometry"
                )
        except Exception as e:
            raise HTTPException(
                status_code=400,
                detail=f"Error merging geometries: {str(e)}"
            )

        # Call helper to clip & polygonize by slope class
        try:
            gdf_lt10, gdf_10_15, gdf_gt15 = clip_raster_to_polygons(
                union_aoi,
                geom_crs="EPSG:4326"
            )
        except Exception as e:
            logger.error(f"Error in slope analysis processing: {str(e)}")
            raise HTTPException(
                status_code=500,
                detail=f"Error processing slope analysis: {str(e)}"
            )

        # Convert each GeoDataFrame to a JSONâ€ready dict
        def to_fc(gdf: gpd.GeoDataFrame) -> Dict[str, Any]:
            return json.loads(gdf.to_json())

        return {
            "lt10": to_fc(gdf_lt10),
            "gt10to15": to_fc(gdf_10_15),
            "gt15": to_fc(gdf_gt15),
        }
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Unexpected error in slope analysis: {str(e)}")
        raise HTTPException(
            status_code=500,
            detail=f"An unexpected error occurred: {str(e)}"
        )

@log_api_request("POST", "/site-access")
@log_performance("site_access_analysis")
async def get_site_access_analysis(request: SiteAccessRequest, current_user=Depends(get_current_user)):
    """
    Get site access analysis including nearest road, airport, and port with distances and travel times.
    Optimized with parallel API calls for live responses.
    
    Args:
        request (SiteAccessRequest): Request body containing latitude and longitude
        
    Returns:
        Dict containing site access information
    """
    try:
        lat, lon = request.lat, request.lon
        
        # Validate coordinates
        if not (-90 <= lat <= 90) or not (-180 <= lon <= 180):
            raise HTTPException(status_code=400, detail="Invalid coordinates")
        
        # Parallel API calls for better performance
        country_code = getattr(request, "country_code", None) or "US"

        async def fetch_all_data():
            """Fetch road, airport, and port data concurrently"""
            tasks = [
                asyncio.create_task(fetch_road_data(lat, lon, request.aoi, country_code)),
                asyncio.create_task(fetch_airport_data(lat, lon)),
                asyncio.create_task(fetch_port_data(lat, lon, country_code)),
            ]
            
            # Wait for all tasks with timeout
            try:
                results = await asyncio.wait_for(asyncio.gather(*tasks, return_exceptions=True), timeout=20.0)
                return results
            except asyncio.TimeoutError:
                logger.warning("API calls timed out, using fallback data")
                return [None, None, None]
        
        # Execute parallel data fetching
        road_data, airport_data, port_data = await fetch_all_data()
        
        # Process road data
        if isinstance(road_data, Exception):
            logger.error(f"Road data error: {road_data}")
            road_data = None
        
        road_name = "Unnamed Road"
        road_distance_mi = 0.0
        road_duration = "Unknown"
        
        if road_data and road_data.get("distance_miles") is not None:
            # Road network: distance is to the site boundary.
            road_name = road_data["name"]
            road_distance_mi = road_data["distance_miles"]
            if road_distance_mi < ADJACENT_MILES:
                road_distance_mi = 0.0
                road_duration = "Adjacent to site"
            else:
                _, road_duration = await get_live_distance(lat, lon, road_data["lat"], road_data["lon"])
        elif road_data:
            road_name = road_data.get("name", "Unnamed Road")
            road_lat = road_data.get("lat", lat)
            road_lon = road_data.get("lon", lon)
            
            # Calculate haversine distance first
            haversine_dist = haversine(lat, lon, road_lat, road_lon)
            
            if haversine_dist < 50:
                road_distance_mi = meters_to_miles(haversine_dist)
                road_duration = "Under 1 min"
            else:
                # Get live distance data
                road_distance_m, road_duration = get_dist(lat, lon, road_lat, road_lon)
                if road_distance_m is None:
                    road_distance_m = haversine_dist
                    road_duration = "Under 1 min"
                
                road_distance_mi = meters_to_miles(road_distance_m) if road_distance_m is not None else 0.0
        
        # Process airport data
        airport_info = {
            "name": "-",
            "address": "",
            "distance (miles)": "-",
            "travelTime": "-"
        }
        
        if airport_data and not isinstance(airport_data, Exception):
            # Distance is geodesic from the site; Google only times the drive.
            _, airport_duration = await get_live_distance(lat, lon, airport_data['lat'], airport_data['lon'])
            airport_distance_mi = geodesic_miles_to_site(request.aoi, lat, lon, airport_data['lat'], airport_data['lon'])
            
            airport_info = {
                "name": airport_data.get('name', '-'),
                "address": airport_data.get('vicinity', '-'),
                "distance (miles)": airport_distance_mi if airport_distance_mi is not None else "-",
                "travelTime": airport_duration
            }
        
        # Process port data
        port_info = {
            "name": "-",
            "address": "",
            "distance (miles)": "-",
            "travelTime": "-"
        }
        
        if port_data and not isinstance(port_data, Exception):
            # Check if we have distance from database (new structure)
            if 'lat' in port_data and 'lon' in port_data:
                # Distance is geodesic from the site; Google only times the drive.
                port_distance_mi = geodesic_miles_to_site(request.aoi, lat, lon, port_data['lat'], port_data['lon'])
                _, port_duration = await get_live_distance(lat, lon, port_data['lat'], port_data['lon'])
                port_duration = port_duration or "Unknown"
            else:
                port_distance_mi = port_data.get('distance_miles')
                port_duration = "Unknown"
            
            port_info = {
                "name": port_data.get('name', '-'),
                "address": port_data.get('vicinity', '-'),
                "distance (miles)": port_distance_mi if port_distance_mi is not None else "-",
                "travelTime": port_duration,
                "operated_by": port_data.get('operated_by', '-')  # New field from database
            }
        
        # Format the output
        output = {
            "nearestRoad": {
                "name": road_name,
                "distance (miles)": road_distance_mi,
                "travelTime": road_duration
            },
            "nearestAirport": airport_info,
            "nearestPort": port_info
        }
        
        logger.info(f"Site access analysis completed for coordinates: {lat}, {lon}")
        return output
        
    except Exception as e:
        logger.error(f"Error getting site access analysis: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Error getting site access analysis: {str(e)}")

async def fetch_road_data(lat: float, lon: float, aoi: Optional[Dict[str, Any]] = None, country_code: str = "US"):
    """Fetch road data asynchronously: the road network table first, Google as the fallback."""
    try:
        road = await asyncio.to_thread(get_nearest_named_road_db, lat, lon, aoi, country_code)
        if road:
            return road
    except Exception as e:
        logger.warning(f"Road network lookup failed, using Google: {e}")
    try:
        loop = asyncio.get_event_loop()

        with ThreadPoolExecutor() as executor:
            result = await loop.run_in_executor(executor, get_nearest_road, lat, lon)
        return {"name": result[0], "lat": result[1], "lon": result[2]}
    except Exception as e:
        logger.error(f"Error fetching road data: {e}")
        return None

async def fetch_airport_data(lat: float, lon: float):
    """Fetch airport data asynchronously: FAA runway table first, Google as the fallback."""
    try:
        airport = await asyncio.to_thread(get_nearest_airport_db, lat, lon)
        if airport:
            return airport
    except Exception as e:
        logger.warning(f"Runway table lookup failed, using Google: {e}")
    try:
        loop = asyncio.get_event_loop()
        with ThreadPoolExecutor() as executor:
            result = await loop.run_in_executor(executor, get_nearest_airport, lat, lon)
        return result
    except Exception as e:
        logger.error(f"Error fetching airport data: {e}")
        return None

async def fetch_port_data(lat: float, lon: float, country_code: str = "US"):
    """Fetch port data asynchronously"""
    try:
        loop = asyncio.get_event_loop()
        with ThreadPoolExecutor() as executor:
            result = await loop.run_in_executor(
                executor, get_nearest_port, lat, lon, country_code
            )
        return result
    except Exception as e:
        logger.error(f"Error fetching port data: {e}")
        return None

async def get_live_distance(origin_lat: float, origin_lon: float, dest_lat: float, dest_lon: float):
    """Get live distance without caching"""
    try:
        # Calculate haversine first for very close distances
        haversine_dist = haversine(origin_lat, origin_lon, dest_lat, dest_lon)
        if haversine_dist < 100:  # Less than 100m
            return haversine_dist, "Under 1 min"
        
        # Use Google Distance Matrix API
        loop = asyncio.get_event_loop()
        with ThreadPoolExecutor() as executor:
            result = await loop.run_in_executor(executor, get_dist, origin_lat, origin_lon, dest_lat, dest_lon)
        
        return result
        
    except Exception as e:
        logger.error(f"Error getting live distance: {e}")
        # Fallback to haversine
        haversine_dist = haversine(origin_lat, origin_lon, dest_lat, dest_lon)
        return haversine_dist, "Unknown"

async def get_solar_resource_assessment(request: SolarResourceRequest, current_user=Depends(get_current_user)):
    """
    Get solar resource assessment data from NREL API.
    Returns Global Horizontal Irradiance (GHI) and other solar metrics.
    """
    try:
        # NREL API configuration. Both come from the environment; the defaults
        # live in app.core.config, including why the host is nlr.gov and not
        # nrel.gov.
        NREL_API_KEY = settings.NREL_API_KEY
        NREL_API_URL = settings.PVWATTS_BASE_URL
        
        # Basic system parameters for GHI assessment (minimal viable system)
        params = {
            "api_key": NREL_API_KEY,
            "lat": request.lat,
            "lon": request.lon,
            "system_capacity": 1,  # 1 kW system for basic assessment
            "azimuth": 180,  # South-facing
            "tilt": 25,  # Optimal tilt for most US locations
            "array_type": 0,  # Fixed open rack
            "module_type": 0,  # Standard
            "losses": 14,  # Default system losses
            "dc_ac_ratio": 1.2,
            "inv_eff": 96,
            "dataset": "nsrdb",  # Use latest NSRDB data
            "timeframe": "monthly"
        }
        
        # Make request to NREL API
        response = requests.get(NREL_API_URL, params=params, timeout=30)
        
        if response.status_code != 200:
            logger.error(f"NREL API error: {response.status_code} - {response.text}")
            raise HTTPException(
                status_code=500, 
                detail=f"Failed to fetch solar resource data from NREL API: {response.status_code}"
            )
        
        nrel_data = response.json()
        
        # Check for API errors
        if nrel_data.get("errors"):
            logger.error(f"NREL API returned errors: {nrel_data['errors']}")
            raise HTTPException(
                status_code=500,
                detail=f"NREL API errors: {', '.join(nrel_data['errors'])}"
            )
        
        # Extract relevant data
        station_info = nrel_data.get("station_info", {})
        outputs = nrel_data.get("outputs", {})
        
        # Calculate annual GHI from monthly data (convert from kWh/m2/day to kWh/m2/year)
        monthly_solrad = outputs.get("solrad_monthly", [])
        annual_ghi = outputs.get("solrad_annual", 0) * 365.25  # Convert daily to annual
        
        # Convert monthly values to annual equivalent (monthly avg * days in each month)
        days_in_month = [31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]  # Account for leap years
        monthly_ghi_annual = []
        for i, monthly_val in enumerate(monthly_solrad):
            if i < len(days_in_month):
                monthly_ghi_annual.append(round(monthly_val * days_in_month[i], 1))
            else:
                monthly_ghi_annual.append(0)
        
        # Prepare response
        return SolarResourceResponse(
            location_info={
                "latitude": station_info.get("lat", request.lat),
                "longitude": station_info.get("lon", request.lon),
                "elevation": station_info.get("elev", "N/A"),
                "timezone": station_info.get("tz", "N/A"),
                "location_id": station_info.get("location", "N/A"),
                "city": station_info.get("city", ""),
                "state": station_info.get("state", ""),
                "solar_resource_file": station_info.get("solar_resource_file", ""),
                "weather_data_source": station_info.get("weather_data_source", "")
            },
            solar_data={
                "annual_ghi_kwh_m2": round(annual_ghi, 1),
                "monthly_solrad_kwh_m2_day": monthly_solrad,
                "monthly_ghi_kwh_m2": monthly_ghi_annual,
                "poa_monthly": outputs.get("poa_monthly", []),
                "station_distance_km": round(station_info.get("distance", 0) / 1000, 2) if station_info.get("distance") else 0
            },
            data_source=station_info.get("weather_data_source", "NREL National Solar Radiation Database (NSRDB)"),
            annual_ghi=round(annual_ghi, 1),
            monthly_ghi=monthly_ghi_annual
        )
        
    except requests.RequestException as e:
        logger.error(f"Network error calling NREL API: {str(e)}")
        raise HTTPException(
            status_code=500,
            detail=f"Network error accessing NREL solar resource API: {str(e)}"
        )
    except Exception as e:
        logger.error(f"Unexpected error in solar resource assessment: {str(e)}")
        raise HTTPException(
            status_code=500,
            detail=f"An unexpected error occurred during solar resource assessment: {str(e)}"
        )

def add_mapbox_optimization_metadata(geojson_features, constraint_type):
    """
    Add Mapbox-specific optimization metadata to GeoJSON features
    
    Args:
        geojson_features: List of GeoJSON features
        constraint_type: Type of constraint (wetland, floodland, buildable, etc.)
        
    Returns:
        Optimized features with Mapbox metadata
    """
    try:
        optimized_features = []
        
        for feature in geojson_features:
            # Add optimization flags for Mapbox
            feature["properties"]["_mapbox_layer"] = constraint_type
            feature["properties"]["_zoom_optimized"] = True
            feature["properties"]["_precision_reduced"] = True
            
            # Add zoom-level visibility hints
            if constraint_type == "buildable":
                feature["properties"]["minzoom"] = 8
                feature["properties"]["maxzoom"] = 18
            elif constraint_type in ["wetlandSetback", "floodlandSetback", "boundarySetback"]:
                feature["properties"]["minzoom"] = 10  # Only show setbacks at higher zoom
                feature["properties"]["maxzoom"] = 18
            else:
                feature["properties"]["minzoom"] = 8
                feature["properties"]["maxzoom"] = 18
                
            # Add simplification tolerance hint for frontend
            feature["properties"]["_tolerance_meters"] = 5  # 5-meter tolerance for medium zoom
            
            optimized_features.append(feature)
            
        return optimized_features
        
    except Exception as e:
        logger.error(f"Error adding Mapbox metadata: {str(e)}")
        return geojson_features

async def get_existing_constraint_map(project_id: str, current_user=Depends(get_current_user)):
    """
    Retrieve existing constraint map data from Firebase for a project.
    
    Args:
        project_id (str): The project ID to retrieve constraint data for
        
    Returns:
        ConstraintMapResponse: The existing constraint map data with analysis summary
    """
    try:
        logger.info(f"Retrieving existing constraint map for project: {project_id}")
        
        # Get project data from Firebase
        project_data = await DatabaseService.get_document("projects", project_id)
        
        if not project_data:
            raise HTTPException(
                status_code=404, 
                detail=f"No project found for this id."
            )
        
        constraint_map = project_data.get("constraintMap")
        if not constraint_map:
            raise HTTPException(
                status_code=404, 
                detail=f"No constraint map found for this project. Please generate constraint map first."
            )
        
        # Load constraint GeoJSON: prefer storage pointer; fallback to inline (backward compatible)
        geojson_data = None
        storage_ptr = constraint_map.get("geojsonStorage")
        if storage_ptr and storage_ptr.get("path"):
            try:
                bytes_data = storage_service.get_file_by_path(storage_ptr["path"]) 
                loaded = json.loads(bytes_data.decode("utf-8"))
                # Ensure geometry objects are proper JSON objects, not strings
                if loaded and loaded.get("features"):
                    deserialized_features = []
                    for feature in loaded["features"]:
                        geom = feature.get("geometry")
                        if isinstance(geom, str):
                            try:
                                geom = json.loads(geom)
                            except json.JSONDecodeError:
                                continue
                        deserialized_features.append({**feature, "geometry": geom})
                    loaded["features"] = deserialized_features
                geojson_data = loaded
            except Exception as e:
                logger.error(f"Failed to load constraint GeoJSON from storage path {storage_ptr.get('path')}: {str(e)}")
                geojson_data = None

        if geojson_data is None:
            # Backward compatibility: read inline geojson, if present
            inline = constraint_map.get("geojson")
            if inline and inline.get("features"):
                deserialized_features = []
                for feature in inline["features"]:
                    try:
                        geometry = json.loads(feature.get("geometry")) if isinstance(feature.get("geometry"), str) else feature.get("geometry")
                        deserialized_features.append({**feature, "geometry": geometry})
                    except json.JSONDecodeError:
                        continue
                inline["features"] = deserialized_features
                geojson_data = inline

        # Generate analysis summary
        areas_acres = constraint_map.get("areasAcres", {})
        buildable_area = areas_acres.get("buildable", 0)
        
        # Calculate total area and constraints
        total_area = areas_acres.get("boundary", 0)
        
        # Calculate total constrained area (excluding buildable)
        total_constraints = sum(acres for constraint, acres in areas_acres.items() if acres and constraint != "buildable")
        
        # Calculate percentages
        buildable_percentage = (buildable_area / total_area) * 100 if total_area > 0 else 0
        constraints_percentage = (total_constraints / total_area) * 100 if total_area > 0 else 0
        
        # Generate the summary
        summary = "Constraint Map Analysis is a critical component of energy project siting that identifies potential limitations and restrictions on land use. This analysis helps developers understand buildable areas, avoid environmentally sensitive zones, and comply with regulatory requirements. By mapping various constraints such as wetlands, flood zones, and setback requirements, it ensures project feasibility and minimizes environmental impact while optimizing land utilization.\n\n"
        
        summary += f"The total project area is {total_area:.2f} acres, of which {buildable_area:.2f} acres ({buildable_percentage:.1f}%) is buildable area."
        
        return ConstraintMapResponse(
            status="success",
            message="Existing constraint map retrieved successfully",
            geojson=geojson_data,
            areasAcres=constraint_map.get("areasAcres"),
            setbacks=constraint_map.get("setbacks"),
            analysis_summary=summary
        )
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error retrieving existing constraint map: {str(e)}")
        raise HTTPException(
            status_code=500, 
            detail=f"Error retrieving constraint map: {str(e)}"
        )

@router.post(
    "/constraint-map/stream",
    summary="Generate constraint map with real-time progress"
)
async def generate_constraint_map_stream(request: ConstraintMapRequest, current_user = Depends(get_current_user), db: Session = Depends(get_db)):
    """
    Generate constraint map with real-time progress updates for each constraint type.
    
    Returns Server-Sent Events (SSE) for real-time progress tracking.
    """
    if request.project_id:
        await require_project_access(current_user, request.project_id)

    from app.services.api_usage_service import record_api_usage, update_api_usage_status
    user_email = getattr(current_user, "email", None)
    log_id = None
    try:
        # Record usage at call start with running status
        log_id = record_api_usage(db, "/api/v1/geoprocessing/constraint-map/stream", user_email, status="running")
    except Exception:
        # Never break the endpoint on logging failure
        pass

    async def generate_progress():
        try:
            yield f"data: {json.dumps({'status': 'starting', 'progress': 0.0, 'step': 'Initializing', 'message': 'Starting constraint map generation...'})}\n\n"
            
            # 1. Validate input
            yield f"data: {json.dumps({'status': 'processing', 'progress': 0.1, 'step': 'Validation', 'message': 'Validating AOI geometry...'})}\n\n"
            
            if not request.boundary_geojson or not request.boundary_geojson.get("features"):
                yield f"data: {json.dumps({'status': 'error', 'progress': 0.0, 'step': 'Validation', 'message': 'boundary_geojson is required and must contain at least one feature'})}\n\n"
                # Mark failed
                if log_id:
                    try:
                        update_api_usage_status(db, log_id, "failed")
                    except Exception:
                        pass
                return

            boundary_features = request.boundary_geojson.get("features", [])
            exclusion_features = []
            if request.exclusion_geojson and request.exclusion_geojson.get("features"):
                exclusion_features = request.exclusion_geojson.get("features", [])

            # 2. Database validation
            yield f"data: {json.dumps({'status': 'processing', 'progress': 0.2, 'step': 'Database', 'message': 'Validating database connection...'})}\n\n"
            
            try:
                with get_db_connection() as conn:
                    conn.execute(text("SELECT 1")).scalar()
            except DatabaseConnectionError as e:
                yield f"data: {json.dumps({'status': 'error', 'progress': 0.0, 'step': 'Database', 'message': f'Database connection failed: {str(e)}'})}\n\n"
                # Mark failed
                if log_id:
                    try:
                        update_api_usage_status(db, log_id, "failed")
                    except Exception:
                        pass
                return

            # 3. Prepare geometry collections
            yield f"data: {json.dumps({'status': 'processing', 'progress': 0.3, 'step': 'Geometry', 'message': 'Preparing geometry collections...'})}\n\n"
            
            boundary_collection = {
                "type": "GeometryCollection",
                "geometries": [f["geometry"] for f in boundary_features]
            }
            exclusion_collection = {
                "type": "GeometryCollection", 
                "geometries": [f["geometry"] for f in exclusion_features]
            }

            # 3a. Build cache key using project_id as primary key (one cache entry per project)
            # This ensures only one cached constraint map exists per project
            cache_key = f"constraint_map:{request.project_id or 'no_project'}"
            
            # Helper function for stable hashing
            def _stable_hash(obj: Any) -> str:
                try:
                    return hashlib.md5(json.dumps(obj, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
                except Exception:
                    return hashlib.md5(str(obj).encode("utf-8")).hexdigest()
            
            # Store parameters for validation and cache invalidation
            setbacks_payload = {
                "federalWetland": request.federalWetlandSetback,
                "localWetland": request.localWetlandSetback,
                "floodland": request.floodlandSetback,
                "waterBody": request.waterBodySetback,
                "transmission": request.transmissionSetback,
                "boundary": request.boundarySetback,
                "building": request.buildingSetback,
                "road": request.roadSetback,
                "treeCanopy": request.treeCanopySetback,
                "treeCanopyThreshold": request.treeCanopyThreshold,
            }
            CACHE_TTL_SECONDS = 24 * 60 * 60  # 24 hours

            # Attempt cache lookup
            try:
                cached_value = cache_service.get(cache_key)
            except Exception:
                cached_value = None

            if cached_value:
                # Validate that cached parameters match current request
                cached_setbacks = cached_value.get('setbacks', {})
                cached_constraint_types = cached_value.get('constraintTypes', {})
                cached_geojson = cached_value.get('geojson', {})
                
                # Create current AOI signature for comparison
                current_aoi_signature = _stable_hash({
                    "boundary": boundary_collection,
                    "exclusion": exclusion_collection
                })
                
                # Get cached AOI signature (we need to store this in cache)
                cached_aoi_signature = cached_value.get('aoi_signature', '')
                
                # Check if parameters have changed
                parameters_changed = (
                    cached_setbacks != setbacks_payload or 
                    cached_constraint_types != request.constraintTypes or
                    cached_aoi_signature != current_aoi_signature
                )
                
                if parameters_changed:
                    # Parameters changed, invalidate cache and regenerate
                    change_details = []
                    if cached_setbacks != setbacks_payload:
                        change_details.append("setbacks")
                    if cached_constraint_types != request.constraintTypes:
                        change_details.append("constraint types")
                    if cached_aoi_signature != current_aoi_signature:
                        change_details.append("AOI geometry")
                    
                    logger.info(f"Constraint map parameters changed for project {request.project_id}: {', '.join(change_details)}. Invalidating cache.")
                    try:
                        cache_service.delete(cache_key)
                    except Exception as e:
                        logger.warning(f"Failed to delete cache for project {request.project_id}: {str(e)}")
                    cached_value = None
                else:
                    # Parameters match, use cached result
                    yield f"data: {json.dumps({'status': 'starting', 'progress': 0.0, 'step': 'Initializing', 'message': 'Using cached constraint map'})}\n\n"
                    response_data = {
                        'status': 'success',
                        'progress': 1.0,
                        'step': 'Complete',
                        'message': 'Constraint map served from cache',
                        'geojson': cached_value.get('geojson', {}),
                        'areasAcres': cached_value.get('areasAcres', {}),
                        'setbacks': cached_value.get('setbacks', setbacks_payload),
                        'constraintTypes': cached_value.get('constraintTypes', request.constraintTypes),
                        'aoi_signature': cached_value.get('aoi_signature', '')
                    }
                    yield f"data: {json.dumps(response_data)}\n\n"

                    # Mark success in usage log
                    if log_id:
                        try:
                            update_api_usage_status(db, log_id, "success")
                        except Exception:
                            pass
                    return

            # Log area size for debugging
            total_features = len(boundary_features) + len(exclusion_features)
            logger.info(f"Processing constraint map for {total_features} total features (boundary: {len(boundary_features)}, exclusion: {len(exclusion_features)})")
            
            # Get list of enabled constraints
            enabled_constraints = [k for k, v in request.constraintTypes.items() if v]
            total_constraints = len(enabled_constraints)
            
            yield f"data: {json.dumps({'status': 'processing', 'progress': 0.35, 'step': 'Planning', 'message': f'Processing {total_constraints} constraint types...', 'constraintStatuses': {k: 'pending' for k in enabled_constraints}})}\n\n"

            # 4. Process constraints individually with streaming updates
            all_constraint_features = []
            constraint_results = {}
            base_progress = 0.4
            progress_per_constraint = 0.5 / max(total_constraints, 1)
            
            # Use ThreadPoolExecutor for individual constraint processing
            loop = asyncio.get_event_loop()
            
            def process_individual_constraint(constraint_type):
                """Process a single constraint type"""
                try:
                    logger.info(f"Processing {constraint_type}")
                    
                    # Create modified constraint types with only this one enabled
                    single_constraint_types = {k: False for k in request.constraintTypes.keys()}
                    single_constraint_types[constraint_type] = True
                    
                    result = compute_processed_aoi(
                        boundary_collection,
                        exclusion_collection,
                        floodland_setback=request.floodlandSetback,
                        boundary_setback=request.boundarySetback,
                        building_setback=request.buildingSetback,
                        road_setback=request.roadSetback,
                        constraint_types=single_constraint_types,
                        federal_wetland_setback=request.federalWetlandSetback,
                        local_wetland_setback=request.localWetlandSetback,
                        water_body_setback=request.waterBodySetback,
                        transmission_setback=request.transmissionSetback,
                        tree_canopy_setback=request.treeCanopySetback,
                        tree_canopy_threshold=int(request.treeCanopyThreshold or 0)
                    )
                    
                    logger.info(f"Completed processing {constraint_type}")
                    return constraint_type, result
                    
                except Exception as e:
                    logger.error(f"Error processing {constraint_type}: {str(e)}")
                    raise

            # Process each constraint individually
            with ThreadPoolExecutor() as executor:
                for i, constraint_type in enumerate(enabled_constraints):
                    current_progress = base_progress + (i * progress_per_constraint)
                    
                    # Update status to processing
                    constraint_statuses = {k: 'pending' for k in enabled_constraints}
                    for j in range(i):
                        constraint_statuses[enabled_constraints[j]] = 'completed'
                    constraint_statuses[constraint_type] = 'processing'
                    
                    yield f"data: {json.dumps({'status': 'processing', 'progress': current_progress, 'step': f'Processing {constraint_type.title()}', 'message': f'Generating {constraint_type} constraints...', 'constraintStatuses': constraint_statuses})}\n\n"
                    
                    # Process this constraint
                    future = loop.run_in_executor(executor, process_individual_constraint, constraint_type)
                    
                    try:
                        processed_constraint_type, processed_result = await future
                        
                        if processed_result and processed_result.get("geojson"):
                            constraint_fc = processed_result["geojson"].get(constraint_type)
                            
                            if constraint_fc and constraint_fc.get("features"):
                                # Apply styling to features
                                styled_features = []
                                for feature in constraint_fc["features"]:
                                    styled_feature = {**feature}
                                    
                                    if constraint_type == "federalWetlands":
                                        styled_feature["properties"].update({
                                            "constraintType": "federalWetlands",  # Changed to plural
                                            "fillColor": get_wetland_color(feature["properties"].get("wetland_type", "Other")),
                                            "fillOpacity": 1,
                                            "strokeColor": "#003366",
                                            "strokeWidth": 1.5
                                        })
                                    elif constraint_type == "localWetlands":
                                        styled_feature["properties"].update({
                                            "constraintType": "localWetlands",  # Changed to plural
                                            "fillColor": get_wetland_color(feature["properties"].get("wetland_type", "Other")),
                                            "fillOpacity": 1,
                                            "strokeColor": "#0066CC",
                                            "strokeWidth": 1.5
                                        })
                                    elif constraint_type == "floodlands":
                                        styled_feature["properties"].update({
                                            "constraintType": "floodlands",  # Changed to plural 
                                            "fillColor": "#87CEEB",
                                            "fillOpacity": 1,
                                            "strokeColor": "#4169E1",
                                            "strokeWidth": 1.5
                                        })
                                    elif constraint_type == "waterBodies":
                                        styled_feature["properties"].update({
                                            "constraintType": "waterBodies",
                                            "fillColor": "#0E7490",
                                            "fillOpacity": 1,
                                            "strokeColor": "#0A5566",
                                            "strokeWidth": 1.5
                                        })
                                    elif constraint_type == "transmission":
                                        styled_feature["properties"].update({
                                            "constraintType": "transmission",
                                            "strokeColor": "#FF4500",
                                            "strokeWidth": 4,
                                            "strokeOpacity": 0.8
                                        })
                                    elif constraint_type == "buildings":
                                        building_type = styled_feature["properties"].get("building", "unknown")
                                        color = "#8B4513" if building_type in ["residential", "house"] else "#4169E1" if building_type in ["commercial", "retail", "office"] else "#696969"
                                        styled_feature["properties"].update({
                                            "constraintType": "buildings",
                                            "fillColor": color,
                                            "fillOpacity": 0.7,
                                            "strokeColor": "#000000",
                                            "strokeWidth": 1
                                        })
                                    elif constraint_type == "roads":   styled_feature["properties"].update({
                                            "constraintType": "roads",
                                            "strokeColor": "#FFFFFF",
                                            "strokeWidth": 3,
                                            "strokeOpacity": 0.8
                                        })
                                    elif constraint_type == "treeCanopy":
                                        styled_feature["properties"].update({
                                            "constraintType": "treeCanopy",
                                            "fillColor": "#228B22",
                                            "fillOpacity": 0.6,
                                            "strokeColor": "#006400",
                                            "strokeWidth": 1.2
                                        })
                                    
                                    styled_features.append(styled_feature)
                                
                                # Store the constraint result
                                constraint_results[constraint_type] = processed_result
                                
                                # Send constraint completion with GeoJSON data
                                constraint_statuses = {k: 'pending' for k in enabled_constraints}
                                for j in range(i + 1):
                                    constraint_statuses[enabled_constraints[j]] = 'completed'
                                for j in range(i + 1, len(enabled_constraints)):
                                    constraint_statuses[enabled_constraints[j]] = 'pending'
                                
                                constraint_geojson = {
                                    "type": "FeatureCollection",
                                    "features": styled_features
                                }
                                
                                completion_progress = base_progress + ((i + 1) * progress_per_constraint)
                                yield f"data: {json.dumps({'status': 'constraint_completed', 'progress': completion_progress, 'step': f'{constraint_type.title()} Complete', 'message': f'{constraint_type} constraints generated ({len(styled_features)} features)', 'constraintType': constraint_type, 'constraintGeoJSON': constraint_geojson, 'constraintStatuses': constraint_statuses})}\n\n"
                                
                                all_constraint_features.extend(styled_features)
                            else:
                                # No features for this constraint
                                constraint_statuses = {k: 'pending' for k in enabled_constraints}
                                for j in range(i + 1):
                                    constraint_statuses[enabled_constraints[j]] = 'completed'
                                for j in range(i + 1, len(enabled_constraints)):
                                    constraint_statuses[enabled_constraints[j]] = 'pending'
                                
                                completion_progress = base_progress + ((i + 1) * progress_per_constraint)
                                yield f"data: {json.dumps({'status': 'constraint_completed', 'progress': completion_progress, 'step': f'{constraint_type.title()} Complete', 'message': f'{constraint_type} constraints generated (no features found)', 'constraintType': constraint_type, 'constraintGeoJSON': {'type': 'FeatureCollection', 'features': []}, 'constraintStatuses': constraint_statuses})}\n\n"
                        
                    except Exception as e:
                        logger.error(f"Error processing {constraint_type}: {str(e)}")
                        # Mark as failed and continue
                        constraint_statuses = {k: 'pending' for k in enabled_constraints}
                        for j in range(i):
                            constraint_statuses[enabled_constraints[j]] = 'completed'
                        constraint_statuses[constraint_type] = 'failed'
                        
                        yield f"data: {json.dumps({'status': 'constraint_failed', 'progress': current_progress, 'step': f'{constraint_type.title()} Failed', 'message': f'Failed to generate {constraint_type}: {str(e)}', 'constraintType': constraint_type, 'constraintStatuses': constraint_statuses})}\n\n"

            # 5. Generate buildable areas
            yield f"data: {json.dumps({'status': 'processing', 'progress': 0.9, 'step': 'Generating Buildable Areas', 'message': 'Calculating buildable areas...'})}\n\n"
            
            # Run full computation to get buildable areas and area calculations
            def compute_final_result():
                return compute_processed_aoi(
                    boundary_collection,
                    exclusion_collection,
                    floodland_setback=request.floodlandSetback,
                    boundary_setback=request.boundarySetback,
                    building_setback=request.buildingSetback,
                    road_setback=request.roadSetback,
                    constraint_types=request.constraintTypes,
                    federal_wetland_setback=request.federalWetlandSetback,
                    local_wetland_setback=request.localWetlandSetback,
                    water_body_setback=request.waterBodySetback,
                    transmission_setback=request.transmissionSetback,
                    tree_canopy_setback=request.treeCanopySetback,
                    tree_canopy_threshold=int(request.treeCanopyThreshold or 0)
                )

            with ThreadPoolExecutor() as executor:
                future = loop.run_in_executor(executor, compute_final_result)
                final_result = await future

            # Add buildable areas to the response
            if final_result and final_result.get("geojson") and final_result["geojson"].get("buildable"):
                buildable_fc = final_result["geojson"]["buildable"]
                if buildable_fc and buildable_fc.get("features"):
                    for feature in buildable_fc["features"]:
                        feature["properties"].update({
                            "constraintType": "buildable",
                            "fillColor": "#FF8C00",
                            "fillOpacity": 0.5,
                            "strokeColor": "#FF8C00",
                            "strokeWidth": 2
                        })
                    all_constraint_features.extend(buildable_fc["features"])
                    
                    buildable_geojson = {
                        "type": "FeatureCollection",
                        "features": buildable_fc["features"]
                    }
                    
                    feature_count = len(buildable_fc.get('features', []))
                    yield f'data: {json.dumps({"status": "constraint_completed", "progress": 0.95, "step": "Buildable Areas Complete", "message": f"Buildable areas calculated ({feature_count} features)", "constraintType": "buildable", "constraintGeoJSON": buildable_geojson})}\n\n'

            # 7. Send final result first (before Firebase operations)
            final_constraint_geojson = {
                "type": "FeatureCollection",
                "features": all_constraint_features
            }
            
            # Create AOI signature for cache validation
            aoi_signature = _stable_hash({
                "boundary": boundary_collection,
                "exclusion": exclusion_collection
            })
            
            final_response = {
                "status": "success",
                "progress": 1.0,
                "step": "Complete",
                "message": "All constraints generated successfully",
                "geojson": final_constraint_geojson,
                "areasAcres": final_result.get("areasAcres", {}),
                "setbacks": {
                    "federalWetland": request.federalWetlandSetback,
                    "localWetland": request.localWetlandSetback,
                    "floodland": request.floodlandSetback,
                    "waterBody": request.waterBodySetback,
                    "transmission": request.transmissionSetback,
                    "boundary": request.boundarySetback,
                    "building": request.buildingSetback,
                    "road": request.roadSetback,
                    "treeCanopy": request.treeCanopySetback,
                    "treeCanopyThreshold": request.treeCanopyThreshold,
                },
                "constraintTypes": request.constraintTypes,
                "aoi_signature": aoi_signature
            }
            
            yield f"data: {json.dumps(final_response)}\n\n"
            
            # Clear any existing cache entries for this project before caching new result
            # This ensures only one cached constraint map exists per project
            try:
                cache_service.delete(cache_key)
                logger.info(f"Cleared existing constraint map cache for project {request.project_id}")
            except Exception as e:
                logger.warning(f"Failed to clear existing cache for project {request.project_id}: {str(e)}")
            
            # Cache final result for 7 days
            try:
                cache_service.set(cache_key, final_response, ttl=CACHE_TTL_SECONDS)
                logger.info(f"Cached new constraint map for project {request.project_id}")
            except Exception as e:
                logger.warning(f"Failed to cache constraint map for project {request.project_id}: {str(e)}")
            # Mark success once final result is emitted
            if log_id:
                try:
                    update_api_usage_status(db, log_id, "success")
                except Exception:
                    pass
            
            # 8. Save to Firebase in background (non-blocking)
            if request.project_id:
                # Create background task for Firebase operations
                async def save_to_firebase_background():
                    try:
                        logger.info(f"Starting background Firebase save for project {request.project_id}")
                        
                        all_features_geojson = {
                            "type": "FeatureCollection",
                            "features": all_constraint_features
                        }
                        
                        # Save to Firebase (non-blocking)
                        serialized_geojson = {
                            "type": "FeatureCollection",
                            "features": [
                                {**feature, "geometry": json.dumps(feature["geometry"])}
                                for feature in all_constraint_features
                            ]
                        }

                        # OFFLOAD: upload full GeoJSON to Storage and save pointer only
                        timestamp = datetime.utcnow().strftime("%Y%m%dT%H%M%S%fZ")
                        storage_path = f"projects/{request.project_id}/constraint_maps/{timestamp}.json"
                        storage_service.upload_bytes_to_path(
                            json.dumps(serialized_geojson).encode("utf-8"),
                            storage_path,
                            "application/json",
                        )

                        update_payload = {
                            "constraintMap": {
                                "geojsonStorage": {
                                    "bucket": storage_service._bucket.name if hasattr(storage_service, "_bucket") and storage_service._bucket else None,
                                    "path": storage_path,
                                },
                                "areasAcres": final_result.get("areasAcres", {}),
                                "setbacks": {
                                    "federalWetland": request.federalWetlandSetback,
                                    "localWetland": request.localWetlandSetback,
                                    "floodland": request.floodlandSetback,
                                    "waterBody": request.waterBodySetback,
                                    "transmission": request.transmissionSetback,
                                    "boundary": request.boundarySetback,
                                    "building": request.buildingSetback,
                                    "road": request.roadSetback,
                                    "treeCanopy": request.treeCanopySetback,
                                },
                                "constraintTypes": request.constraintTypes,
                                "generatedAt": datetime.utcnow().isoformat(),
                            },
                            "updatedAt": firestore.SERVER_TIMESTAMP,
                        }
                        await DatabaseService.update_document("projects", request.project_id, update_payload)
                        logger.info(f"Successfully saved constraint map to Firebase for project {request.project_id}")

                        # Invalidate cached report data since constraint map changed
                        try:
                            pattern = f"full_report:{request.project_id}:*"
                            deleted_count = cache_service.clear_pattern(pattern)
                            logger.info(f"Invalidated {deleted_count} cached report entries for project {request.project_id} after constraint map update (background)")
                        except Exception as e:
                            logger.warning(f"Failed to invalidate cache for project {request.project_id} (background): {str(e)}")

                        # Generate metadata in background after successful constraint map generation
                        try:
                            metadata_request = GenerateMetadataRequest(project_id=request.project_id)
                            await generate_metadata(metadata_request)
                            logger.info(f"Successfully generated metadata for project {request.project_id}")
                        except Exception as e:
                            logger.error(f"Non-fatal error generating metadata after constraint map: {str(e)}")

                    except Exception as e:
                        logger.error(f"Error saving to Firebase (background task): {str(e)}")
                
                # Start background task without waiting for it
                asyncio.create_task(save_to_firebase_background())
            
        except Exception as e:
            logger.error(f"Error in streaming constraint map generation: {str(e)}")
            # Mark failed on unexpected error
            if log_id:
                try:
                    update_api_usage_status(db, log_id, "failed")
                except Exception:
                    pass
            yield f"data: {json.dumps({'status': 'error', 'progress': 0.0, 'step': 'Error', 'message': f'Error: {str(e)}'})}\n\n"

    return StreamingResponse(
        generate_progress(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "*",
            "X-Accel-Buffering": "no",  # Disable proxy buffering for real-time streaming
            "Transfer-Encoding": "chunked",
        }
    )

# Financial incentives endpoint (Low-Income Community only)
async def get_financial_incentives_report(request: FinancialIncentivesRequest, current_user=Depends(get_current_user)):
    """
    Get Low-Income Community features that intersect with the provided GeoJSON geometry.
    This endpoint now returns ONLY Low-Income Community (LIC) features.
    Energy Community features are served by a separate endpoint: /energy-community.
    """
    db = None
    try:
        # Get database connection
        db = next(get_db())
        logger.info("Successfully connected to database for financial incentives report.")
                
        # Validate and extract geometries 
        if not request.geojson or "features" not in request.geojson or not request.geojson.get("features"):
            raise HTTPException(status_code=400, detail="Invalid GeoJSON: Expected FeatureCollection with at least one feature.")
        
        geometries = [feature["geometry"] for feature in request.geojson["features"] if feature.get("geometry")]
                
        if not geometries:
            raise HTTPException(status_code=400, detail="No valid geometries found in FeatureCollection.")
        
        # Use safe geometry repair for PostGIS operations
        from app.utils.geometry_repair import create_safe_geojson_object_for_postgis
        
        # Create GeoJSON with repaired geometries
        geojson_for_repair = {
            "type": "FeatureCollection",
            "features": [{"type": "Feature", "geometry": geom, "properties": {}} for geom in geometries]
        }
        clean_geojson = create_safe_geojson_object_for_postgis(geojson_for_repair)
        # Build a GeometryCollection for ST_GeomFromGeoJSON
        import json as _json
        geometry_collection = {
            "type": "GeometryCollection",
            "geometries": [f.get("geometry") for f in clean_geojson.get("features", []) if f.get("geometry")]
        }
        geojson_str = _json.dumps(geometry_collection)

        country_code = getattr(request, "country_code", None) or "US"
        ec_lic_table = section_data_source_resolver.get_table_sync(
            country_code, "financial_incentives", "ec_lic"
        )

        # SQL query to find intersecting Low-Income Community features only
        # Filter strictly to LIC layer names; Energy Community moved to /energy-community
        query = text(
            f"""
            WITH aoi_raw AS (
                SELECT ST_SetSRID(ST_GeomFromGeoJSON(:geojson), 4326) AS geom
            ),
            aoi_valid AS (
                SELECT ST_MakeValid(ST_Force2D(geom)) AS geom FROM aoi_raw
            ),
            aoi_poly AS (
                SELECT ST_UnaryUnion(ST_CollectionExtract(geom, 3)) AS geom FROM aoi_valid
            ),
            aoi AS (
                SELECT geom FROM aoi_poly
            )
            SELECT jsonb_build_object(
                'type', 'FeatureCollection',
                'features', COALESCE(jsonb_agg(
                    jsonb_build_object(
                        'type', 'Feature',
                        'geometry', ST_AsGeoJSON(t.geometry)::jsonb,
                        'properties', to_jsonb(t) - 'geometry'
                    )
                ), '[]'::jsonb)
            )
            FROM {ec_lic_table} t, aoi
            WHERE ST_Intersects(t.geometry, aoi.geom)
              AND t.layer_name IN (
                :lic_opt2_ppc,
                :lic_opt1_cejst,
                :lic_cat1
              );
            """
        )
        
        logger.info("Executing financial incentives report query")
        result = db.execute(
            query,
            {
                "geojson": geojson_str,
                "lic_opt2_ppc": "Additional Selection Criteria  Geographic Option 2  Persistent Poverty County",
                "lic_opt1_cejst": "Additional Selection Criteria  Geographic Option 1  CEJST Energy",
                "lic_cat1": "Category_1_Eligibility_from_20240901_through",
            },
        )
        result_data = result.scalar()
        logger.info("Financial incentives report query executed successfully.")
        
        # Add color and style properties to each LIC feature based on layer_name
        COLOR_MAP = {
            "Additional Selection Criteria  Geographic Option 2  Persistent Poverty County": "#814b94",  # deep lavender
            "Additional Selection Criteria  Geographic Option 1  CEJST Energy": "#d3c3dd",            # light lavender
            "Category_1_Eligibility_from_20240901_through": "#84b69a",                                # sage green
        }
        
        # Add color and style properties to each feature
        if result_data and "features" in result_data:
            for feature in result_data["features"]:
                layer_name = feature.get("properties", {}).get("layer_name", "")
                feature["properties"]["fillColor"] = COLOR_MAP.get(layer_name, "#cccccc")
                feature["properties"]["fillOpacity"] = 0.2
                feature["properties"]["strokeColor"] = "#000000"
                feature["properties"]["strokeWidth"] = 2
        
        return result_data
        
    except HTTPException as he:
        raise he
    except Exception as e:
        logger.error(f"Error in financial incentives report: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Error processing financial incentives report: {str(e)}")
    finally:
        if db:
            db.close()
            logger.info("Database connection closed for financial incentives report.")

async def get_energy_community_report(request: FinancialIncentivesRequest, current_user=Depends(get_current_user)):
    """
    Get Energy Community features from the new IRS-based table that intersect with the provided AOI GeoJSON.
    The response is a GeoJSON FeatureCollection with basic styling properties aligned to the frontend legend.
    """
    db = None
    try:
        db = next(get_db())
        logger.info("Connected to database for energy community report.")

        # Validate AOI
        if not request.geojson or "features" not in request.geojson or not request.geojson.get("features"):
            raise HTTPException(status_code=400, detail="Invalid GeoJSON: Expected FeatureCollection with at least one feature.")

        geometries = [f.get("geometry") for f in request.geojson.get("features", []) if f.get("geometry")]
        if not geometries:
            raise HTTPException(status_code=400, detail="No valid geometries found in FeatureCollection.")

        # Use safe geometry repair for PostGIS operations
        from app.utils.geometry_repair import create_safe_geojson_object_for_postgis
        
        # Create GeoJSON with repaired geometries
        geojson_for_repair = {
            "type": "FeatureCollection",
            "features": [{"type": "Feature", "geometry": geom, "properties": {}} for geom in geometries]
        }
        clean_geojson = create_safe_geojson_object_for_postgis(geojson_for_repair)
        import json as _json
        geometry_collection = {
            "type": "GeometryCollection",
            "geometries": [f.get("geometry") for f in clean_geojson.get("features", []) if f.get("geometry")]
        }
        geojson_str = _json.dumps(geometry_collection)

        country_code = getattr(request, "country_code", None) or "US"
        energy_community_table = section_data_source_resolver.get_table_sync(
            country_code, "financial_incentives", "energy_community"
        )

        # Query new single-table EC dataset
        query = text(
            f"""
            WITH aoi_raw AS (
                SELECT ST_SetSRID(ST_GeomFromGeoJSON(:geojson), 4326) AS geom
            ),
            aoi_valid AS (
                SELECT ST_MakeValid(ST_Force2D(geom)) AS geom FROM aoi_raw
            ),
            aoi_poly AS (
                SELECT ST_UnaryUnion(ST_CollectionExtract(geom, 3)) AS geom FROM aoi_valid
            ),
            aoi AS (
                SELECT geom FROM aoi_poly
            )
            SELECT jsonb_build_object(
                'type', 'FeatureCollection',
                'features', COALESCE(jsonb_agg(
                    jsonb_build_object(
                        'type', 'Feature',
                        'geometry', ST_AsGeoJSON(t.geom)::jsonb,
                        'properties', to_jsonb(t) - 'geom'
                    )
                ), '[]'::jsonb)
            )
            FROM {energy_community_table} t, aoi
            WHERE ST_Intersects(t.geom, aoi.geom);
            """
        )

        logger.info("Executing energy community report query")
        result = db.execute(query, {"geojson": geojson_str})
        data = result.scalar()
        logger.info("Energy community report query executed successfully.")

        # Apply legend-aligned colors using symbology.
        # "Unlikely Qualifies" and "Unlikely to Qualify" are the same status.
        from app.services.screenshot_section_config import energy_community_fill_color

        if data and "features" in data:
            for feature in data["features"]:
                props = feature.get("properties", {})
                symb = props.get("symbology", "")
                feature["properties"]["fillColor"] = energy_community_fill_color(symb)
                # Increase default opacity for better visibility in screenshots/maps
                feature["properties"]["fillOpacity"] = 0.6
                feature["properties"]["strokeColor"] = "#000000"
                feature["properties"]["strokeWidth"] = 2
                feature["properties"]["dataSource"] = "IRS"

        return data

    except HTTPException as he:
        raise he
    except Exception as e:
        logger.error(f"Error in energy community report: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Error processing energy community report: {str(e)}")
    finally:
        if db:
            db.close()
            logger.info("Database connection closed for energy community report.")

async def get_opportunity_zones_report(request: FinancialIncentivesRequest, current_user=Depends(get_current_user)):
    """
    Get CDFI Opportunity Zones features that intersect with the provided AOI GeoJSON.
    The response is a GeoJSON FeatureCollection with styling properties.
    """
    db = None
    try:
        db = next(get_db())
        logger.info("Connected to database for opportunity zones report.")

        # Validate AOI
        if not request.geojson or "features" not in request.geojson or not request.geojson.get("features"):
            raise HTTPException(status_code=400, detail="Invalid GeoJSON: Expected FeatureCollection with at least one feature.")

        geometries = [f.get("geometry") for f in request.geojson.get("features", []) if f.get("geometry")]
        if not geometries:
            raise HTTPException(status_code=400, detail="No valid geometries found in FeatureCollection.")

        # Use safe geometry repair for PostGIS operations
        from app.utils.geometry_repair import create_safe_geojson_object_for_postgis
        
        # Create GeoJSON with repaired geometries
        geojson_for_repair = {
            "type": "FeatureCollection",
            "features": [{"type": "Feature", "geometry": geom, "properties": {}} for geom in geometries]
        }
        clean_geojson = create_safe_geojson_object_for_postgis(geojson_for_repair)
        import json as _json
        geometry_collection = {
            "type": "GeometryCollection",
            "geometries": [f.get("geometry") for f in clean_geojson.get("features", []) if f.get("geometry")]
        }
        geojson_str = _json.dumps(geometry_collection)

        country_code = getattr(request, "country_code", None) or "US"
        opportunity_zones_table = section_data_source_resolver.get_table_sync(
            country_code, "financial_incentives", "opportunity_zones"
        )

        # Query opportunity_zones table
        query = text(
            f"""
            WITH aoi_raw AS (
                SELECT ST_SetSRID(ST_GeomFromGeoJSON(:geojson), 4326) AS geom
            ),
            aoi_valid AS (
                SELECT ST_MakeValid(ST_Force2D(geom)) AS geom FROM aoi_raw
            ),
            aoi_poly AS (
                SELECT ST_UnaryUnion(ST_CollectionExtract(geom, 3)) AS geom FROM aoi_valid
            ),
            aoi AS (
                SELECT geom FROM aoi_poly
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
                                        oz.geometry,
                                        0.000001
                                    )
                                )
                            )
                        )::jsonb,
                        'properties', to_jsonb(oz) - 'geometry'
                            || jsonb_build_object(
                                'layer_name', 'CDFI Opportunity Zones'
                            )
                    )
                ), '[]'::jsonb)
            )
            FROM {opportunity_zones_table} oz, aoi
            -- The table holds every census tract with its CDFI eligibility flags; only qualified tracts
            -- are zones (as the map layer shades them). Values are 'Yes' / 'No' / 'NO'.
            WHERE ST_Intersects(oz.geometry, aoi.geom)
              AND upper(trim(oz.ia_qualified)) = 'YES';
            """
        )

        logger.info("Executing opportunity zones report query")
        result = db.execute(query, {"geojson": geojson_str})
        data = result.scalar()
        logger.info("Opportunity zones report query executed successfully.")

        OPPORTUNITY_ZONES_COLOR = "#6DE1D2"

        if data and "features" in data:
            for feature in data["features"]:
                feature["properties"]["fillColor"] = OPPORTUNITY_ZONES_COLOR
                feature["properties"]["fillOpacity"] = 0.5
                feature["properties"]["strokeColor"] = "#096B68"
                feature["properties"]["strokeWidth"] = 2
                feature["properties"]["zone_type"] = "federal"
                feature["properties"]["dataSource"] = "CDFI Opportunity Zones"

        return data

    except HTTPException as he:
        raise he
    except Exception as e:
        logger.error(f"Error in opportunity zones report: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Error processing opportunity zones report: {str(e)}")
    finally:
        if db:
            db.close()
            logger.info("Database connection closed for opportunity zones report.")

async def get_state_opportunity_zones_report(request: FinancialIncentivesRequest, current_user=Depends(get_current_user)):
    """Return state opportunity-zone points and polygons intersecting the AOI."""
    db = None
    try:
        db = next(get_db())
        logger.info("Connected to database for state opportunity zones report.")

        if not request.geojson or "features" not in request.geojson or not request.geojson.get("features"):
            raise HTTPException(status_code=400, detail="Invalid GeoJSON: Expected FeatureCollection with at least one feature.")

        geometries = [
            feature.get("geometry")
            for feature in request.geojson.get("features", [])
            if feature.get("geometry")
        ]
        if not geometries:
            raise HTTPException(status_code=400, detail="No valid geometries found in FeatureCollection.")

        from app.utils.geometry_repair import create_safe_geojson_object_for_postgis

        clean_geojson = create_safe_geojson_object_for_postgis({
            "type": "FeatureCollection",
            "features": [
                {"type": "Feature", "geometry": geometry, "properties": {}}
                for geometry in geometries
            ],
        })
        import json as _json

        geometry_collection = {
            "type": "GeometryCollection",
            "geometries": [
                feature.get("geometry")
                for feature in clean_geojson.get("features", [])
                if feature.get("geometry")
            ],
        }
        geojson_str = _json.dumps(geometry_collection)

        country_code = getattr(request, "country_code", None) or "US"
        zones_table = section_data_source_resolver.get_table_sync(
            country_code, "financial_incentives", "state_opportunity_zones"
        )
        query = text(
            f"""
            WITH aoi_raw AS (
                SELECT ST_SetSRID(ST_GeomFromGeoJSON(:geojson), 4326) AS geom
            ),
            aoi_valid AS (
                SELECT ST_MakeValid(ST_Force2D(geom)) AS geom FROM aoi_raw
            ),
            aoi AS (
                SELECT ST_UnaryUnion(ST_CollectionExtract(geom, 3)) AS geom
                FROM aoi_valid
            )
            SELECT jsonb_build_object(
                'type', 'FeatureCollection',
                'features', COALESCE(jsonb_agg(
                    jsonb_build_object(
                        'type', 'Feature',
                        'geometry', ST_AsGeoJSON(ST_Force2D(oz.geom))::jsonb,
                        'properties', (to_jsonb(oz) - 'geom') || jsonb_build_object(
                            'layer_name', 'State Opportunity Zones',
                            'fillColor', '#3B82F6',
                            'fillOpacity', 0.5,
                            'strokeColor', '#1D4ED8',
                            'strokeWidth', 2,
                            'project_relationship', 'intersects'
                        )
                    )
                ), '[]'::jsonb)
            )
            FROM {zones_table} oz, aoi
            WHERE oz.geom IS NOT NULL
              AND ST_Intersects(oz.geom, aoi.geom);
            """
        )
        result = db.execute(query, {"geojson": geojson_str})
        return result.scalar()

    except HTTPException as he:
        raise he
    except Exception as e:
        logger.error(f"Error in state opportunity zones report: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Error processing state opportunity zones report: {str(e)}")
    finally:
        if db:
            db.close()
            logger.info("Database connection closed for state opportunity zones report.")

class PVSystemRequest(BaseModel):
    project_id: str  # Project ID to fetch constraint map data from
    dc_ac_ratio: Optional[float] = 1.4  # DC/AC ratio between 1.20-1.40

class PVSystemResponse(BaseModel):
    dc_capacity_mw: float
    selected_module: dict  # {wattage: int, count: int, manufacturer: str}
    ac_capacity_mw: float
    inverter_config: dict  # {type: str, count: int, individual_capacity_kw: float}
    dc_ac_ratio_achieved: float
    system_summary: dict

@router.post(
    "/pv-system-design",
    response_model=PVSystemResponse,
    summary="Design PV system configuration based on project's buildable area"
)
async def design_pv_system_endpoint(request: PVSystemRequest, current_user=Depends(get_current_user)):
    """HTTP entry point: the report pipeline calls design_pv_system directly, already authorized."""
    await require_project_access(current_user, request.project_id)
    return await design_pv_system(request, current_user)


async def design_pv_system(request: PVSystemRequest, current_user=Depends(get_current_user)):
    """
    Design optimal PV system configuration based on project's buildable area.
    
    Process:
    1. Fetch constraint map data from project
    2. Extract buildable area
    3. Calculate DC capacity using 3.5 acres/MWp ratio
    4. Select optimal Q-cells module (570W-590W) for best fit
    5. Determine inverter configuration (String 125kW or Central 4.4MW)
    6. Calculate final AC capacity based on actual inverter count
    
    Args:
        request: PVSystemRequest with project_id and optional DC/AC ratio
        
    Returns:
        PVSystemResponse with complete system design specifications
    """
    try:
        logger.info(f"Starting PV system design for project {request.project_id}")
        
        # Fetch project constraint map data from Firestore
        project_data = await DatabaseService.get_document("projects", request.project_id)
        if not project_data:
            raise HTTPException(status_code=404, detail=f"No project found for this id.")
        
        # Check if user has provided capacity values
        pv_system_design = project_data.get("pvSystemDesign", {})
        user_provided_capacity = pv_system_design.get("user_provided_capacity", False)
        user_dc_capacity_mw = pv_system_design.get("dc_capacity_mw")
        user_ac_capacity_mw = pv_system_design.get("ac_capacity_mw")
        
        # Initialize buildable_area_acres for later use
        buildable_area_acres = 0
        
        # Try to get buildable area from constraint map (for system summary, even if user provided capacity)
        constraint_map = project_data.get("constraintMap")
        if constraint_map:
            areas_acres = constraint_map.get("areasAcres", {})
            buildable_area_acres = areas_acres.get("buildable", 0)
        
        # If user provided capacity, use those values
        if user_provided_capacity and user_dc_capacity_mw is not None:
            logger.info(f"Using user-provided capacity: DC={user_dc_capacity_mw} MW, AC={user_ac_capacity_mw} MW")
            dc_capacity_mw = user_dc_capacity_mw
            dc_capacity_w = dc_capacity_mw * 1_000_000  # Convert to watts
            
            # If user also provided AC capacity, use it; otherwise calculate from DC
            if user_ac_capacity_mw is not None:
                # Use user-provided AC capacity, but still need to design the system
                # We'll use the DC capacity to determine module count, then adjust inverter count
                # to match the user's AC capacity as closely as possible
                target_ac_capacity_mw = user_ac_capacity_mw
            else:
                # User provided DC but not AC, calculate AC from DC/AC ratio
                if not (1.20 <= request.dc_ac_ratio <= 1.40):
                    raise HTTPException(status_code=400, detail="DC/AC ratio must be between 1.20 and 1.40")
                target_ac_capacity_mw = dc_capacity_mw / request.dc_ac_ratio
        else:
            # Use buildable area to calculate capacity (original flow)
            if not constraint_map:
                raise HTTPException(
                    status_code=400, 
                    detail="No constraint map found for this project. Please generate constraint map first."
                )
            
            if buildable_area_acres <= 0:
                raise HTTPException(
                    status_code=400, 
                    detail="No buildable area available. Please generate constraint map first."
                )
            
            logger.info(f"Found buildable area: {buildable_area_acres} acres")
            
            # Validate DC/AC ratio
            if not (1.20 <= request.dc_ac_ratio <= 1.40):
                raise HTTPException(status_code=400, detail="DC/AC ratio must be between 1.20 and 1.40")
            
            # 1. Calculate DC capacity (3.5 acres per MWp)
            dc_capacity_mw = buildable_area_acres / 3.5
            dc_capacity_w = dc_capacity_mw * 1_000_000  # Convert to watts
            target_ac_capacity_mw = dc_capacity_mw / request.dc_ac_ratio
        
        # 2. Select optimal Q-cells module
        available_modules = [570, 575, 580, 585]  # Watts: the Q.PEAK DUO XL-G11 series stops at 585 W
        module_options = {}
        
        for wattage in available_modules:
            module_count = dc_capacity_w / wattage
            # Store both the exact count and how close it is to a whole number
            fractional_part = abs(module_count - round(module_count))
            module_options[wattage] = {
                "count": module_count,
                "rounded_count": round(module_count),
                "fractional_deviation": fractional_part
            }
        
        # Select module with smallest fractional deviation (closest to whole number)
        best_module_wattage = min(module_options.keys(), 
                                key=lambda w: module_options[w]["fractional_deviation"])
        
        selected_module_count = module_options[best_module_wattage]["rounded_count"]
        actual_dc_capacity_mw = (selected_module_count * best_module_wattage) / 1_000_000
        
        # 3. Calculate AC capacity estimate
        # Use target_ac_capacity_mw if user provided AC capacity, otherwise calculate from DC/AC ratio
        if user_provided_capacity and user_ac_capacity_mw is not None:
            ac_capacity_estimate_mw = target_ac_capacity_mw
        else:
            ac_capacity_estimate_mw = actual_dc_capacity_mw / request.dc_ac_ratio
        ac_capacity_estimate_kw = ac_capacity_estimate_mw * 1000
        
        # 4. Determine inverter configuration with DC/AC ratio constraints (1.20 to 1.40)
        if ac_capacity_estimate_mw < 10.0:  # Less than 10MW AC - use string inverters
            inverter_type = "String"
            inverter_capacity_kw = 125.0
            inverter_capacity_mw = inverter_capacity_kw / 1000
            
        else:  # 10MW AC or more - use central inverters
            inverter_type = "Central"
            inverter_capacity_kw = 4400.0  # 4.4MW = 4400kW
            inverter_capacity_mw = inverter_capacity_kw / 1000
        
        # Handle user-provided capacity vs calculated capacity differently
        if user_provided_capacity and user_ac_capacity_mw is not None:
            # User provided AC capacity - use it exactly as provided, no ratio constraints
            logger.info(f"Using user-provided AC capacity: {user_ac_capacity_mw} MW (no ratio constraints applied)")
            final_ac_capacity_mw = user_ac_capacity_mw
            
            # Calculate inverter count to match user's AC capacity as closely as possible
            final_inverter_count = round(user_ac_capacity_mw / inverter_capacity_mw)
            if final_inverter_count < 1:
                final_inverter_count = 1
            
            # Use the user's exact AC capacity, not the inverter count * capacity
            # This ensures we return exactly what the user specified
            achieved_dc_ac_ratio = actual_dc_capacity_mw / final_ac_capacity_mw
            
            logger.info(f"User-provided capacity: DC={actual_dc_capacity_mw:.3f} MW, AC={final_ac_capacity_mw:.3f} MW, Ratio={achieved_dc_ac_ratio:.3f}")
        else:
            # Original logic for buildable area-based calculations with ratio constraints
            initial_inverter_count = round(ac_capacity_estimate_mw / inverter_capacity_mw)
            
            # Ensure minimum of 1 inverter
            if initial_inverter_count < 1:
                initial_inverter_count = 1
                
            # Calculate initial AC capacity and DC/AC ratio
            initial_ac_capacity_mw = initial_inverter_count * inverter_capacity_mw
            initial_dc_ac_ratio = actual_dc_capacity_mw / initial_ac_capacity_mw
            
            # Adjust inverter count to keep DC/AC ratio between 1.20 and 1.40
            final_inverter_count = initial_inverter_count
            
            # If ratio is too high (>1.40), add more inverters to reduce it
            while initial_dc_ac_ratio > 1.40:
                final_inverter_count += 1
                temp_ac_capacity_mw = final_inverter_count * inverter_capacity_mw
                initial_dc_ac_ratio = actual_dc_capacity_mw / temp_ac_capacity_mw
                
            # If ratio is too low (<1.20), remove inverters to increase it (but keep minimum of 1)
            while initial_dc_ac_ratio < 1.20 and final_inverter_count > 1:
                final_inverter_count -= 1
                temp_ac_capacity_mw = final_inverter_count * inverter_capacity_mw
                initial_dc_ac_ratio = actual_dc_capacity_mw / temp_ac_capacity_mw
            
            # Final calculations
            final_ac_capacity_mw = final_inverter_count * inverter_capacity_mw
            achieved_dc_ac_ratio = actual_dc_capacity_mw / final_ac_capacity_mw
            
            # Validate that we're within constraints (only for calculated capacity)
            if not (1.20 <= achieved_dc_ac_ratio <= 1.40):
                logger.warning(f"DC/AC ratio {achieved_dc_ac_ratio:.3f} is outside acceptable range (1.20-1.40)")
                # Force it to be within range by adjusting AC capacity if needed
                if achieved_dc_ac_ratio > 1.40:
                    # Need more AC capacity
                    min_ac_capacity_mw = actual_dc_capacity_mw / 1.40
                    final_inverter_count = max(1, math.ceil(min_ac_capacity_mw / inverter_capacity_mw))
                elif achieved_dc_ac_ratio < 1.20:
                    # Need less AC capacity  
                    max_ac_capacity_mw = actual_dc_capacity_mw / 1.20
                    final_inverter_count = max(1, math.floor(max_ac_capacity_mw / inverter_capacity_mw))
                
                final_ac_capacity_mw = final_inverter_count * inverter_capacity_mw
                achieved_dc_ac_ratio = actual_dc_capacity_mw / final_ac_capacity_mw
        
        # 6. Prepare response
        selected_module = {
            "wattage": best_module_wattage,
            "count": selected_module_count,
            "manufacturer": "Q-cells",
            "model": f"Q.PEAK DUO XL-G11 {best_module_wattage}W"
        }
        
        # For inverter config, use the actual final AC capacity (user-provided or calculated)
        inverter_config = {
            "type": inverter_type,
            "count": final_inverter_count,
            "individual_capacity_kw": inverter_capacity_kw,
            "total_capacity_mw": final_ac_capacity_mw  # This will be user's exact value if provided
        }
        
        # Calculate system summary
        # If buildable area is not available (user provided capacity), use calculated values
        if buildable_area_acres > 0:
            system_summary = {
                "land_area_acres": buildable_area_acres,
                "land_utilization_ratio": 1.0,  # 100% of buildable area is used
                "dc_capacity_per_acre": actual_dc_capacity_mw / buildable_area_acres,
                "system_efficiency": (final_ac_capacity_mw / actual_dc_capacity_mw) if actual_dc_capacity_mw > 0 else 0  # AC/DC ratio (inverter efficiency)
            }
        else:
            # User provided capacity without constraint map - use placeholder values
            system_summary = {
                "land_area_acres": 0,
                "land_utilization_ratio": 1.0,
                "dc_capacity_per_acre": 0,
                "system_efficiency": (final_ac_capacity_mw / actual_dc_capacity_mw) if actual_dc_capacity_mw > 0 else 0
            }
        
        logger.info(f"PV system design completed: {actual_dc_capacity_mw:.2f}MW DC, {final_ac_capacity_mw:.2f}MW AC")

        # Save PV system design to project for future use
        try:
            pv_system_data = {
                "dc_capacity_mw": round(actual_dc_capacity_mw, 3),
                "selected_module": selected_module,
                "ac_capacity_mw": round(final_ac_capacity_mw, 3),
                "inverter_config": inverter_config,
                "dc_ac_ratio_achieved": round(achieved_dc_ac_ratio, 2),
                "system_summary": system_summary,
                "generated_at": datetime.utcnow().isoformat()
            }
            
            await DatabaseService.update_document(
                "projects",
                request.project_id,
                {"pvSystemDesign": pv_system_data, "updatedAt": firestore.SERVER_TIMESTAMP}
            )
            
            logger.info(f"PV system design saved to Firestore for project {request.project_id}")
            
        except Exception as save_error:
            logger.error(f"Failed to save PV system design to Firestore: {str(save_error)}")
            # Don't fail the entire request if save fails - just log the error
        
        return PVSystemResponse(
            dc_capacity_mw=round(actual_dc_capacity_mw, 3),
            selected_module=selected_module,
            ac_capacity_mw=round(final_ac_capacity_mw, 3),
            inverter_config=inverter_config,
            dc_ac_ratio_achieved=round(achieved_dc_ac_ratio, 2),
            system_summary=system_summary
        )
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error in PV system design: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Internal server error: {str(e)}")

async def generate_metadata(request: GenerateMetadataRequest, current_user=None):
    """
    Generate metadata for a project including center point coordinates and location.
    Called internally after constraint map generation.
    """
    try:
        project_data = await DatabaseService.get_document("projects", request.project_id)
        if not project_data:
            raise HTTPException(status_code=404, detail="No project found for this id.")

        aoi_features = project_data.get("aoiFeatures", [])
        if not aoi_features:
            raise HTTPException(status_code=404, detail="No AOI features found for project.")

        deserialized_features = []
        for feature in aoi_features:
            if isinstance(feature.get("geometry"), str):
                try:
                    feature["geometry"] = json.loads(feature["geometry"])
                except json.JSONDecodeError:
                    continue
            deserialized_features.append(feature)

        if not deserialized_features:
            raise HTTPException(status_code=404, detail="No valid AOI features found for project.")

        geometries = []
        for feature in deserialized_features:
            try:
                geom = shape(feature["geometry"])
                if not geom.is_empty:
                    geometries.append(geom)
            except Exception as e:
                logger.error(f"Error converting feature to geometry: {str(e)}")
                continue

        if not geometries:
            raise HTTPException(status_code=404, detail="No valid geometries found in AOI features.")

        combined_geom = unary_union(geometries)
        center_point = combined_geom.centroid
        center_lat = center_point.y
        center_lng = center_point.x

        location_data = await get_project_location(center_lat, center_lng)

        update_data = {
            "projectCoordinates": [center_lat, center_lng],
            "projectLocation": location_data,
            "metadataGeneratedAt": datetime.utcnow().isoformat(),
            "updatedAt": firestore.SERVER_TIMESTAMP
        }

        await DatabaseService.update_document("projects", request.project_id, update_data)

        return GenerateMetadataResponse(
            status="success",
            message="Project metadata generated successfully",
            project_coordinates=[center_lat, center_lng],
            project_location=location_data
        )

    except Exception as e:
        logger.error(f"Error generating metadata: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Error generating metadata: {str(e)}")


async def electrical_infra(request: ElectricalInfraRequest, current_user=Depends(get_current_user)):
    """
    1. Load project document from Firestore by project_id
    2. Extract buildable geometry & acreage from constraintMap
    3. Call electricinfra() and return its output directly
    """
    try:
        project = await DatabaseService.get_document("projects", request.project_id)
        if not project:
            raise HTTPException(status_code=404, detail=f"No project found for this id.")

        constraint_map = project.get("constraintMap") or {}
        areas = constraint_map.get("areasAcres", {})
        buildable_acreage = areas.get("buildable", 0.0)

        # ðŸ‘‰ Pull AOI geometries from the Firestore field "aoiFeatures" at the root of the document
        raw_aoi = project.get("aoiFeatures", [])
        features = []
        for entry in raw_aoi:
            geom = entry.get("geometry")
            # Firestore sometimes stores this as a JSON-string
            if isinstance(geom, str):
                geom = json.loads(geom)
            features.append({
                "type": "Feature",
                "geometry": geom,
                "properties": { k: v for k, v in entry.items() if k != "geometry" }
            })
        buildable_geojson = {
            "type": "FeatureCollection",
            "features": features
        }

        # Get project coordinates if available
        project_coordinates = project.get("projectCoordinates")
        
        # call your service
        infra = electricinfra(buildable_geojson, buildable_acreage, project_coordinates)

        # Normalize county_name for DB lookup:
        # 1) lowercase, 2) drop the word "county", 3) remove any non-alphanumeric chars
        raw_county = request.county_name or ""
        normalized_county = raw_county.lower().replace("county", "").strip()
        normalized_county = re.sub(r"[^\w\s]", "", normalized_county)
        # fetch interconnection queue entries for this normalized county & state
        interconnection_queue = fetch_interconnection_queue_data(
            state_code=request.state_code,
            county_name=normalized_county
        )
        
        # Fetch electricity price data for the state
        electricity_price_data = fetch_electricity_price_data(request.state_code)

    except DatabaseConnectionError as e:
        raise HTTPException(status_code=503, detail=f"Database connection failed: {e}")
    except DataProcessingError as e:
        raise HTTPException(status_code=500, detail=f"Data processing error: {e}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Unexpected error: {e}")

    # Build response based on project type
    response_data = {
        "status": "success",
        "message": "Electrical infrastructure generated successfully",
        "capacity_mw_ac": infra["capacity_mw_ac"],
        "project_type": infra["project_type"],
        "service_territories": infra["service_territories"],
        "transmission_5mi": infra.get("transmission_5mi"),
        "substations_5mi": infra.get("substations_5mi"),
    }
    
    # Add project-type specific data
    if infra["project_type"] == "small":
        response_data.update({
            "distribution_1mi": infra.get("distribution_1mi")
        })
    else:  # large project
        response_data.update({
            "distribution_1mi": infra.get("distribution_1mi"),
            "gen_tie_distance_miles": infra.get("gen_tie_distance_miles")
        })

    response_data["interconnection_queue"] = interconnection_queue
    
    # Add electricity price data
    response_data["electricity_price_data"] = electricity_price_data
    
    # Add project location
    project_location = project.get("projectLocation")
    response_data["project_location"] = project_location
    
    return ElectricalInfraResponse(**response_data)

async def powerplants_infra(request: PowerPlantInfraRequest, current_user=Depends(get_current_user)):
    """
    1. Load project document from Firestore using project_id
    2. Extract buildable geometry
    3. Call powerplantinfra() with a fixed 10-mile radius
    4. Return GeoJSON of power plants
    """
    try:
        project = await DatabaseService.get_document("projects", request.project_id)
        if not project:
            raise HTTPException(status_code=404, detail=f"No project found for this id.")

        # Extract and convert AOI features into valid GeoJSON
        raw_aoi = project.get("aoiFeatures", [])
        features = []
        for entry in raw_aoi:
            geom = entry.get("geometry")
            if isinstance(geom, str):
                geom = json.loads(geom)
            features.append({
                "type": "Feature",
                "geometry": geom,
                "properties": {k: v for k, v in entry.items() if k != "geometry"}
            })

        buildable_geojson = {
            "type": "FeatureCollection",
            "features": features
        }

        # Get project coordinates if available
        project_coordinates = project.get("projectCoordinates")
        
        # Call the power plant analysis function with 10-mile buffer
        analysis_result = powerplantinfra(buildable_geojson, search_radius_miles=10.0, project_coordinates=project_coordinates)

    except DatabaseConnectionError as e:
        raise HTTPException(status_code=503, detail=f"Database connection failed: {e}")
    except DataProcessingError as e:
        raise HTTPException(status_code=500, detail=f"Data processing error: {e}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Unexpected error: {e}")

    # Get project location for response
    project_location = project.get("projectLocation")
    
    return PowerPlantInfraResponse(
        status="success",
        message="Power plant analysis completed successfully",
        total_powerplants=analysis_result["total_powerplants"],
        search_radius_miles=analysis_result["search_radius_miles"],
        powerplants=analysis_result["powerplants"],
        wind_turbines=analysis_result.get("wind_turbines") or {"type": "FeatureCollection", "features": []},
        project_location=project_location
    )

async def existing_datacenters_infra(request: ExistingDatacenterInfraRequest, current_user=Depends(get_current_user)):
    """
    1. Load project document from Firestore using project_id
    2. Extract buildable geometry
    3. Call datacenterinfra() with a fixed 10-mile radius
    4. Return GeoJSON of existing datacenters
    """
    try:
        project = await DatabaseService.get_document("projects", request.project_id)
        if not project:
            raise HTTPException(status_code=404, detail=f"No project found for this id.")

        # Extract and convert AOI features into valid GeoJSON
        raw_aoi = project.get("aoiFeatures", [])
        features = []
        for entry in raw_aoi:
            geom = entry.get("geometry")
            if isinstance(geom, str):
                geom = json.loads(geom)
            features.append({
                "type": "Feature",
                "geometry": geom,
                "properties": {k: v for k, v in entry.items() if k != "geometry"}
            })

        buildable_geojson = {
            "type": "FeatureCollection",
            "features": features
        }

        # Get project coordinates if available
        project_coordinates = project.get("projectCoordinates")
        
        # Call the datacenter analysis function with 10-mile buffer
        analysis_result = datacenterinfra(buildable_geojson, search_radius_miles=10.0, project_coordinates=project_coordinates)

    except DatabaseConnectionError as e:
        raise HTTPException(status_code=503, detail=f"Database connection failed: {e}")
    except DataProcessingError as e:
        raise HTTPException(status_code=500, detail=f"Data processing error: {e}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Unexpected error: {e}")

    # Get project location for response
    project_location = project.get("projectLocation")
    
    return ExistingDatacenterInfraResponse(
        status="success",
        message="Existing datacenter analysis completed successfully",
        total_datacenters=analysis_result["total_datacenters"],
        search_radius_miles=analysis_result["search_radius_miles"],
        datacenters=analysis_result["datacenters"],
        project_location=project_location
    )

async def gas_pipelines_infra(request: GasPipelineInfraRequest, current_user=Depends(get_current_user)):
    """
    1. Load project document from Firestore using project_id
    2. Extract buildable geometry
    3. Call pipelineinfra() with a fixed 10-mile radius
    4. Return GeoJSON of gas pipelines
    """
    try:
        project = await DatabaseService.get_document("projects", request.project_id)
        if not project:
            raise HTTPException(status_code=404, detail=f"No project found for this id.")

        # Extract and convert AOI features into valid GeoJSON
        raw_aoi = project.get("aoiFeatures", [])
        features = []
        for entry in raw_aoi:
            geom = entry.get("geometry")
            if isinstance(geom, str):
                geom = json.loads(geom)
            features.append({
                "type": "Feature",
                "geometry": geom,
                "properties": {k: v for k, v in entry.items() if k != "geometry"}
            })

        buildable_geojson = {
            "type": "FeatureCollection",
            "features": features
        }

        # Get project coordinates if available
        project_coordinates = project.get("projectCoordinates")
        
        # Call the pipeline analysis function with 10-mile buffer
        analysis_result = pipelineinfra(buildable_geojson, search_radius_miles=10.0, project_coordinates=project_coordinates)

    except DatabaseConnectionError as e:
        raise HTTPException(status_code=503, detail=f"Database connection failed: {e}")
    except DataProcessingError as e:
        raise HTTPException(status_code=500, detail=f"Data processing error: {e}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Unexpected error: {e}")

    # Get project location for response
    project_location = project.get("projectLocation")
    
    return GasPipelineInfraResponse(
        status="success",
        message="Gas pipeline analysis completed successfully",
        total_pipelines=analysis_result["total_pipelines"],
        search_radius_miles=analysis_result["search_radius_miles"],
        pipelines=analysis_result["pipelines"],
        project_location=project_location
    )

async def waterbodies_infra(request: WaterBodiesInfraRequest, current_user=Depends(get_current_user)):
    """
    1. Load project document from Firestore using project_id
    2. Extract buildable geometry
    3. Call waterbodiesinfra() with a fixed 2-mile radius
    4. Return GeoJSON of water bodies
    """
    try:
        project = await DatabaseService.get_document("projects", request.project_id)
        if not project:
            raise HTTPException(status_code=404, detail=f"No project found for this id.")

        # Extract and convert AOI features into valid GeoJSON
        raw_aoi = project.get("aoiFeatures", [])
        features = []
        for entry in raw_aoi:
            geom = entry.get("geometry")
            if isinstance(geom, str):
                geom = json.loads(geom)
            features.append({
                "type": "Feature",
                "geometry": geom,
                "properties": {k: v for k, v in entry.items() if k != "geometry"}
            })

        buildable_geojson = {
            "type": "FeatureCollection",
            "features": features
        }

        # Get project coordinates if available
        project_coordinates = project.get("projectCoordinates")
        
        # Call the water bodies analysis function with 2-mile buffer
        analysis_result = waterbodiesinfra(buildable_geojson, search_radius_miles=2.0, project_coordinates=project_coordinates)

    except DatabaseConnectionError as e:
        raise HTTPException(status_code=503, detail=f"Database connection failed: {e}")
    except DataProcessingError as e:
        raise HTTPException(status_code=500, detail=f"Data processing error: {e}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Unexpected error: {e}")

    # Get project location for response
    project_location = project.get("projectLocation")
    
    return WaterBodiesInfraResponse(
        status="success",
        message="Water bodies analysis completed successfully",
        total_waterbodies=analysis_result["total_waterbodies"],
        search_radius_miles=analysis_result["search_radius_miles"],
        waterbodies=analysis_result["waterbodies"],
        project_location=project_location
    )

async def fiber_optics_infra(request: FiberOpticsInfraRequest, current_user=Depends(get_current_user)):
    """
    1. Load project document from Firestore using project_id
    2. Extract buildable geometry
    3. Call fiberopticsinfra() with a fixed 2-mile radius
    4. Return GeoJSON of fiber optics locations
    """
    try:
        project = await DatabaseService.get_document("projects", request.project_id)
        if not project:
            raise HTTPException(status_code=404, detail=f"No project found for this id.")

        # Extract and convert AOI features into valid GeoJSON
        raw_aoi = project.get("aoiFeatures", [])
        features = []
        for entry in raw_aoi:
            geom = entry.get("geometry")
            if isinstance(geom, str):
                geom = json.loads(geom)
            features.append({
                "type": "Feature",
                "geometry": geom,
                "properties": {k: v for k, v in entry.items() if k != "geometry"}
            })

        buildable_geojson = {
            "type": "FeatureCollection",
            "features": features
        }

        # Get project coordinates if available
        project_coordinates = project.get("projectCoordinates")
        
        # Call the fiber optics analysis function - intersects directly with AOI boundary
        analysis_result = fiberopticsinfra(buildable_geojson, search_radius_miles=0.0, project_coordinates=project_coordinates)

    except DatabaseConnectionError as e:
        raise HTTPException(status_code=503, detail=f"Database connection failed: {e}")
    except DataProcessingError as e:
        raise HTTPException(status_code=500, detail=f"Data processing error: {e}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Unexpected error: {e}")

    # Get project location for response
    project_location = project.get("projectLocation")
    
    return FiberOpticsInfraResponse(
        status="success",
        message="Fiber optics analysis completed successfully",
        total_fiber_locations=analysis_result["total_fiber_locations"],
        total_hexagons=analysis_result.get("total_hexagons"),
        search_radius_miles=analysis_result["search_radius_miles"],
        fiber_optics=analysis_result["fiber_optics"],
        project_location=project_location
    )

async def state_datacenter_stats(request: StateDatacenterStatsRequest, current_user=Depends(get_current_user)):
    """
    Get the total count of datacenters in the state where the project is located.
    
    Args:
        request: StateDatacenterStatsRequest with project_id
    
    Returns:
        StateDatacenterStatsResponse with state_code, total_datacenters count, and analysis summary
    """
    try:
        # Get project from Firestore
        project = await DatabaseService.get_document("projects", request.project_id)
        if not project:
            raise HTTPException(status_code=404, detail=f"No project found for this id.")
        
        # Get project location to determine state
        project_location = project.get("projectLocation")
        if not project_location:
            raise HTTPException(status_code=400, detail="Project location not found.")
        
        # Extract state_code from project location
        state_code = None
        if isinstance(project_location, dict):
            state_code = project_location.get("state_code")
        elif isinstance(project_location, str):
            # Try to parse state from string format like "Shelby County, TN"
            parts = project_location.split(",")
            if len(parts) > 1:
                state_code = parts[-1].strip()
        
        if not state_code:
            # Fallback: try to get from project coordinates
            project_coordinates = project.get("projectCoordinates")
            if project_coordinates and len(project_coordinates) == 2:
                lat, lon = project_coordinates[0], project_coordinates[1]
                location = await get_project_location(lat, lon)
                state_code = location.get("state_code")
        
        if not state_code:
            raise HTTPException(status_code=400, detail="Could not determine state code for project.")
        
        # Convert state code to full state name for database query
        # Comprehensive mapping of all US state codes to state names
        state_code_to_name = {
            "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas",
            "CA": "California", "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware",
            "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho",
            "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas",
            "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland",
            "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi",
            "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada",
            "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York",
            "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma",
            "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina",
            "SD": "South Dakota", "TN": "Tennessee", "TX": "Texas", "UT": "Utah",
            "VT": "Vermont", "VA": "Virginia", "WA": "Washington", "WV": "West Virginia",
            "WI": "Wisconsin", "WY": "Wyoming", "DC": "District of Columbia"
        }
        
        # Normalize state code to uppercase
        normalized_state_code = state_code.upper().strip()
        state_name = state_code_to_name.get(normalized_state_code)
        
        if not state_name:
            # If state_code is already a state name, use it directly
            # Otherwise, raise an error
            if normalized_state_code in state_code_to_name.values():
                state_name = normalized_state_code
            else:
                raise HTTPException(status_code=400, detail=f"Invalid state code: {state_code}")
        
        # Get state datacenter count using full state name
        stats = get_state_datacenter_count(state_name)
        
        # Generate dynamic analysis summary text based on datacenter count
        total_count = stats['total_datacenters']
        
        if total_count == 0:
            analysis_summary = f"{state_name} currently has no datacenter facilities recorded in our database. This presents an opportunity for early market entry and potential for establishing a new datacenter hub in the state."
        elif total_count < 5:
            analysis_summary = f"{state_name} has {total_count} datacenter facility{'ies' if total_count > 1 else ''}, representing an emerging datacenter market with significant growth potential and opportunities for new development."
        elif total_count < 20:
            analysis_summary = f"{state_name} has {total_count} datacenter facilities, indicating a developing infrastructure ecosystem with growing market presence and increasing opportunities for datacenter development."
        elif total_count < 50:
            analysis_summary = f"{state_name} has {total_count} datacenter facilities, representing a well-established datacenter market with multiple operators, proven infrastructure, and a supportive business environment for datacenter operations."
        else:
            analysis_summary = f"{state_name} has {total_count} datacenter facilities. This represents a significant datacenter presence in the state, indicating a mature infrastructure ecosystem with established facilities, experienced operators, and supportive regulatory environment for datacenter development."
        
        return StateDatacenterStatsResponse(
            status="success",
            message="State datacenter statistics retrieved successfully",
            state_code=normalized_state_code,
            total_datacenters=stats["total_datacenters"],
            analysis_summary=analysis_summary
        )
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error in state_datacenter_stats: {e}")
        raise HTTPException(status_code=500, detail=f"Unexpected error: {e}")

async def faa_obstacles_infra_endpoint(request: FaaObstaclesInfraRequest, current_user=Depends(get_current_user)):
    """
    1. Load project document from Firestore using project_id
    2. Extract buildable geometry
    3. Call faa_obstacles_infra() with a fixed 2-mile radius
    4. Return GeoJSON of FAA obstacles
    """
    try:
        project = await DatabaseService.get_document("projects", request.project_id)
        if not project:
            raise HTTPException(status_code=404, detail=f"No project found for this id.")

        # Extract and convert AOI features into valid GeoJSON
        raw_aoi = project.get("aoiFeatures", [])
        features = []
        for entry in raw_aoi:
            geom = entry.get("geometry")
            if isinstance(geom, str):
                geom = json.loads(geom)
            features.append({
                "type": "Feature",
                "geometry": geom,
                "properties": {k: v for k, v in entry.items() if k != "geometry"}
            })

        buildable_geojson = {
            "type": "FeatureCollection",
            "features": features
        }

        # Get project coordinates if available
        project_coordinates = project.get("projectCoordinates")
        
        # Call the FAA obstacles analysis function with 2-mile buffer
        analysis_result = faa_obstacles_infra(buildable_geojson, search_radius_miles=2.0, project_coordinates=project_coordinates)

    except DatabaseConnectionError as e:
        raise HTTPException(status_code=503, detail=f"Database connection failed: {e}")
    except DataProcessingError as e:
        raise HTTPException(status_code=500, detail=f"Data processing error: {e}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Unexpected error: {e}")

    # Get project location for response
    project_location = project.get("projectLocation")
    
    return FaaObstaclesInfraResponse(
        status="success",
        message="FAA obstacles analysis completed successfully",
        total_obstacles=analysis_result["total_obstacles"],
        search_radius_miles=analysis_result["search_radius_miles"],
        obstacles=analysis_result["obstacles"],
        project_location=project_location
    )

async def fcc_tv_stations_infra_endpoint(request: FccTvStationsInfraRequest, current_user=Depends(get_current_user)):
    """
    1. Load project document from Firestore using project_id
    2. Extract buildable geometry
    3. Call fcc_tv_stations_infra() with a fixed 2-mile radius
    4. Return GeoJSON of FCC TV stations
    """
    try:
        project = await DatabaseService.get_document("projects", request.project_id)
        if not project:
            raise HTTPException(status_code=404, detail=f"No project found for this id.")

        # Extract and convert AOI features into valid GeoJSON
        raw_aoi = project.get("aoiFeatures", [])
        features = []
        for entry in raw_aoi:
            geom = entry.get("geometry")
            if isinstance(geom, str):
                geom = json.loads(geom)
            features.append({
                "type": "Feature",
                "geometry": geom,
                "properties": {k: v for k, v in entry.items() if k != "geometry"}
            })

        buildable_geojson = {
            "type": "FeatureCollection",
            "features": features
        }

        # Get project coordinates if available
        project_coordinates = project.get("projectCoordinates")
        
        # Call the FCC TV stations analysis function with 2-mile buffer
        analysis_result = fcc_tv_stations_infra(buildable_geojson, search_radius_miles=2.0, project_coordinates=project_coordinates)

    except DatabaseConnectionError as e:
        raise HTTPException(status_code=503, detail=f"Database connection failed: {e}")
    except DataProcessingError as e:
        raise HTTPException(status_code=500, detail=f"Data processing error: {e}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Unexpected error: {e}")

    # Get project location for response
    project_location = project.get("projectLocation")
    
    return FccTvStationsInfraResponse(
        status="success",
        message="FCC TV, FM, AM stations and ASR towers analysis completed successfully",
        total_towers=analysis_result["total_towers"],
        total_tv_stations=analysis_result["total_tv_stations"],
        total_fm_stations=analysis_result["total_fm_stations"],
        total_am_stations=analysis_result["total_am_stations"],
        total_asr_towers=analysis_result["total_asr_towers"],
        search_radius_miles=analysis_result["search_radius_miles"],
        tv_stations=analysis_result["tv_stations"],
        fm_stations=analysis_result["fm_stations"],
        am_stations=analysis_result["am_stations"],
        asr_towers=analysis_result["asr_towers"],
        project_location=project_location
    )

class EnergyYieldRequest(BaseModel):
    project_id: str
    pv_system_data: Optional[dict] = None  # Optional: Can be provided or fetched from project

class MonthlyProduction(BaseModel):
    month: str
    ac_energy_kwh: float
    poa_irradiance_kwh_m2: float  # Plane of array irradiance
    
class EnergyYieldResponse(BaseModel):
    annual_energy_yield_kwh: float
    annual_energy_yield_mwh: float
    capacity_factor: float
    specific_yield_kwh_kwp: float  # kWh/kWp ratio
    monthly_production: List[MonthlyProduction]
    performance_ratio: float
    pvwatts_parameters: dict  # Parameters used in PVWatts simulation
    energy_summary: dict

async def calculate_energy_yield(request: EnergyYieldRequest, current_user=Depends(get_current_user)):
    """
    Calculate annual energy yield and performance metrics using NREL PVWatts.

    Uses horizontal single-axis tracker (HSAT) configuration with:
    - Backtracking enabled
    - Fixed system losses of 31.06%
    - Module and inverter data from PV system design

    Args:
        request: EnergyYieldRequest with project_id and optional PV system data

    Returns:
        EnergyYieldResponse with annual yield, capacity factor, and monthly production
    """
    try:
        logger.info(f"Starting energy yield analysis for project {request.project_id}")

        # Fetch project data from Firestore
        project_data = await DatabaseService.get_document("projects", request.project_id)
        if not project_data:
            raise HTTPException(status_code=404, detail=f"No project found for this id.")

        # Get PV system data - either from request or fetch using existing endpoint
        if request.pv_system_data:
            pv_data = request.pv_system_data
            logger.info("Using PV system data from request")
        else:
            logger.info(f"Checking for existing PV system design in project data...")
            logger.info(f"Available keys in project_data: {list(project_data.keys())}")

            # Try different possible field names
            pv_data = None
            possible_field_names = ["pvSystemDesign", "pv_system_design", "pvSystem", "systemDesign"]

            for field_name in possible_field_names:
                if field_name in project_data:
                    logger.info(f"Found PV system data under field: {field_name}")
                    pv_data = project_data[field_name]
                    break

            if pv_data:
                logger.info(f"Found existing PV system design: {pv_data}")

                # Validate that the saved data has the required fields
                required_fields = [
                    "dc_capacity_mw", "ac_capacity_mw", "dc_ac_ratio_achieved",
                    "selected_module", "inverter_config"
                ]
                missing_fields = [field for field in required_fields if field not in pv_data]

                if missing_fields:
                    logger.warning(f"Saved PV system design missing required fields: {missing_fields}")
                    logger.info("Regenerating PV system design due to incomplete data...")
                    pv_data = None  # Reset to force regeneration
                else:
                    logger.info("Using existing PV system design from Firestore")

            # If we don't have valid PV data, generate it
            if not pv_data:
                logger.info("Generating new PV system design...")
                pv_request = PVSystemRequest(project_id=request.project_id)
                pv_response = await design_pv_system(pv_request)
                pv_data = pv_response.dict()

                # Save PV system design to project for future use
                await DatabaseService.update_document(
                    "projects",
                    request.project_id,
                    {"pvSystemDesign": pv_data, "updatedAt": firestore.SERVER_TIMESTAMP}
                )
                logger.info("New PV system design saved to Firestore")

        # Get project coordinates
        project_coordinates = project_data.get("projectCoordinates")
        if not project_coordinates or len(project_coordinates) < 2:
            # Try to get from AOI centroid
            aoi_features = project_data.get("aoiFeatures", [])
            if not aoi_features:
                raise HTTPException(
                    status_code=400,
                    detail="Project coordinates not found. Please ensure project has location data."
                )

            # Calculate centroid from AOI features
            from shapely.geometry import shape
            from shapely.ops import unary_union

            geometries = []
            for feature in aoi_features:
                if feature.get("properties", {}).get("epsaFeatureType") != "exclusion":
                    geom_data = feature.get("geometry")
                    if isinstance(geom_data, str):
                        geom_data = json.loads(geom_data)
                    geometries.append(shape(geom_data))

            if geometries:
                combined = unary_union(geometries)
                centroid = combined.centroid
                lat, lon = centroid.y, centroid.x
            else:
                raise HTTPException(status_code=400, detail="Could not determine project location")
        else:
            lat = float(project_coordinates[0])
            lon = float(project_coordinates[1])

        logger.info(f"Using coordinates: lat={lat}, lon={lon}")

        # Extract system parameters from PV data
        dc_capacity_kw = pv_data["dc_capacity_mw"] * 1000  # Convert MW to kW
        dc_ac_ratio = pv_data["dc_ac_ratio_achieved"]

        # Determine inverter efficiency based on type
        inverter_type = pv_data["inverter_config"]["type"].lower()
        if inverter_type == "string":
            inverter_efficiency = 98.0  # String inverter efficiency
        else:
            inverter_efficiency = 99.0  # Central inverter efficiency

        # Helper function to call NREL API with system splitting for large systems
        async def call_nrel_api_with_splitting(system_capacity_kw: float, base_params: dict) -> dict:
            """
            Call NREL API with automatic system splitting for systems > 500 MW.
            Splits large systems into chunks and merges results.
            """
            MAX_SYSTEM_CAPACITY_KW = 500000  # 500 MW limit
            
            if system_capacity_kw <= MAX_SYSTEM_CAPACITY_KW:
                # System is within limits, call API directly
                logger.info(f"System capacity {system_capacity_kw/1000:.1f} MW is within NREL API limits")
                return await call_nrel_api_single(base_params)
            else:
                # System exceeds limits, split into chunks
                logger.info(f"System capacity {system_capacity_kw/1000:.1f} MW exceeds NREL API limits, splitting into chunks")
                
                # Calculate number of chunks needed
                num_chunks = int(system_capacity_kw / MAX_SYSTEM_CAPACITY_KW) + 1
                chunk_size_kw = system_capacity_kw / num_chunks
                
                logger.info(f"Splitting into {num_chunks} chunks of {chunk_size_kw/1000:.1f} MW each")
                
                # Process chunks in parallel
                chunk_tasks = []
                for i in range(num_chunks):
                    chunk_params = base_params.copy()
                    chunk_params["system_capacity"] = chunk_size_kw
                    chunk_tasks.append(call_nrel_api_single(chunk_params))
                
                # Wait for all chunks to complete
                chunk_results = await asyncio.gather(*chunk_tasks)
                
                # Merge results
                return merge_nrel_results(chunk_results, num_chunks)

        async def call_nrel_api_single(params: dict) -> dict:
            """Call NREL API for a single system configuration"""
            pvwatts_url = settings.PVWATTS_BASE_URL
            
            # Configure SSL settings for NREL API
            import ssl
            ssl_context = ssl.create_default_context()

            try:
                async with httpx.AsyncClient(
                    timeout=30.0,
                    verify=ssl_context,
                    follow_redirects=True
                ) as client:
                    response = await client.get(pvwatts_url, params=params)
                    
                    # Handle 422 error specifically
                    if response.status_code == 422:
                        error_data = response.json()
                        logger.error(f"NREL API 422 error: {error_data}")
                        raise HTTPException(
                            status_code=422,
                            detail=f"NREL API system size limit exceeded: {error_data.get('message', 'System size exceeds allowable maximum')}"
                        )
                    
                    response.raise_for_status()
                    return response.json()
            except (httpx.SSLError, ssl.SSLError) as ssl_error:
                # Fallback: retry with SSL verification disabled (temporary fix)
                logger.warning(f"SSL verification failed, retrying without verification: {ssl_error}")
                async with httpx.AsyncClient(
                    timeout=30.0,
                    verify=False,  # Disable SSL verification temporarily
                    follow_redirects=True
                ) as client:
                    response = await client.get(pvwatts_url, params=params)
                    
                    # Handle 422 error specifically
                    if response.status_code == 422:
                        error_data = response.json()
                        logger.error(f"NREL API 422 error: {error_data}")
                        raise HTTPException(
                            status_code=422,
                            detail=f"NREL API system size limit exceeded: {error_data.get('message', 'System size exceeds allowable maximum')}"
                        )
                    
                    response.raise_for_status()
                    return response.json()

        def merge_nrel_results(chunk_results: list, num_chunks: int) -> dict:
            """Merge results from multiple NREL API calls"""
            if not chunk_results:
                raise HTTPException(status_code=500, detail="No results from NREL API chunks")
            
            # Check for errors in any chunk
            for i, result in enumerate(chunk_results):
                if result.get("errors"):
                    logger.error(f"PVWatts API errors in chunk {i}: {result['errors']}")
                    raise HTTPException(
                        status_code=400,
                        detail=f"PVWatts API errors in chunk {i}: {', '.join(result['errors'])}"
                    )
            
            # Use the first result as base (station info, etc.)
            merged_result = chunk_results[0].copy()
            
            # Merge outputs
            merged_outputs = {}
            for key in ["ac_annual", "capacity_factor"]:
                # Sum the values
                merged_outputs[key] = sum(result.get("outputs", {}).get(key, 0) for result in chunk_results)
            
            # For monthly data, sum the arrays
            for key in ["ac_monthly", "poa_monthly"]:
                monthly_arrays = [result.get("outputs", {}).get(key, [0] * 12) for result in chunk_results]
                merged_outputs[key] = [sum(values) for values in zip(*monthly_arrays)]
            
            # Recalculate capacity factor for the merged system
            # Capacity factor should be weighted average based on chunk sizes
            total_capacity = sum(result.get("outputs", {}).get("system_capacity", 0) for result in chunk_results)
            if total_capacity > 0:
                weighted_cf = sum(
                    result.get("outputs", {}).get("capacity_factor", 0) * result.get("outputs", {}).get("system_capacity", 0)
                    for result in chunk_results
                ) / total_capacity
                merged_outputs["capacity_factor"] = weighted_cf
            
            merged_result["outputs"] = merged_outputs
            
            logger.info(f"Successfully merged {num_chunks} NREL API chunks into single result")
            return merged_result

        # Base PVWatts parameters for HSAT with backtracking
        base_pvwatts_params = {
            "api_key": settings.NREL_API_KEY,
            "system_capacity": dc_capacity_kw,  # Will be overridden for chunks
            "module_type": 1,  # Premium (high-efficiency mono-Si)
            "array_type": 3,   # Single-axis tracker with backtracking
            "tilt": 0,         # Horizontal tracker
            "azimuth": 180,    # South-facing at solar noon
            "gcr": 0.33,       # Ground coverage ratio
            "dc_ac_ratio": dc_ac_ratio,
            "inv_eff": inverter_efficiency,
            "losses": 31.06,   # Total system losses from spec
            "lat": lat,
            "lon": lon,
            "dataset": "nsrdb",
            "timeframe": "monthly",
            "radius": 0        # Use closest weather station
        }

        # Call NREL API with automatic splitting
        pvwatts_data = await call_nrel_api_with_splitting(dc_capacity_kw, base_pvwatts_params)

        # Extract results
        outputs = pvwatts_data.get("outputs", {})

        # Annual results
        annual_energy_kwh = outputs.get("ac_annual", 0)
        annual_energy_mwh = annual_energy_kwh / 1000
        capacity_factor = outputs.get("capacity_factor", 0)

        # Calculate specific yield (kWh/kWp)
        specific_yield = annual_energy_kwh / dc_capacity_kw if dc_capacity_kw > 0 else 0

        # Calculate performance ratio (PR)
        # PR = Actual yield / Theoretical yield
        # Theoretical yield = DC capacity * POA irradiance * (1 - temperature losses)
        annual_poa_irradiance = sum(outputs.get("poa_monthly", [0] * 12))
        theoretical_yield = dc_capacity_kw * annual_poa_irradiance * 0.935  # ~6.5% temp loss
        performance_ratio = (annual_energy_kwh / theoretical_yield * 100) if theoretical_yield > 0 else 0

        # Monthly production data
        month_names = ["January", "February", "March", "April", "May", "June",
                       "July", "August", "September", "October", "November", "December"]

        monthly_ac = outputs.get("ac_monthly", [0] * 12)
        monthly_poa = outputs.get("poa_monthly", [0] * 12)

        monthly_production = []
        for i in range(12):
            monthly_production.append(MonthlyProduction(
                month=month_names[i],
                ac_energy_kwh=round(monthly_ac[i], 2),
                poa_irradiance_kwh_m2=round(monthly_poa[i], 2)
            ))

        # Energy summary
        energy_summary = {
            "location": {
                "latitude": lat,
                "longitude": lon,
                "weather_station": pvwatts_data.get("station_info", {}).get("location", "Unknown")
            },
            "system_configuration": {
                "dc_capacity_mw": pv_data["dc_capacity_mw"],
                "ac_capacity_mw": pv_data["ac_capacity_mw"],
                "module_count": pv_data["selected_module"]["count"],
                "module_model": pv_data["selected_module"]["model"],
                "inverter_type": pv_data["inverter_config"]["type"],
                "inverter_count": pv_data["inverter_config"]["count"],
                "tracking_type": "Horizontal Single-Axis Tracker (HSAT) with Backtracking"
            },
            "annual_metrics": {
                "energy_yield_gwh": round(annual_energy_mwh / 1000, 2),
                "capacity_factor_percent": round(capacity_factor, 1),
                "specific_yield_kwh_kwp": round(specific_yield, 0),
                "performance_ratio_percent": round(performance_ratio, 1),
                "equivalent_hours": round(annual_energy_kwh / (pv_data["ac_capacity_mw"] * 1000), 0)
            },
            "environmental_impact": {
                "co2_avoided_tons_year": round(annual_energy_mwh * 0.7, 0),  # ~0.7 tons CO2/MWh
                "homes_powered": round(annual_energy_kwh / 10500, 0)  # ~10,500 kWh/home/year
            }
        }

        # Save energy yield results to project
        await DatabaseService.update_document(
            "projects",
            request.project_id,
            {"energyYieldAnalysis": {
                "annual_energy_yield_kwh": annual_energy_kwh,
                "annual_energy_yield_mwh": annual_energy_mwh,
                "capacity_factor": capacity_factor,
                "specific_yield_kwh_kwp": specific_yield,
                "monthly_production": [mp.dict() for mp in monthly_production],
                "performance_ratio": performance_ratio,
                "pvwatts_parameters": base_pvwatts_params,
                "energy_summary": energy_summary,
                "analysis_date": datetime.now().isoformat()
            },
            "updatedAt": firestore.SERVER_TIMESTAMP}
        )

        logger.info(f"Energy yield analysis completed: {annual_energy_mwh:.1f} MWh/year, CF: {capacity_factor:.1f}%")

        return EnergyYieldResponse(
            annual_energy_yield_kwh=round(annual_energy_kwh, 0),
            annual_energy_yield_mwh=round(annual_energy_mwh, 1),
            capacity_factor=round(capacity_factor, 1),
            specific_yield_kwh_kwp=round(specific_yield, 0),
            monthly_production=monthly_production,
            performance_ratio=round(performance_ratio, 1),
            pvwatts_parameters=base_pvwatts_params,
            energy_summary=energy_summary
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error in energy yield analysis: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Internal server error: {str(e)}")

@router.get("/secure-parcel-search")
@log_api_request("GET", "/secure-parcel-search")
@log_performance("secure_parcel_search")
async def secure_parcel_search(
    region: str, 
    parcel_id: str, 
    current_user = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Secure proxy for ReportAll parcel search by region and parcel_id.

    Query params:
    - region: e.g., "Cuyahoga County, Ohio"
    - parcel_id: e.g., "44327012"

    Returns the ReportAll response shape, including results and (when available)
    geometry as WKT for client-side highlighting.
    """
    try:
        import os
        client_key = os.getenv("REPORTALL_CLIENT_KEY")
        if not client_key:
            raise HTTPException(status_code=500, detail="ReportAll client key not configured")

        api_url = "https://reportallusa.com/api/parcels"
        # Include return_geom so the UI can zoom/highlight parcels from search results
        params = {
            "client": client_key,
            "v": "9",
            "region": region,
            "parcel_id": parcel_id,
            "return_geom": "true",
        }

        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.get(
                api_url,
                params=params,
                headers={"User-Agent": "EPSA-Backend/1.0"}
            )

        if response.status_code != 200:
            raise HTTPException(
                status_code=response.status_code,
                detail=f"ReportAll API error: {response.status_code}"
            )

        data = response.json()

        # Normalize/validate minimal expected shape for the frontend
        if not isinstance(data, dict):
            raise HTTPException(status_code=502, detail="Invalid response from ReportAll")

        status_value = data.get("status", "ERROR")
        results = data.get("results", [])
        results_list = results if isinstance(results, list) else []
        
        # Log ReportAll parcel quota usage (1 credit per parcel returned)
        if results_list:
            try:
                log_parcel_usage(
                    db=db,
                    user_id=getattr(current_user, 'userId', None),
                    user_email=getattr(current_user, 'email', None),
                    organization_id=getattr(current_user, 'organizationId', None),
                    endpoint_path='/secure-parcel-search',
                    parcels_returned=len(results_list),
                    request_params={"region": region, "parcel_id": parcel_id}
                )
            except Exception as log_error:
                logger.warning(f"Failed to log parcel usage: {log_error}")

        # Ensure consistent response for the client
        return {
            "status": status_value,
            "results": results_list,
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error in secure_parcel_search for region='{region}', parcel_id='{parcel_id}': {str(e)}")
        raise HTTPException(status_code=500, detail="Internal server error")

@router.get("/secure-parcel-details/{robust_id}")
@log_api_request("GET", "/secure-parcel-details/{robust_id}")
@log_performance("secure_parcel_details")
async def get_secure_parcel_details(
    robust_id: str, 
    current_user = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Get detailed parcel information by robust_id from ReportAll API.
    """
    # Before anything else: no ReportAll call for an org without Explorer.
    _enforce_parcel_details(current_user)
    try:
        import os
        
        # Get ReportAll client key
        client_key = os.getenv('REPORTALL_CLIENT_KEY')
        if not client_key:
            raise HTTPException(status_code=500, detail="ReportAll client key not configured")
        
        # Make request to ReportAll API
        api_url = "https://reportallusa.com/api/parcels"
        params = {
            "client": client_key,
            "v": "9",
            "robust_id": robust_id,
            "return_geom": "true",
            "rpp": "1"
        }
        
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.get(
                api_url,
                params=params,
                headers={"User-Agent": "EPSA-Backend/1.0"}
            )
        
        if response.status_code != 200:
            raise HTTPException(
                status_code=response.status_code,
                detail=f"ReportAll API error: {response.status_code}"
            )
        
        data = response.json()
        
        # Check for API errors
        if data.get("status") == "ERROR":
            raise HTTPException(status_code=404, detail="Parcel not found")
        
        if not data.get("results"):
            raise HTTPException(status_code=404, detail="No parcel found")
        
        # Convert to expected format
        parcel_result = data["results"][0]
        feature = {
            "type": "Feature",
            "geometry": None,
            "attributes": parcel_result
        }
        
        # Handle geometry conversion
        geom_wkt = parcel_result.get("geom_as_wkt")
        if geom_wkt:
            try:
                from shapely.wkt import loads as wkt_loads
                from shapely.geometry import mapping
                geom = wkt_loads(geom_wkt)
                feature["geometry"] = mapping(geom)
                logger.info(f"âœ… Converted geometry for parcel {robust_id}: {geom.geom_type}")
            except Exception as geom_error:
                logger.error(f"âŒ Failed to convert geometry for parcel {robust_id}: {geom_error}")
        else:
            logger.warning(f"âš ï¸ No geom_as_wkt returned from ReportAll for parcel {robust_id}")
        
        # Log ReportAll parcel quota usage (1 credit per parcel)
        try:
            log_parcel_usage(
                db=db,
                user_id=getattr(current_user, 'userId', None),
                user_email=getattr(current_user, 'email', None),
                organization_id=getattr(current_user, 'organizationId', None),
                endpoint_path='/secure-parcel-details',
                parcels_returned=1,
                request_params={"robust_id": robust_id}
            )
        except Exception as log_error:
            logger.warning(f"Failed to log parcel usage: {log_error}")
        
        return {"status": "OK", "features": [feature]}
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error fetching parcel details for {robust_id}: {str(e)}")
        raise HTTPException(status_code=500, detail="Internal server error")

@router.get("/parcel-exact-geometry/{objectid}")
@log_api_request("GET", "/parcel-exact-geometry/{objectid}")
@log_performance("parcel_exact_geometry")
async def get_parcel_exact_geometry(
    objectid: int,
    country_code: str = "US",
    current_user = Depends(get_current_user),
):
    """
    Fetch exact (unsimplified) geometry for a parcel from us_parcels by objectid.
    Used by Find Parcel flow to get accurate geometry when adding to project,
    since the search-parcels-geojson endpoint returns simplified geometry for
    performance.
    """
    # The other half of "Add to Project" - gated the same way, or a Basic org
    # could still add any parcel that happens to carry an objectid.
    _enforce_parcel_details(current_user)
    try:
        parcels_table = section_data_source_resolver.get_table_sync(
            country_code, "land_ownership_details", "parcels"
        )
        with database_service.get_connection_with_retry() as session:
            result = session.execute(
                text(f"""
                    SELECT objectid,
                           ST_AsGeoJSON(geom)::json AS geometry,
                           owner_name, acres, parcel_id, state, county
                    FROM {parcels_table}
                    WHERE objectid = :objectid
                """),
                {"objectid": objectid},
            ).fetchone()

        if not result:
            raise HTTPException(status_code=404, detail="Parcel not found")

        feature = {
            "type": "Feature",
            "geometry": result.geometry,
            "attributes": {
                "objectid": result.objectid,
                "owner_name": result.owner_name,
                "acres": result.acres,
                "parcel_id": result.parcel_id,
                "state": result.state,
                "county": result.county,
            },
        }

        return {"status": "OK", "features": [feature]}

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error fetching exact geometry for objectid {objectid}: {e}")
        raise HTTPException(status_code=500, detail="Internal server error")


@router.get("/secure-parcel-point")
@log_api_request("GET", "/secure-parcel-point")
@log_performance("secure_parcel_point")
async def get_secure_parcel_by_point(
    lon: float = Query(..., description="Longitude (WGS84)"),
    lat: float = Query(..., description="Latitude (WGS84)"),
    current_user = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Get detailed parcel information by point using ReportAll API spatial_intersect.

    Uses WGS84 lon/lat with si_srid=4326 and returns a normalized feature with
    attributes and GeoJSON geometry when available.
    """
    try:
        import os

        client_key = os.getenv('REPORTALL_CLIENT_KEY')
        if not client_key:
            raise HTTPException(status_code=500, detail="ReportAll client key not configured")

        api_url = "https://reportallusa.com/api/parcels"
        params = {
            "client": client_key,
            "v": "9",
            "spatial_intersect": f"POINT({lon} {lat})",
            "si_srid": "4326",
            "return_geom": "true",
            "rpp": "1",
        }

        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.get(
                api_url,
                params=params,
                headers={"User-Agent": "EPSA-Backend/1.0"}
            )

        if response.status_code != 200:
            raise HTTPException(status_code=response.status_code, detail="ReportAll API error")

        data = response.json()
        if data.get("status") == "ERROR" or not data.get("results"):
            raise HTTPException(status_code=404, detail="Parcel not found")

        parcel_result = data["results"][0]
        feature = {
            "type": "Feature",
            "geometry": None,
            "attributes": parcel_result
        }

        if parcel_result.get("geom_as_wkt"):
            try:
                from shapely.wkt import loads as wkt_loads
                from shapely.geometry import mapping
                geom = wkt_loads(parcel_result["geom_as_wkt"])
                feature["geometry"] = mapping(geom)
            except Exception:
                pass

        # Log ReportAll parcel quota usage (1 credit per parcel)
        try:
            log_parcel_usage(
                db=db,
                user_id=getattr(current_user, 'userId', None),
                user_email=getattr(current_user, 'email', None),
                organization_id=getattr(current_user, 'organizationId', None),
                endpoint_path='/secure-parcel-point',
                parcels_returned=1,
                request_params={"lon": lon, "lat": lat}
            )
        except Exception as log_error:
            logger.warning(f"Failed to log parcel usage: {log_error}")

        return {"status": "OK", "features": [feature]}

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error fetching parcel by point lon={lon}, lat={lat}: {str(e)}")
        raise HTTPException(status_code=500, detail="Internal server error")

def _enforce_parcel_details(current_user) -> None:
    """403 unless the caller may see parcel detail.

    The parcel layer itself is free - a Basic org sees the geometry. The APN, the
    owner and the ReportAll lookup behind "Add to Project" belong to Explorer, so
    they are checked here rather than through the layer-key helper: `parcels` is a
    free-pack key and would never deny.
    """
    from app.core import layer_packs as lp
    from app.services.layer_pack_service import layer_pack_service

    access = layer_pack_service.get_access(
        organization_id=getattr(current_user, "organizationId", None)
    )
    if not access["isGated"] or not access["enforcementActive"]:
        return
    if lp.EXPLORER_PACK in access["ownedPacks"]:
        return

    raise HTTPException(
        status_code=403,
        detail={
            "error": "layer_pack_required",
            "message": "Parcel details are part of the Explorer layer pack.",
            "requiredPacks": [lp.EXPLORER_PACK],
            "packNames": [lp.PACK_NAMES[lp.EXPLORER_PACK]],
        },
    )


def _enforce_layer_pack(current_user, layer_key: str) -> None:
    """403 when a Basic org asks for a layer whose pack it has not bought."""
    from app.core import layer_packs as lp
    from app.services.layer_pack_service import layer_pack_service

    denied = layer_pack_service.denied_packs_for_layer_keys(
        organization_id=getattr(current_user, "organizationId", None),
        layer_keys=[layer_key],
    )
    if not denied:
        return

    raise HTTPException(
        status_code=403,
        detail={
            "error": "layer_pack_required",
            "message": "This layer is part of a paid layer pack.",
            "requiredPacks": denied,
            "packNames": [lp.PACK_NAMES[pack] for pack in denied],
        },
    )


@router.get("/secure-reportall-tiles/{z}/{x}/{y}")
@log_api_request("GET", "/secure-reportall-tiles/{z}/{x}/{y}")
@log_performance("secure_reportall_tiles")
async def get_secure_reportall_tiles(
    z: int,
    x: int,
    y: int,
    out_fields: Optional[str] = Query(None, alias="outFields"),
    current_user=Depends(get_current_user),
):
    """
    Proxy endpoint for ReportAll vector tiles with authentication.
    Returns parcel vector tiles for zoom levels 14-17 only.
    """
    try:
        import os
        
        # Check zoom level constraints (ReportAll supports 14-17)
        if z < 14 or z > 17:
            return Response(
                content=b"",
                status_code=204,
                media_type="application/x-protobuf",
                headers={
                    "Cache-Control": "public, max-age=7200",
                    "Access-Control-Allow-Origin": "*"
                }
            )
        
        # Get ReportAll client key
        client_key = os.getenv('REPORTALL_CLIENT_KEY')
        if not client_key:
            logger.error("REPORTALL_CLIENT_KEY not configured")
            return Response(
                content=b"",
                status_code=204,
                media_type="application/x-protobuf",
                headers={
                    "Cache-Control": "public, max-age=300",
                    "Access-Control-Allow-Origin": "*"
                }
            )
        
        # Correct ReportAll Vector Tiles endpoint, optionally including outFields path segment
        base_path = f"https://reportallusa.com/api/rest_services/client={client_key}"
        out_fields_path = f"/outFields={out_fields}" if out_fields else ""
        tile_url = f"{base_path}{out_fields_path}/ParcelsVectorTile/MapBoxVectorTileServer/tile/{z}/{x}/{y}.mvt"
        
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.get(
                tile_url,
                headers={
                    "Accept": "application/x-protobuf",
                    "User-Agent": "EPSA-Backend/1.0"
                }
            )
            
            # Return empty tile for any non-200 response
            if response.status_code != 200:
                return Response(
                    content=b"",
                    status_code=204,
                    media_type="application/x-protobuf",
                    headers={
                        "Cache-Control": "public, max-age=300",
                        "Access-Control-Allow-Origin": "*"
                    }
                )
            
            # Return actual tile data with proper headers
            return Response(
                content=response.content,
                status_code=200,
                media_type="application/x-protobuf",
                headers={
                    "Cache-Control": "public, max-age=7200",
                    "Access-Control-Allow-Origin": "*",
                    "Content-Length": str(len(response.content))
                }
            )
            
    except Exception as e:
        logger.error(f"Error fetching ReportAll tile {z}/{x}/{y}: {str(e)}")
        return Response(
            content=b"",
            status_code=204,
            media_type="application/x-protobuf",
            headers={
                "Cache-Control": "public, max-age=300",
                "Access-Control-Allow-Origin": "*"
            }
        )

@router.get("/secure-zoneomics-tiles/{z}/{x}/{y}")
@log_api_request("GET", "/secure-zoneomics-tiles/{z}/{x}/{y}")
@log_performance("secure_zoneomics_tiles")
async def get_secure_zoneomics_tiles(
    z: int,
    x: int,
    y: int,
    current_user=Depends(get_current_user),
):
    """
    Proxy endpoint for Zoneomics vector tiles with authentication.
    Returns zoning vector tiles for zoom levels 15+ only.
    """
    # Zoning ships with the Market Intelligence layer pack. Checked before the try
    # below, whose blanket handler would otherwise turn the 403 into an empty tile.
    _enforce_layer_pack(current_user, "zoning")

    try:
        import os
        
        # Check minimum zoom level requirement
        if z < 15:
            return Response(
                content=b"",
                status_code=204,
                media_type="application/x-protobuf",
                headers={
                    "Cache-Control": "public, max-age=7200",
                    "Access-Control-Allow-Origin": "*"
                }
            )
        
        # Get Zoneomics API key from environment
        zoneomics_api_key = os.getenv('ZONEOMICS_API_KEY')
        if not zoneomics_api_key:
            logger.error("ZONEOMICS_API_KEY not configured")
            return Response(
                content=b"",
                status_code=204,
                media_type="application/x-protobuf",
                headers={
                    "Cache-Control": "public, max-age=300",
                    "Access-Control-Allow-Origin": "*"
                }
            )
        
        # Make request to Zoneomics API
        tile_url = "https://api.zoneomics.com/v2/tiles"
        params = {"x": x, "y": y, "z": z, "api_key": zoneomics_api_key}
        
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.get(
                tile_url,
                params=params,
                headers={
                    "User-Agent": "EPSA-Backend/1.0",
                    "Accept": "application/x-protobuf"
                }
            )
            
            # Return empty tile for any non-200 response
            if response.status_code != 200:
                if response.status_code == 403:
                    logger.warning("Zoneomics API access forbidden - check API key")
                return Response(
                    content=b"",
                    status_code=204,
                    media_type="application/x-protobuf",
                    headers={
                        "Cache-Control": "public, max-age=300",
                        "Access-Control-Allow-Origin": "*"
                    }
                )
            
            # Return actual tile data
            return Response(
                content=response.content,
                status_code=200,
                media_type="application/x-protobuf",
                headers={
                    "Cache-Control": "public, max-age=7200",
                    "Access-Control-Allow-Origin": "*",
                    "Content-Length": str(len(response.content))
                }
            )
            
    except Exception as e:
        logger.error(f"Error fetching Zoneomics tile {z}/{x}/{y}: {str(e)}")
        return Response(
            content=b"",
            status_code=204,
            media_type="application/x-protobuf",
            headers={
                "Cache-Control": "public, max-age=300",
                "Access-Control-Allow-Origin": "*"
            }
        )

KML_EXPORT_BASIC_PLAN_MESSAGE = (
    "KML export is not included on the Basic plan. Upgrade to Pro or higher to download the constraint map."
)

# (constraintType, legend label, color, is_stroke) in the order EPSA's on-map
# legend lists them. Must match constraintLegendItems in GeneratedReportPanel.tsx:
# the export paints every feature of a type in this one color so the KMZ legend
# reads the same as the browser.
CONSTRAINT_MAP_LEGEND = [
    ("buildable", "Buildable Area", "#FF8C00", False),
    ("boundary", "Project Boundary", "#2563EB", True),
    ("exclusion", "Exclusions", "#FF6B6B", False),
    ("federalWetlands", "Federal Wetlands", "#0066CC", False),
    ("localWetlands", "Local Wetlands", "#66B2FF", False),
    ("floodlands", "Flood zones", "#87CEEB", False),
    ("waterBodies", "Water Bodies", "#0E7490", False),
    ("buildings", "Buildings", "#696969", False),
    ("roads", "Roads", "#FFFFFF", True),
    ("transmission", "Transmission Lines", "#FF4500", True),
    ("treeCanopy", "Tree Canopy", "#228B22", False),
]
CONSTRAINT_MAP_COLORS = {ctype: color for ctype, _, color, _ in CONSTRAINT_MAP_LEGEND}
CONSTRAINT_MAP_LINE_TYPES = {ctype for ctype, _, _, is_stroke in CONSTRAINT_MAP_LEGEND if is_stroke}


def _is_basic_plan(subscription_info: dict) -> bool:
    if subscription_info.get("is_basic"):
        return True
    plan_type = subscription_info.get("plan_type") or PlanType.BASIC
    plan_value = plan_type.value if isinstance(plan_type, PlanType) else str(plan_type)
    return plan_value.lower() == PlanType.BASIC.value


# KML Export endpoint for constraint map
@router.post("/constraint-map/{project_id}/export-kml")
async def export_constraint_map_kml(
    project_id: str,
    current_user=Depends(get_current_user),
    subscription_info: dict = Depends(check_subscription_or_basic),
):
    """
    Export constraint map data as KML file for Google Earth with styled folders per constraint type.
    
    Args:
        project_id (str): The project ID to export constraint data for
        
    Returns:
        StreamingResponse: KML file download
    """
    try:
        if _is_basic_plan(subscription_info):
            raise HTTPException(status_code=403, detail=KML_EXPORT_BASIC_PLAN_MESSAGE)

        await require_project_access(current_user, project_id)

        logger.info(f"Exporting constraint map KML for project: {project_id}")
        
        # Get project data from Firebase
        project_data = await DatabaseService.get_document("projects", project_id)
        
        if not project_data:
            raise HTTPException(
                status_code=404, 
                detail=f"No project found for this id."
            )
        
        constraint_map = project_data.get("constraintMap")
        if not constraint_map:
            raise HTTPException(
                status_code=404, 
                detail=f"No constraint map found for this project. Please generate constraint map first."
            )
        
        # Load constraint GeoJSON
        geojson_data = None
        storage_ptr = constraint_map.get("geojsonStorage")
        if storage_ptr and storage_ptr.get("path"):
            try:
                bytes_data = storage_service.get_file_by_path(storage_ptr["path"]) 
                loaded = json.loads(bytes_data.decode("utf-8"))
                # Ensure geometry objects are proper JSON objects, not strings
                if loaded and loaded.get("features"):
                    deserialized_features = []
                    for feature in loaded["features"]:
                        geom = feature.get("geometry")
                        if isinstance(geom, str):
                            try:
                                geom = json.loads(geom)
                            except json.JSONDecodeError:
                                continue
                        deserialized_features.append({**feature, "geometry": geom})
                    loaded["features"] = deserialized_features
                geojson_data = loaded
            except Exception as e:
                logger.error(f"Failed to load constraint GeoJSON from storage path {storage_ptr.get('path')}: {str(e)}")
                geojson_data = None

        if geojson_data is None:
            # Backward compatibility: read inline geojson, if present
            inline = constraint_map.get("geojson")
            if inline and inline.get("features"):
                deserialized_features = []
                for feature in inline["features"]:
                    try:
                        geometry = json.loads(feature.get("geometry")) if isinstance(feature.get("geometry"), str) else feature.get("geometry")
                        deserialized_features.append({**feature, "geometry": geometry})
                    except json.JSONDecodeError:
                        continue
                inline["features"] = deserialized_features
                geojson_data = inline

        if not geojson_data or not geojson_data.get("features"):
            raise HTTPException(
                status_code=404, 
                detail="No constraint map features found to export."
            )

        # Get AOI features for project boundary
        aoi_features = project_data.get("aoiFeatures", [])
        boundary_features = []
        
        if aoi_features:
            # Filter out exclusion features and get only boundary features
            for feature in aoi_features:
                if isinstance(feature, dict) and feature.get("properties", {}).get("epsaFeatureType") != "exclusion":
                    boundary_features.append(feature)
        
        project_name = project_data.get("projectName", "EPSA Project")
        # Pillow drawing and zip compression are CPU-bound; keep them off the event loop.
        kmz_content = await run_in_threadpool(build_constraint_map_kmz, geojson_data, project_name, boundary_features)
        filename = kmz_filename(project_name)
        # The plain filename is an ASCII fallback; filename* carries the exact name.
        ascii_filename = filename.encode("ascii", "ignore").decode().replace('"', "")
        if ascii_filename == ".kmz":
            ascii_filename = kmz_filename("")

        return Response(
            content=kmz_content,
            media_type=KMZ_MEDIA_TYPE,
            headers={
                "Content-Disposition": (
                    f'attachment; filename="{ascii_filename}"; '
                    f"filename*=UTF-8''{urllib.parse.quote(filename)}"
                ),
            }
        )
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error exporting constraint map KML: {str(e)}")
        raise HTTPException(
            status_code=500,
            detail=f"Failed to export constraint map KML: {str(e)}"
        )

def build_constraint_map_kmz(geojson_data: dict, project_name: str, boundary_features: list = None) -> bytes:
    """
    Package the constraint map as a KMZ with the CIR/EPSA logos and a legend of
    the constraint types that actually have features in the export.
    """
    present = {
        feature.get("properties", {}).get("constraintType")
        for feature in geojson_data.get("features", [])
        if _renders_in_kml(feature)
    }
    if any(_renders_in_kml(feature) for feature in boundary_features or []):
        present.add("boundary")
    items = legend_items_for(present, CONSTRAINT_MAP_LEGEND)
    legend = render_legend([("Constraint Map", items)]) if items else None
    kml = generate_constraint_map_kml(
        geojson_data, project_name, boundary_features, overlays=screen_overlays_kml(legend)
    )
    return build_kmz(kml, legend)

def _renders_in_kml(feature: dict) -> bool:
    """Whether the feature's geometry survives conversion, i.e. it gets a Placemark."""
    geometry = feature.get("geometry") if isinstance(feature, dict) else None
    if isinstance(geometry, str):
        try:
            geometry = json.loads(geometry)
        except json.JSONDecodeError:
            return False
    return bool(geometry) and bool(convert_geometry_to_kml(geometry))

def generate_constraint_map_kml(geojson_data: dict, project_name: str, boundary_features: list = None, overlays: str = "") -> str:
    """
    Generate KML content from constraint map GeoJSON data.

    Args:
        geojson_data (dict): GeoJSON feature collection with constraint data
        project_name (str): Name of the project for KML document title
        boundary_features (list): List of AOI boundary features for project boundary
        overlays (str): ScreenOverlay elements (logos, legend) for a KMZ export

    Returns:
        str: KML XML content
    """
    # Generate project boundary KML if boundary features are provided
    boundary_kml = ""
    if boundary_features:
        boundary_kml = f"""
    <Folder>
      <name>Project Boundary</name>
      <description>Project area of interest boundary</description>
      {generate_boundary_kml_features(boundary_features, 'Project Boundary')}
    </Folder>"""
    
    # KML template with styling
    kml_template = f"""<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>EPSA Constraint Map - {project_name}</name>
    <description>Constraint map analysis for {project_name}</description>
    {overlays}

    <!-- Project Boundary -->
    {boundary_kml}
    
    <!-- Folders for each constraint type -->
    <Folder>
      <name>Buildable Areas</name>
      <description>Areas suitable for development</description>
      {generate_kml_features(geojson_data, 'buildable', 'Buildable Area')}
    </Folder>
    
    <Folder>
      <name>Federal Wetlands</name>
      <description>Federal wetland constraints</description>
      {generate_kml_features(geojson_data, 'federalWetlands', 'Federal Wetland')}
    </Folder>
    
    <Folder>
      <name>Local Wetlands</name>
      <description>Local/state wetland constraints</description>
      {generate_kml_features(geojson_data, 'localWetlands', 'Local Wetland')}
    </Folder>
    
    <Folder>
      <name>Floodlands</name>
      <description>Flood zone constraints</description>
      {generate_kml_features(geojson_data, 'floodlands', 'Floodland')}
    </Folder>
    
    <Folder>
      <name>Water Bodies</name>
      <description>Water body constraints</description>
      {generate_kml_features(geojson_data, 'waterBodies', 'Water Body')}
    </Folder>
    
    <Folder>
      <name>Buildings</name>
      <description>Building setback constraints</description>
      {generate_kml_features(geojson_data, 'buildings', 'Building')}
    </Folder>
    
    <Folder>
      <name>Roads</name>
      <description>Road setback constraints</description>
      {generate_kml_features(geojson_data, 'roads', 'Road')}
    </Folder>
    
    <Folder>
      <name>Transmission Lines</name>
      <description>Transmission line setback constraints</description>
      {generate_kml_features(geojson_data, 'transmission', 'Transmission Line')}
    </Folder>
    
    <Folder>
      <name>Tree Canopy</name>
      <description>Tree canopy constraints</description>
      {generate_kml_features(geojson_data, 'treeCanopy', 'Tree Canopy')}
    </Folder>
    
    <Folder>
      <name>Exclusions</name>
      <description>Excluded areas</description>
      {generate_kml_features(geojson_data, 'exclusion', 'Exclusion')}
    </Folder>
    
  </Document>
</kml>"""
    
    return kml_template

def generate_boundary_kml_features(boundary_features: list, feature_name: str) -> str:
    """
    Generate KML Placemark elements for project boundary features.
    
    Args:
        boundary_features (list): List of AOI boundary features
        feature_name (str): Base name for the features
        
    Returns:
        str: KML Placemark elements as XML string
    """
    # Debug logging to understand the structure of boundary features
    logger.info(f"Processing {len(boundary_features)} boundary features")
    for i, feature in enumerate(boundary_features):
        if isinstance(feature, dict):
            geometry = feature.get("geometry")
            logger.info(f"Feature {i}: geometry type = {type(geometry)}, keys = {list(feature.keys()) if isinstance(feature, dict) else 'N/A'}")
            if isinstance(geometry, dict):
                logger.info(f"Feature {i}: geometry keys = {list(geometry.keys())}")
        else:
            logger.warning(f"Feature {i} is not a dictionary: {type(feature)}")
    
    kml_features = []
    
    for i, feature in enumerate(boundary_features):
        geometry = feature.get("geometry")
        if not geometry:
            continue
            
        # Handle case where geometry might be a string (JSON format) instead of GeoJSON object
        if isinstance(geometry, str):
            try:
                # Try to deserialize the JSON string into a dictionary
                geometry = json.loads(geometry)
                logger.info(f"Successfully deserialized geometry string for feature {i}")
            except json.JSONDecodeError as e:
                logger.warning(f"Failed to deserialize geometry string for feature {i}: {e}")
                continue
            
        # Ensure geometry is a dictionary with required properties
        if not isinstance(geometry, dict) or "type" not in geometry or "coordinates" not in geometry:
            logger.warning(f"Invalid geometry format for feature {i}: {type(geometry)}")
            continue
            
        # Generate unique style ID for boundary
        style_id = f"boundary_style_{i}"
        
        # Create boundary style (outline only, no fill)
        boundary_style = f"""
    <Style id="{style_id}">
      <PolyStyle>
        <color>00000000</color>
        <fill>0</fill>
        <outline>1</outline>
      </PolyStyle>
                   <LineStyle>
               <color>FFEB6325</color>
               <width>4</width>
             </LineStyle>
    </Style>"""
        
        # Convert geometry to KML
        kml_geometry = convert_geometry_to_kml(geometry)
        if not kml_geometry:
            continue
        
        # Get feature properties for description
        properties = feature.get("properties", {})
        
        # Build description as HTML table
        description_parts = []
        description_parts.append(f"<h3 style='margin: 0 0 10px 0; color: #333;'>{feature_name}</h3>")
        description_parts.append("<table style='width: 100%; border-collapse: collapse; font-family: Arial, sans-serif; font-size: 12px;'>")
        
        # Add basic properties
        if properties.get("name"):
            description_parts.append(f"<tr><td style='padding: 4px 8px; border: 1px solid #ddd; background-color: #f9f9f9; font-weight: bold;'>Name</td><td style='padding: 4px 8px; border: 1px solid #ddd;'>{properties.get('name')}</td></tr>")
        
        if properties.get("description"):
            description_parts.append(f"<tr><td style='padding: 4px 8px; border: 1px solid #ddd; background-color: #f9f9f9; font-weight: bold;'>Description</td><td style='padding: 4px 8px; border: 1px solid #ddd;'>{properties.get('description')}</td></tr>")
        
        # Add any other properties
        for key, value in properties.items():
            if key not in ["name", "description", "epsaFeatureType"] and value is not None and value != "":
                display_key = key.replace("_", " ").title()
                description_parts.append(f"<tr><td style='padding: 4px 8px; border: 1px solid #ddd; background-color: #f9f9f9; font-weight: bold;'>{display_key}</td><td style='padding: 4px 8px; border: 1px solid #ddd;'>{value}</td></tr>")
        
        description_parts.append("</table>")
        description = "".join(description_parts)
        
        # Create Placemark
        placemark = f"""
    {boundary_style}
    <Placemark>
      <name>{feature_name} {i + 1}</name>
      <description><![CDATA[{description}]]></description>
      <styleUrl>#{style_id}</styleUrl>
      {kml_geometry}
    </Placemark>"""
        
        kml_features.append(placemark)
    
    return "".join(kml_features)

def generate_kml_features(geojson_data: dict, constraint_type: str, feature_name: str) -> str:
    """
    Generate KML Placemark elements for a specific constraint type with individual styling.
    
    Args:
        geojson_data (dict): GeoJSON feature collection
        constraint_type (str): Type of constraint to filter for
        feature_name (str): Base name for the features
        
    Returns:
        str: KML Placemark elements as XML string
    """
    features = geojson_data.get("features", [])
    kml_features = []
    
    for i, feature in enumerate(features):
        if feature.get("properties", {}).get("constraintType") == constraint_type:
            geometry = feature.get("geometry")
            if not geometry:
                continue
                
            # Handle case where geometry might be a string (JSON format) instead of GeoJSON object
            if isinstance(geometry, str):
                try:
                    # Try to deserialize the JSON string into a dictionary
                    geometry = json.loads(geometry)
                    logger.info(f"Successfully deserialized geometry string for constraint feature {i}")
                except json.JSONDecodeError as e:
                    logger.warning(f"Failed to deserialize geometry string for constraint feature {i}: {e}")
                    continue
            
            # Ensure geometry is a dictionary with required properties
            if not isinstance(geometry, dict) or "type" not in geometry or "coordinates" not in geometry:
                logger.warning(f"Invalid geometry format for constraint feature {i}: {type(geometry)}")
                continue
                
            # Generate KML geometry based on type
            kml_geometry = convert_geometry_to_kml(geometry)
            if not kml_geometry:
                continue
                
            # Get properties for description and styling
            properties = feature.get("properties", {})
            
            # Generate individual style for this feature
            style_id = f"{constraint_type}-style-{i}"
            kml_style = generate_feature_style(properties, style_id)
            
            # Build description as HTML table with all available properties
            description_parts = []
            
            # Add type as header
            description_parts.append(f"<h3 style='margin: 0 0 10px 0; color: #333;'>{feature_name}</h3>")
            description_parts.append("<table style='width: 100%; border-collapse: collapse; font-family: Arial, sans-serif; font-size: 12px;'>")
            
            # Helper function to add table row if property exists
            def add_table_row(label, value, condition=True):
                if condition and value is not None and value != "":
                    return f"<tr><td style='padding: 4px 8px; border: 1px solid #ddd; background-color: #f9f9f9; font-weight: bold;'>{label}</td><td style='padding: 4px 8px; border: 1px solid #ddd;'>{value}</td></tr>"
                return ""
            
            # Add all available properties as table rows
            if properties.get("areaAcres"):
                description_parts.append(add_table_row("Area", f"{properties.get('areaAcres', 0):.2f} acres"))
            elif properties.get("area_acres"):
                description_parts.append(add_table_row("Area", f"{properties.get('area_acres', 0):.2f} acres"))
            
            description_parts.append(add_table_row("Wetland Type", properties.get("wetland_type")))
            description_parts.append(add_table_row("Flood Zone", properties.get("fld_zone")))
            description_parts.append(add_table_row("Zone Subtype", properties.get("zone_subty")))
            description_parts.append(add_table_row("Special Flood Hazard Area", "Yes" if properties.get("sfha_tf") else "No", properties.get("sfha_tf") is not None))
            description_parts.append(add_table_row("Setback", f"{properties.get('setbackFeet')} feet" if properties.get("setbackFeet") else None))
            description_parts.append(add_table_row("State", properties.get("state")))
            
            # Add any other properties that might be present
            for key, value in properties.items():
                if key not in ["constraintType", "areaAcres", "area_acres", "wetland_type", "fld_zone", "zone_subty", "sfha_tf", "setbackFeet", "state", "fillColor", "fillOpacity", "strokeColor", "strokeWidth", "strokeOpacity"]:
                    if value is not None and value != "":
                        # Format the key name for display
                        display_key = key.replace("_", " ").title()
                        description_parts.append(add_table_row(display_key, str(value)))
            
            description_parts.append("</table>")
            description = "".join(description_parts)
            
            kml_feature = f"""
      <Placemark>
        <name>{feature_name} {i+1}</name>
        <description><![CDATA[{description}]]></description>
        <styleUrl>#{style_id}</styleUrl>
        {kml_geometry}
      </Placemark>"""
            
            kml_features.append(kml_style + kml_feature)
    
    return "\n".join(kml_features)

def generate_feature_style(properties: dict, style_id: str) -> str:
    """
    Generate individual KML style for a feature based on its properties.
    
    Args:
        properties (dict): Feature properties containing styling information
        style_id (str): Unique style ID
        
    Returns:
        str: KML Style element as XML string
    """
    # Constraint types the legend lists are painted in their legend color, so
    # e.g. every wetland type exports as one Federal Wetlands blue. Areas keep
    # their own outline color; line types are drawn by their stroke alone.
    legend_color = CONSTRAINT_MAP_COLORS.get(properties.get("constraintType"))
    line_legend_color = legend_color if properties.get("constraintType") in CONSTRAINT_MAP_LINE_TYPES else None

    # Extract styling properties with fallbacks
    fill_color = legend_color or properties.get("fillColor", "#FF8C00")  # Default orange
    fill_opacity = properties.get("fillOpacity", 0.6)
    stroke_color = line_legend_color or properties.get("strokeColor", "#000000")  # Default black
    stroke_width = properties.get("strokeWidth", 1.0)
    stroke_opacity = properties.get("strokeOpacity", 1.0)
    
    # Convert hex colors to KML format (AABBGGRR)
    def hex_to_kml_color(hex_color, opacity=1.0):
        # Remove # if present
        hex_color = hex_color.lstrip('#')
        # Convert to RGB
        r = int(hex_color[0:2], 16)
        g = int(hex_color[2:4], 16)
        b = int(hex_color[4:6], 16)
        # Convert to KML format (AABBGGRR) with opacity
        a = int(opacity * 255)
        return f"{a:02x}{b:02x}{g:02x}{r:02x}"
    
    kml_fill_color = hex_to_kml_color(fill_color, fill_opacity)
    kml_stroke_color = hex_to_kml_color(stroke_color, stroke_opacity)
    
    # Determine if this is a line or polygon based on constraint type
    constraint_type = properties.get("constraintType", "")
    is_line = constraint_type in ["roads", "transmission"]
    
    if is_line:
        # Line style
        return f"""
    <Style id="{style_id}">
      <LineStyle>
        <color>{kml_stroke_color}</color>
        <width>{stroke_width}</width>
      </LineStyle>
    </Style>"""
    else:
        # Polygon style
        return f"""
    <Style id="{style_id}">
      <PolyStyle>
        <color>{kml_fill_color}</color>
        <fill>1</fill>
        <outline>1</outline>
      </PolyStyle>
      <LineStyle>
        <color>{kml_stroke_color}</color>
        <width>{stroke_width}</width>
      </LineStyle>
    </Style>"""

def convert_geometry_to_kml(geometry: dict) -> str:
    """
    Convert GeoJSON geometry to KML format.
    
    Args:
        geometry (dict): GeoJSON geometry object
        
    Returns:
        str: KML geometry element or empty string if conversion fails
    """
    try:
        # Validate input type
        if not isinstance(geometry, dict):
            logger.error(f"Geometry must be a dictionary, got: {type(geometry)}")
            return ""
            
        geom_type = geometry.get("type")
        coordinates = geometry.get("coordinates")
        
        if not geom_type or not coordinates:
            logger.warning(f"Missing geometry type or coordinates: type={geom_type}, coordinates={type(coordinates)}")
            return ""
        
        if geom_type == "Polygon":
            return convert_polygon_to_kml(coordinates)
        elif geom_type == "MultiPolygon":
            return convert_multipolygon_to_kml(coordinates)
        elif geom_type == "LineString":
            return convert_linestring_to_kml(coordinates)
        elif geom_type == "MultiLineString":
            return convert_multilinestring_to_kml(coordinates)
        elif geom_type == "Point":
            return convert_point_to_kml(coordinates)
        else:
            logger.warning(f"Unsupported geometry type: {geom_type}")
            return ""
            
    except Exception as e:
        logger.error(f"Error converting geometry to KML: {str(e)}")
        return ""

def convert_ring_to_kml_coords(ring: list) -> str:
    """Convert a GeoJSON linear ring to a KML coordinate string (lon,lat,alt)."""
    return ' '.join(f"{coord[0]},{coord[1]},0" for coord in ring if len(coord) >= 2)

def convert_inner_rings_to_kml(rings: list, indent: str) -> str:
    """Convert GeoJSON interior rings to KML innerBoundaryIs elements.

    The buildable area carries one interior ring per constraint and setback that
    sits inside the AOI, so dropping them renders the site as solid and hides
    every setback that does not touch the boundary.
    """
    boundaries = []
    for ring in rings:
        ring_coords = convert_ring_to_kml_coords(ring)
        if ring_coords:
            boundaries.append(f"""
{indent}<innerBoundaryIs>
{indent}  <LinearRing>
{indent}    <coordinates>{ring_coords}</coordinates>
{indent}  </LinearRing>
{indent}</innerBoundaryIs>""")
    return ''.join(boundaries)

def convert_polygon_to_kml(coordinates: list) -> str:
    """Convert GeoJSON Polygon to KML Polygon, preserving interior rings."""
    if not coordinates or len(coordinates) == 0:
        return ""
    
    # Convert coordinates to KML format (longitude,latitude,altitude)
    kml_coords = convert_ring_to_kml_coords(coordinates[0])
    
    if not kml_coords:
        return ""
    
    inner_boundaries = convert_inner_rings_to_kml(coordinates[1:], "          ")
    
    return f"""
        <Polygon>
          <outerBoundaryIs>
            <LinearRing>
              <coordinates>{kml_coords}</coordinates>
            </LinearRing>
          </outerBoundaryIs>{inner_boundaries}
        </Polygon>"""

def convert_multipolygon_to_kml(coordinates: list) -> str:
    """Convert GeoJSON MultiPolygon to KML MultiGeometry."""
    if not coordinates:
        return ""
    
    polygons = []
    for polygon_coords in coordinates:
        if polygon_coords and len(polygon_coords) > 0:
            kml_coords = convert_ring_to_kml_coords(polygon_coords[0])
            
            if kml_coords:
                inner_boundaries = convert_inner_rings_to_kml(polygon_coords[1:], "            ")
                polygon = f"""
          <Polygon>
            <outerBoundaryIs>
              <LinearRing>
                <coordinates>{kml_coords}</coordinates>
              </LinearRing>
            </outerBoundaryIs>{inner_boundaries}
          </Polygon>"""
                polygons.append(polygon)
    
    if not polygons:
        return ""
    
    return f"""
        <MultiGeometry>
{''.join(polygons)}
        </MultiGeometry>"""

def convert_linestring_to_kml(coordinates: list) -> str:
    """Convert GeoJSON LineString to KML LineString."""
    if not coordinates:
        return ""
    
    kml_coords = []
    for coord in coordinates:
        if len(coord) >= 2:
            kml_coords.append(f"{coord[0]},{coord[1]},0")
    
    if not kml_coords:
        return ""
    
    return f"""
        <LineString>
          <coordinates>{' '.join(kml_coords)}</coordinates>
        </LineString>"""

def convert_multilinestring_to_kml(coordinates: list) -> str:
    """Convert GeoJSON MultiLineString to KML MultiGeometry."""
    if not coordinates:
        return ""
    
    linestrings = []
    for line_coords in coordinates:
        kml_coords = []
        for coord in line_coords:
            if len(coord) >= 2:
                kml_coords.append(f"{coord[0]},{coord[1]},0")
        
        if kml_coords:
            linestring = f"""
          <LineString>
            <coordinates>{' '.join(kml_coords)}</coordinates>
          </LineString>"""
            linestrings.append(linestring)
    
    if not linestrings:
        return ""
    
    return f"""
        <MultiGeometry>
{''.join(linestrings)}
        </MultiGeometry>"""

def convert_point_to_kml(coordinates: list) -> str:
    """Convert GeoJSON Point to KML Point."""
    if not coordinates or len(coordinates) < 2:
        return ""
    
    return f"""
        <Point>
          <coordinates>{coordinates[0]},{coordinates[1]},0</coordinates>
        </Point>"""


# -----------------------------------------------------------------------------
# Geometry-based parcel search (GeoJSON FeatureCollection)
# -----------------------------------------------------------------------------


# -----------------------------------------------------------------------------
# Filter Audit Types and Availability Endpoint
# -----------------------------------------------------------------------------

class FilterStepResult(BaseModel):
    """Result of a single filter step in the pipeline."""
    key: str  # unique identifier: 'acreage', 'transmission', 'substation', 'hosting_capacity'
    label: str  # user-facing name
    status: str  # 'applied', 'skipped', 'stopped', 'disabled'
    beforeCount: int
    afterCount: int
    removedCount: int
    reason: Optional[str] = None  # explanation when skipped/stopped
    metrics: Optional[Dict[str, Any]] = None  # e.g. buffer distance used

class FilterRunSummary(BaseModel):
    """Summary of all filter steps in a parcel search."""
    initialCount: int  # parcels in boundary before any filters
    finalCount: int  # parcels after all filters
    steps: List[FilterStepResult]

class FilterAvailabilityResponse(BaseModel):
    """Response for filter availability check."""
    state: str
    county: str
    available: Dict[str, bool]  # filter_key -> is_available
    metadata: Dict[str, Optional[Dict[str, Any]]]  # filter_key -> {lastUpdated, notes, etc}


@router.get("/asce-wind-regions")
async def get_asce_wind_regions(
    category: str = Query("II", description="ASCE 7-22 Risk Category (I-IV)"),
    west: float = Query(...), south: float = Query(...), east: float = Query(...), north: float = Query(...),
    current_user=Depends(get_current_user),
):
    """Special wind regions, hurricane-prone boundary and (Risk Category II only) contours for a map view.

    The same features the report's wind map screenshots draw, for the report page's live map.
    """
    from app.core.database import SessionLocal
    from app.services.asce_wind import RISK_CATEGORIES, special_region_features
    from app.services.section_data_source_resolver import section_data_source_resolver

    category = category.upper()
    if category not in RISK_CATEGORIES:
        raise HTTPException(status_code=400, detail="category must be I, II, III or IV")

    def load():
        table = section_data_source_resolver.get_table_sync("US", "meteorology_assessment", "wind_special_regions")
        db = SessionLocal()
        try:
            return special_region_features(db, table, [[west, south], [east, north]], category)
        finally:
            db.close()

    return {"type": "FeatureCollection", "features": await run_in_threadpool(load)}


@router.get("/filter-availability")
async def get_filter_availability(
    state: str = Query(..., description="State abbreviation (e.g., 'AL')"),
    county: str = Query(..., description="County name (e.g., 'Baldwin')"),
    country_code: str = Query("US", description="Country code for section data sources"),
    current_user=Depends(get_current_user)
):
    """
    Check which filters are available for a given state/county based on EPSA data coverage.
    
    This endpoint checks if we have infrastructure data (transmission lines, substations,
    distribution lines with hosting capacity) that intersects with the specified county.
    Filters without data coverage will be marked as unavailable.
    """
    try:
        # Normalize inputs
        state_upper = state.strip().upper()
        county_clean = county.strip()
        
        availability = {
            "acreage": True,  # Always available - based on parcel data
            "transmission": False,
            "substation": False,
            "hosting_capacity": False,
        }
        
        metadata = {
            "acreage": {"notes": "Always available for parcel searches"},
            "transmission": None,
            "substation": None,
            "hosting_capacity": None,
        }

        county_boundary_table = section_data_source_resolver.get_table_sync(
            country_code, "county_sentiment_analysis", "boundary"
        )
        transmission_table = section_data_source_resolver.get_table_sync(
            country_code, "electrical", "transmission_lines"
        )
        substations_table = section_data_source_resolver.get_table_sync(
            country_code, "electrical", "substations"
        )
        distribution_table = section_data_source_resolver.get_table_sync(
            country_code, "electrical", "distribution_lines_leadgen"
        )
        
        with database_service.get_connection_with_retry() as session:
            # Get county boundary for intersection checks
            county_boundary_sql = text(f"""
                SELECT ST_AsText(ST_Envelope(geom)) as bbox, geom
                FROM {county_boundary_table} 
                WHERE state_abbreviation = :state 
                AND (county_name ILIKE :county OR county_name ILIKE :county_pct)
                LIMIT 1
            """)
            county_result = session.execute(county_boundary_sql, {
                "state": state_upper,
                "county": county_clean,
                "county_pct": f"{county_clean}%"
            }).fetchone()
            
            if not county_result:
                # County not found, return all unavailable except acreage
                return FilterAvailabilityResponse(
                    state=state_upper,
                    county=county_clean,
                    available=availability,
                    metadata=metadata
                )
            
            # Check transmission lines coverage - must actually intersect county
            tx_check_sql = text(f"""
                SELECT EXISTS(
                    SELECT 1 FROM {transmission_table} t, {county_boundary_table} c
                    WHERE c.state_abbreviation = :state 
                    AND (c.county_name ILIKE :county OR c.county_name ILIKE :county_pct)
                    AND ST_Intersects(t.geom, c.geom)
                    LIMIT 1
                ) as has_data
            """)
            tx_result = session.execute(tx_check_sql, {
                "state": state_upper,
                "county": county_clean,
                "county_pct": f"{county_clean}%"
            }).fetchone()
            if tx_result and tx_result.has_data:
                availability["transmission"] = True
                metadata["transmission"] = {"notes": "Transmission line data available"}
            else:
                metadata["transmission"] = {"notes": "No transmission line data in EPSA for this county"}
            
            # Check substation coverage - must actually intersect county
            ss_check_sql = text(f"""
                SELECT EXISTS(
                    SELECT 1 FROM {substations_table} s, {county_boundary_table} c
                    WHERE c.state_abbreviation = :state 
                    AND (c.county_name ILIKE :county OR c.county_name ILIKE :county_pct)
                    AND ST_Intersects(s.geom, c.geom)
                    LIMIT 1
                ) as has_data
            """)
            ss_result = session.execute(ss_check_sql, {
                "state": state_upper,
                "county": county_clean,
                "county_pct": f"{county_clean}%"
            }).fetchone()
            if ss_result and ss_result.has_data:
                availability["substation"] = True
                metadata["substation"] = {"notes": "Substation data available"}
            else:
                metadata["substation"] = {"notes": "No substation data in EPSA for this county"}
            
            # Check hosting capacity (distribution lines) coverage - must actually intersect county
            # Use ST_Intersects for accurate check, not just bounding box
            hc_check_sql = text(f"""
                SELECT EXISTS(
                    SELECT 1 FROM {distribution_table} d, {county_boundary_table} c
                    WHERE c.state_abbreviation = :state 
                    AND (c.county_name ILIKE :county OR c.county_name ILIKE :county_pct)
                    AND ST_Intersects(d.geom, c.geom)
                    LIMIT 1
                ) as has_data
            """)
            hc_result = session.execute(hc_check_sql, {
                "state": state_upper,
                "county": county_clean,
                "county_pct": f"{county_clean}%"
            }).fetchone()
            if hc_result and hc_result.has_data:
                availability["hosting_capacity"] = True
                metadata["hosting_capacity"] = {"notes": "Distribution line (hosting capacity) data available"}
            else:
                availability["hosting_capacity"] = False
                metadata["hosting_capacity"] = {"notes": "No distribution line data in EPSA for this county"}
        
        return FilterAvailabilityResponse(
            state=state_upper,
            county=county_clean,
            available=availability,
            metadata=metadata
        )
        
    except Exception as e:
        logger.error(f"Error checking filter availability: {e}")
        # Return conservative defaults on error
        return FilterAvailabilityResponse(
            state=state.strip().upper(),
            county=county.strip(),
            available={
                "acreage": True,
                "transmission": False,
                "substation": False,
                "hosting_capacity": False,
            },
            metadata={
                "acreage": {"notes": "Always available"},
                "transmission": {"notes": "Unable to check availability"},
                "substation": {"notes": "Unable to check availability"},
                "hosting_capacity": {"notes": "Unable to check availability"},
            }
        )


class SearchParcelsFilters(BaseModel):
    """Filter fields for parcel search (same logic as legacy tile endpoint)."""
    minAcres: Optional[float] = None
    maxAcres: Optional[float] = None
    txEnabled: Optional[bool] = False
    txBuf: Optional[float] = None
    txMinKv: Optional[float] = None
    txMaxKv: Optional[float] = None
    ssEnabled: Optional[bool] = False
    ssBuf: Optional[float] = None
    ssMinKv: Optional[float] = None
    ssMaxKv: Optional[float] = None
    hcEnabled: Optional[bool] = False
    hcBuf: Optional[float] = None
    hcMinKw: Optional[float] = None
    hcMaxKw: Optional[float] = None


class SearchParcelsGeoJSONRequest(BaseModel):
    """Request body for geometry-based parcel search (supports progressive loading)."""
    boundary: Dict[str, Any] = Field(..., description="GeoJSON Polygon geometry")
    filters: Optional[Dict[str, Any]] = Field(default_factory=dict, description="Filter options (minAcres, maxAcres, tx*, ss*, hc*)")
    limit: int = Field(default=500, ge=1, le=50000, description="Batch size (features per request)")
    offset: int = Field(default=0, ge=0, description="Number of features to skip for pagination")
    include_filter_audit: bool = Field(default=False, description="Include filter step audit with counts (only on offset=0)")


class ParcelSearchJobRequest(BaseModel):
    """Start an async parcel search job (filter once, stream via SSE)."""
    boundary: Dict[str, Any] = Field(..., description="GeoJSON Polygon or MultiPolygon")
    filters: Optional[Dict[str, Any]] = Field(default_factory=dict)
    state: Optional[str] = Field(default="", description="State abbreviation for dedup")
    county: Optional[str] = Field(default="", description="County name for dedup")
    country_code: str = Field(default="US")


PARCEL_SEARCH_STATEMENT_TIMEOUT_MS = 90_000
METERS_PER_DEGREE = 111_320.0


def _to_float(value: Any) -> Optional[float]:
    """Coerce to float; return None for empty/invalid."""
    if value is None:
        return None
    v = str(value).strip()
    if v == "" or v.lower() in {"null", "undefined", "nan"}:
        return None
    try:
        return float(v)
    except Exception:
        return None


def _parse_parcel_search_filters(f: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Normalize parcel search filter dict into SQL params and active flags."""
    f = f or {}
    min_acres_v = _to_float(f.get("minAcres"))
    max_acres_v = _to_float(f.get("maxAcres"))
    if min_acres_v is not None and min_acres_v < 0:
        min_acres_v = 0
    if max_acres_v is not None and max_acres_v < 0:
        max_acres_v = None
    if min_acres_v is not None and max_acres_v is not None and min_acres_v > max_acres_v:
        min_acres_v, max_acres_v = max_acres_v, min_acres_v

    tx_buf_miles_v = _to_float(f.get("txBuf")) or 0.0
    ss_buf_miles_v = _to_float(f.get("ssBuf")) or 0.0
    tx_min_kv_v = _to_float(f.get("txMinKv"))
    tx_max_kv_v = _to_float(f.get("txMaxKv"))
    ss_min_kv_v = _to_float(f.get("ssMinKv"))
    ss_max_kv_v = _to_float(f.get("ssMaxKv"))
    if tx_min_kv_v is None:
        tx_min_kv_v = 0.0
    if tx_max_kv_v is None:
        tx_max_kv_v = 10000.0
    if tx_min_kv_v > tx_max_kv_v:
        tx_min_kv_v, tx_max_kv_v = tx_max_kv_v, tx_min_kv_v
    if ss_min_kv_v is None:
        ss_min_kv_v = 0.0
    if ss_max_kv_v is None:
        ss_max_kv_v = 10000.0
    if ss_min_kv_v > ss_max_kv_v:
        ss_min_kv_v, ss_max_kv_v = ss_max_kv_v, ss_min_kv_v

    hc_buf_miles_v = _to_float(f.get("hcBuf")) or 0.0
    hc_min_kw_v = _to_float(f.get("hcMinKw"))
    hc_max_kw_v = _to_float(f.get("hcMaxKw"))
    if hc_min_kw_v is None:
        hc_min_kw_v = 0.0
    if hc_max_kw_v is None:
        hc_max_kw_v = 100000000.0
    if hc_min_kw_v > hc_max_kw_v:
        hc_min_kw_v, hc_max_kw_v = hc_max_kw_v, hc_min_kw_v

    tx_enabled = bool(f.get("txEnabled"))
    ss_enabled = bool(f.get("ssEnabled"))
    hc_enabled = bool(f.get("hcEnabled"))

    tx_buf_m = tx_buf_miles_v * 1609.34
    ss_buf_m = ss_buf_miles_v * 1609.34
    hc_buf_m = hc_buf_miles_v * 1609.34

    tx_active = tx_enabled and tx_buf_m > 0
    ss_active = ss_enabled and ss_buf_m > 0
    hc_active = hc_enabled and hc_buf_m > 0

    return {
        "min_acres": min_acres_v,
        "max_acres": max_acres_v,
        "tx_active": tx_active,
        "ss_active": ss_active,
        "hc_active": hc_active,
        "tx_enabled": tx_enabled,
        "ss_enabled": ss_enabled,
        "hc_enabled": hc_enabled,
        "tx_buf_m": tx_buf_m,
        "ss_buf_m": ss_buf_m,
        "hc_buf_m": hc_buf_m,
        "tx_min_kv": tx_min_kv_v,
        "tx_max_kv": tx_max_kv_v,
        "ss_min_kv": ss_min_kv_v,
        "ss_max_kv": ss_max_kv_v,
        "hc_min_kw": hc_min_kw_v,
        "hc_max_kw": hc_max_kw_v,
        "sql_params": {
            "min_acres": min_acres_v,
            "max_acres": max_acres_v,
            "tx_min_kv": tx_min_kv_v,
            "tx_max_kv": tx_max_kv_v,
            "ss_min_kv": ss_min_kv_v,
            "ss_max_kv": ss_max_kv_v,
            "hc_min_kw": hc_min_kw_v,
            "hc_max_kw": hc_max_kw_v,
            "tx_buf_deg": tx_buf_m / METERS_PER_DEGREE,
            "ss_buf_deg": ss_buf_m / METERS_PER_DEGREE,
            "hc_buf_deg": hc_buf_m / METERS_PER_DEGREE,
        },
    }


def _resolve_parcel_search_tables(country_code: str = "US") -> Dict[str, str]:
    """Resolve parcel-search / filter-audit SQL tables from country config."""
    return {
        "parcels": section_data_source_resolver.get_table_sync(
            country_code, "land_ownership_details", "parcels"
        ),
        "transmission": section_data_source_resolver.get_table_sync(
            country_code, "electrical", "transmission_lines"
        ),
        "substations": section_data_source_resolver.get_table_sync(
            country_code, "electrical", "substations"
        ),
        "distribution": section_data_source_resolver.get_table_sync(
            country_code, "electrical", "distribution_lines_leadgen"
        ),
    }


def _hc_capacity_predicate(alias: str = "d") -> str:
    return f"""(
      {alias}."Hosting_capacity_Kw" BETWEEN :hc_min_kw AND :hc_max_kw
      OR {alias}."Hosting_capacity_Kw" IS NULL
    )"""


def _build_parcel_search_sql(
    tables: Dict[str, str],
    *,
    tx_active: bool,
    ss_active: bool,
    hc_active: bool,
    include_total_count: bool,
):
    """Filter with cheap EXISTS probes, paginate, then enrich only the page."""
    parcels_table = tables["parcels"]
    transmission_table = tables["transmission"]
    substations_table = tables["substations"]
    distribution_table = tables["distribution"]
    hc_capacity = _hc_capacity_predicate("d")

    tx_predicate = ""
    if tx_active:
        tx_predicate = f"""
            AND EXISTS (
              SELECT 1
              FROM {transmission_table} t
              WHERE t.geom && ST_Expand(cp.geom, :tx_buf_deg)
                AND ST_DWithin(cp.geom, t.geom, :tx_buf_deg)
                AND (t.voltage BETWEEN :tx_min_kv AND :tx_max_kv OR t.voltage IS NULL)
            )"""

    ss_predicate = ""
    if ss_active:
        ss_predicate = f"""
            AND EXISTS (
              SELECT 1
              FROM {substations_table} s
              WHERE s.geom && ST_Expand(cp.geom, :ss_buf_deg)
                AND ST_DWithin(cp.geom, s.geom, :ss_buf_deg)
                AND (
                  (
                    COALESCE(s.min_volt, s.max_volt) <= :ss_max_kv
                    AND COALESCE(s.max_volt, s.min_volt) >= :ss_min_kv
                  )
                  OR (s.min_volt IS NULL AND s.max_volt IS NULL)
                )
            )"""

    hc_predicate = ""
    if hc_active:
        hc_predicate = f"""
            AND EXISTS (
              SELECT 1
              FROM {distribution_table} d
              WHERE d.geom && ST_Expand(cp.geom, :hc_buf_deg)
                AND ST_DWithin(cp.geom, d.geom, :hc_buf_deg)
                AND {hc_capacity}
            )"""

    if hc_active:
        hc_enrichment = f"""
        enriched AS (
          SELECT
            l.objectid,
            l.acres,
            l.owner_name,
            l.geom,
            hc.hosting_capacity_kw,
            hc.dist_owner_name
          FROM limited l
          LEFT JOIN LATERAL (
            SELECT
              d."Hosting_capacity_Kw" AS hosting_capacity_kw,
              d.owner_name AS dist_owner_name
            FROM {distribution_table} d
            WHERE d.geom && ST_Expand(l.geom, :hc_buf_deg)
              AND ST_DWithin(l.geom, d.geom, :hc_buf_deg)
              AND {hc_capacity}
            ORDER BY d.geom <-> l.geom
            LIMIT 1
          ) hc ON TRUE
        ),"""
        feature_source = "enriched"
    else:
        hc_enrichment = """
        enriched AS (
          SELECT
            l.objectid,
            l.acres,
            l.owner_name,
            l.geom,
            NULL::double precision AS hosting_capacity_kw,
            NULL::text AS dist_owner_name
          FROM limited l
        ),"""
        feature_source = "enriched"

    total_count_expr = (
        "(SELECT count(*)::bigint FROM filtered_parcels)"
        if include_total_count
        else "NULL::bigint"
    )

    return text(
        f"""
        WITH boundary_geom AS (
          SELECT ST_SetSRID(ST_GeomFromGeoJSON(CAST(:boundary AS text)), 4326) AS bbox
        ),
        candidate_parcels AS (
          SELECT p.objectid, p.acres, p.geom, p.owner_name
          FROM {parcels_table} p, boundary_geom
          WHERE p.geom && bbox
            AND ST_Intersects(p.geom, bbox)
            AND (:min_acres IS NULL OR p.acres >= :min_acres)
            AND (:max_acres IS NULL OR p.acres <= :max_acres)
        ),
        filtered_parcels AS (
          SELECT cp.objectid, cp.acres, cp.geom, cp.owner_name
          FROM candidate_parcels cp
          WHERE TRUE
            {tx_predicate}
            {ss_predicate}
            {hc_predicate}
        ),
        limited AS (
          SELECT objectid, acres, owner_name, geom
          FROM filtered_parcels
          ORDER BY objectid ASC
          LIMIT :limit
          OFFSET :offset
        ),
        {hc_enrichment}
        batch_agg AS (
          SELECT
            COALESCE(
              json_agg(
                json_build_object(
                  'type', 'Feature',
                  'id', objectid,
                  'geometry', ST_AsGeoJSON(
                    ST_ReducePrecision(
                      ST_SimplifyPreserveTopology(geom, 0.0001),
                      0.000001
                    )
                  )::json,
                  'properties', json_build_object(
                    'objectid', objectid,
                    'acres', acres,
                    'owner_name', owner_name,
                    'hosting_capacity_kw', hosting_capacity_kw,
                    'dist_owner_name', dist_owner_name
                  )
                )
                ORDER BY objectid
              ),
              '[]'::json
            ) AS features,
            count(*) AS batch_count
          FROM {feature_source}
        )
        SELECT json_build_object(
          'type', 'FeatureCollection',
          'features', batch_agg.features,
          'batch_count', batch_agg.batch_count,
          'total_count', {total_count_expr}
        )
        FROM batch_agg
        """
    )


def _build_filter_audit_sql(
    tables: Dict[str, str],
    *,
    tx_active: bool,
    ss_active: bool,
    hc_active: bool,
):
    """Build one audit statement instead of rerunning the parcel query per step."""
    parcels_table = tables["parcels"]
    transmission_table = tables["transmission"]
    substations_table = tables["substations"]
    distribution_table = tables["distribution"]

    tx_coverage = "FALSE"
    tx_match = "TRUE"
    if tx_active:
        tx_coverage = f"""EXISTS (
          SELECT 1
          FROM {transmission_table} t
          WHERE t.geom && b.bbox
            AND ST_Intersects(t.geom, b.bbox)
            AND (t.voltage BETWEEN :tx_min_kv AND :tx_max_kv OR t.voltage IS NULL)
        )"""
        tx_match = f"""EXISTS (
          SELECT 1
          FROM {transmission_table} t
          WHERE t.geom && ST_Expand(p.geom, :tx_buf_deg)
            AND ST_DWithin(p.geom, t.geom, :tx_buf_deg)
            AND (t.voltage BETWEEN :tx_min_kv AND :tx_max_kv OR t.voltage IS NULL)
        )"""

    ss_coverage = "FALSE"
    ss_match = "TRUE"
    if ss_active:
        ss_voltage = """(
          (
            COALESCE(s.min_volt, s.max_volt) <= :ss_max_kv
            AND COALESCE(s.max_volt, s.min_volt) >= :ss_min_kv
          )
          OR (s.min_volt IS NULL AND s.max_volt IS NULL)
        )"""
        ss_coverage = f"""EXISTS (
          SELECT 1
          FROM {substations_table} s
          WHERE s.geom && b.bbox
            AND ST_Intersects(s.geom, b.bbox)
            AND {ss_voltage}
        )"""
        ss_match = f"""EXISTS (
          SELECT 1
          FROM {substations_table} s
          WHERE s.geom && ST_Expand(p.geom, :ss_buf_deg)
            AND ST_DWithin(p.geom, s.geom, :ss_buf_deg)
            AND {ss_voltage}
        )"""

    hc_coverage = "FALSE"
    hc_match = "TRUE"
    if hc_active:
        hc_capacity = """(
          d."Hosting_capacity_Kw" BETWEEN :hc_min_kw AND :hc_max_kw
          OR d."Hosting_capacity_Kw" IS NULL
        )"""
        hc_coverage = f"""EXISTS (
          SELECT 1
          FROM {distribution_table} d
          WHERE d.geom && b.bbox
            AND ST_Intersects(d.geom, b.bbox)
            AND {hc_capacity}
        )"""
        hc_match = f"""EXISTS (
          SELECT 1
          FROM {distribution_table} d
          WHERE d.geom && ST_Expand(p.geom, :hc_buf_deg)
            AND ST_DWithin(p.geom, d.geom, :hc_buf_deg)
            AND {hc_capacity}
        )"""

    return text(
        f"""
        WITH boundary_geom AS (
          SELECT ST_SetSRID(ST_GeomFromGeoJSON(CAST(:boundary AS text)), 4326) AS bbox
        ),
        coverage AS (
          SELECT
            {tx_coverage} AS tx_has_data,
            {ss_coverage} AS ss_has_data,
            {hc_coverage} AS hc_has_data
          FROM boundary_geom b
        ),
        -- Materialize only compact booleans so each spatial EXISTS probe runs
        -- once per parcel even though later audit stages reuse the result.
        parcel_matches AS MATERIALIZED (
          SELECT
            (:min_acres IS NULL OR p.acres >= :min_acres)
              AND (:max_acres IS NULL OR p.acres <= :max_acres) AS acreage_match,
            {tx_match} AS tx_match,
            {ss_match} AS ss_match,
            {hc_match} AS hc_match
          FROM {parcels_table} p, boundary_geom b
          WHERE p.geom && b.bbox
            AND ST_Intersects(p.geom, b.bbox)
        )
        SELECT
          count(*)::bigint AS initial_count,
          count(*) FILTER (WHERE pm.acreage_match)::bigint AS acreage_count,
          count(*) FILTER (
            WHERE pm.acreage_match
              AND (NOT c.tx_has_data OR pm.tx_match)
          )::bigint AS tx_count,
          count(*) FILTER (
            WHERE pm.acreage_match
              AND (NOT c.tx_has_data OR pm.tx_match)
              AND (NOT c.ss_has_data OR pm.ss_match)
          )::bigint AS ss_count,
          count(*) FILTER (
            WHERE pm.acreage_match
              AND (NOT c.tx_has_data OR pm.tx_match)
              AND (NOT c.ss_has_data OR pm.ss_match)
              AND (NOT c.hc_has_data OR pm.hc_match)
          )::bigint AS hc_count,
          (SELECT tx_has_data FROM coverage) AS tx_has_data,
          (SELECT ss_has_data FROM coverage) AS ss_has_data,
          (SELECT hc_has_data FROM coverage) AS hc_has_data
        FROM parcel_matches pm
        CROSS JOIN coverage c
        """
    )


def _compute_filter_audit(
    session,
    boundary_json: str,
    min_acres: Optional[float],
    max_acres: Optional[float],
    tx_enabled: bool,
    tx_buf_m: float,
    tx_min_kv: float,
    tx_max_kv: float,
    ss_enabled: bool,
    ss_buf_m: float,
    ss_min_kv: float,
    ss_max_kv: float,
    hc_enabled: bool,
    hc_buf_m: float,
    hc_min_kw: float,
    hc_max_kw: float,
    country_code: str = "US",
) -> Dict[str, Any]:
    """Compute all filter-audit counts with one index-backed SQL statement."""
    tx_active = tx_enabled and tx_buf_m > 0
    ss_active = ss_enabled and ss_buf_m > 0
    hc_active = hc_enabled and hc_buf_m > 0
    sql = _build_filter_audit_sql(
        _resolve_parcel_search_tables(country_code),
        tx_active=tx_active,
        ss_active=ss_active,
        hc_active=hc_active,
    )
    params = {
        "boundary": boundary_json,
        "min_acres": min_acres,
        "max_acres": max_acres,
        "tx_buf_deg": tx_buf_m / METERS_PER_DEGREE,
        "tx_min_kv": tx_min_kv,
        "tx_max_kv": tx_max_kv,
        "ss_buf_deg": ss_buf_m / METERS_PER_DEGREE,
        "ss_min_kv": ss_min_kv,
        "ss_max_kv": ss_max_kv,
        "hc_buf_deg": hc_buf_m / METERS_PER_DEGREE,
        "hc_min_kw": hc_min_kw,
        "hc_max_kw": hc_max_kw,
    }
    row = session.execute(sql, params).mappings().one()

    initial_count = int(row["initial_count"])
    acreage_count = int(row["acreage_count"])
    stage_definitions = [
        {
            "key": "acreage",
            "label": "Acreage",
            "active": min_acres is not None or max_acres is not None,
            "has_data": True,
            "count": acreage_count,
            "reason": None,
            "metrics": {"minAcres": min_acres, "maxAcres": max_acres},
        },
        {
            "key": "transmission",
            "label": "Transmission Lines",
            "active": tx_active,
            "has_data": bool(row["tx_has_data"]),
            "count": int(row["tx_count"]),
            "reason": "No transmission line data in EPSA for this county - filter not applied",
            "metrics": {
                "bufferMiles": tx_buf_m / 1609.34,
                "minKv": tx_min_kv,
                "maxKv": tx_max_kv,
            },
        },
        {
            "key": "substation",
            "label": "Substations",
            "active": ss_active,
            "has_data": bool(row["ss_has_data"]),
            "count": int(row["ss_count"]),
            "reason": "No substation data in EPSA for this county - filter not applied",
            "metrics": {
                "bufferMiles": ss_buf_m / 1609.34,
                "minKv": ss_min_kv,
                "maxKv": ss_max_kv,
            },
        },
        {
            "key": "hosting_capacity",
            "label": "Hosting Capacity",
            "active": hc_active,
            "has_data": bool(row["hc_has_data"]),
            "count": int(row["hc_count"]),
            "reason": "No distribution line data in EPSA for this county - filter not applied",
            "metrics": {
                "bufferMiles": hc_buf_m / 1609.34,
                "minKw": hc_min_kw,
                "maxKw": hc_max_kw,
            },
        },
    ]

    current_count = initial_count
    stopped = False
    steps = []
    for stage in stage_definitions:
        if stopped:
            status = "stopped"
            after_count = current_count
            reason = "No parcels remaining"
            metrics = None
        elif not stage["active"]:
            status = "skipped"
            after_count = current_count
            reason = "Filter not enabled"
            metrics = None
        elif not stage["has_data"]:
            status = "skipped"
            after_count = current_count
            reason = stage["reason"]
            metrics = stage["metrics"]
        else:
            status = "applied"
            after_count = stage["count"]
            reason = None
            metrics = stage["metrics"]

        steps.append(
            {
                "key": stage["key"],
                "label": stage["label"],
                "status": status,
                "beforeCount": current_count,
                "afterCount": after_count,
                "removedCount": current_count - after_count,
                "reason": reason,
                "metrics": metrics,
            }
        )
        current_count = after_count
        stopped = current_count == 0

    return {
        "initialCount": initial_count,
        "finalCount": current_count,
        "steps": steps,
    }


def _verify_parcel_search_job_access(meta: Dict[str, Any], current_user) -> None:
    if meta.get("user_id") != str(current_user.userId):
        raise HTTPException(status_code=403, detail="Access denied")


def _run_parcel_search_filter_task(
    job_id: str,
    *,
    boundary_json: str,
    country_code: str,
    parsed: Dict[str, Any],
) -> None:
    """Background task: incremental audit in parallel, then staged filter into Redis pages."""
    tables = _resolve_parcel_search_tables(country_code)
    start_job_timing(job_id)
    parcel_search_job_service.update_meta(
        job_id,
        hc_active=parsed["hc_active"],
        hc_enrich_params=parsed["sql_params"] if parsed["hc_active"] else None,
    )

    audit_thread = threading.Thread(
        target=run_incremental_filter_audit,
        kwargs={
            "job_id": job_id,
            "boundary_json": boundary_json,
            "min_acres": parsed["min_acres"],
            "max_acres": parsed["max_acres"],
            "tx_enabled": parsed["tx_enabled"],
            "tx_buf_m": parsed["tx_buf_m"],
            "tx_min_kv": parsed["tx_min_kv"],
            "tx_max_kv": parsed["tx_max_kv"],
            "ss_enabled": parsed["ss_enabled"],
            "ss_buf_m": parsed["ss_buf_m"],
            "ss_min_kv": parsed["ss_min_kv"],
            "ss_max_kv": parsed["ss_max_kv"],
            "hc_enabled": parsed["hc_enabled"],
            "hc_buf_m": parsed["hc_buf_m"],
            "hc_min_kw": parsed["hc_min_kw"],
            "hc_max_kw": parsed["hc_max_kw"],
            "country_code": country_code,
        },
        daemon=True,
        name=f"parcel-search-audit-{job_id[:8]}",
    )
    audit_thread.start()

    run_filter_job(
        job_id,
        boundary_json=boundary_json,
        tables=tables,
        params=parsed["sql_params"],
        tx_active=parsed["tx_active"],
        ss_active=parsed["ss_active"],
        hc_active=parsed["hc_active"],
        filter_summary=None,
    )


@router.post("/parcel-search/jobs")
async def create_parcel_search_job(
    request: ParcelSearchJobRequest,
    background_tasks: BackgroundTasks,
    current_user=Depends(get_current_user),
):
    """Register a parcel search job; filter runs once in background; stream via SSE."""
    try:
        require_redis()
    except RuntimeError:
        raise HTTPException(
            status_code=503,
            detail="Parcel search jobs require Redis. Configure REDIS_HOST and try again.",
        ) from None

    user_id = str(current_user.userId)
    state = (request.state or "").strip()
    county = (request.county or "").strip()
    filters_hash = compute_filters_hash(request.filters or {}, request.boundary)
    parsed = _parse_parcel_search_filters(request.filters)

    reusable = parcel_search_job_service.find_reusable_job(
        user_id, state, county, filters_hash
    )
    if reusable:
        meta = parcel_search_job_service.get_meta(reusable)
        if meta and meta.get("status") in (
            JOB_STATUS_FILTERING,
            JOB_STATUS_STREAMING,
            JOB_STATUS_COMPLETE,
        ):
            parcel_search_job_service.refresh_ttl(
                reusable, state, county, filters_hash, user_id
            )
            return {"job_id": reusable, "reused": True}

    job_id = parcel_search_job_service.create_job(
        user_id=user_id,
        state=state,
        county=county,
        filters_hash=filters_hash,
        country_code=request.country_code or "US",
    )
    boundary_json = json.dumps(request.boundary)
    background_tasks.add_task(
        _run_parcel_search_filter_task,
        job_id,
        boundary_json=boundary_json,
        country_code=request.country_code or "US",
        parsed=parsed,
    )
    return {"job_id": job_id, "reused": False}


@router.get("/parcel-search/jobs/{job_id}/status")
async def get_parcel_search_job_status(
    job_id: str,
    current_user=Depends(get_current_user),
):
    """Poll fallback for parcel search job progress."""
    meta = parcel_search_job_service.get_meta(job_id)
    if not meta:
        raise HTTPException(status_code=404, detail="Job not found")
    _verify_parcel_search_job_access(meta, current_user)
    return {
        "job_id": job_id,
        "status": meta.get("status"),
        "total_count": meta.get("total_count", 0),
        "pages_total": meta.get("pages_total", 0),
        "pages_written": meta.get("pages_written", 0),
        "filter_summary": meta.get("filter_summary"),
        "error": meta.get("error"),
        "created_at": meta.get("created_at"),
    }


@router.get("/parcel-search/jobs/{job_id}/stream")
async def stream_parcel_search_job(
    job_id: str,
    current_user=Depends(get_current_user),
):
    """SSE stream of GeoJSON batches after one-shot filter job completes."""
    meta = parcel_search_job_service.get_meta(job_id)
    if not meta:
        raise HTTPException(status_code=404, detail="Job not found")
    _verify_parcel_search_job_access(meta, current_user)

    country_code = meta.get("country_code") or "US"
    tables = _resolve_parcel_search_tables(country_code)

    async def event_generator():
        async for line in stream_job_events(job_id, tables=tables, country_code=country_code):
            yield line

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.delete("/parcel-search/jobs/{job_id}")
async def cancel_parcel_search_job(
    job_id: str,
    current_user=Depends(get_current_user),
):
    """Cancel job and remove Redis keys."""
    meta = parcel_search_job_service.get_meta(job_id)
    if not meta:
        raise HTTPException(status_code=404, detail="Job not found")
    _verify_parcel_search_job_access(meta, current_user)
    lk = None
    if meta.get("filters_hash") and meta.get("state") is not None:
        from app.services.parcel_search_job_service import lookup_key

        lk = lookup_key(
            str(meta.get("user_id")),
            meta.get("state") or "",
            meta.get("county") or "",
            meta.get("filters_hash"),
        )
    parcel_search_job_service.delete_job(job_id, lookup=lk)
    return {"job_id": job_id, "cancelled": True}


@router.post("/search-parcels-geojson")
async def search_parcels_geojson(request: SearchParcelsGeoJSONRequest, current_user=Depends(get_current_user)):
    """
    Return parcels intersecting the given boundary (e.g. county polygon) as a
    single GeoJSON FeatureCollection. Uses same filter logic as legacy tile
    endpoint (acreage, transmission, substation, hosting capacity).
    """
    f = request.filters or {}
    min_acres_v = _to_float(f.get("minAcres"))
    max_acres_v = _to_float(f.get("maxAcres"))
    if min_acres_v is not None and min_acres_v < 0:
        min_acres_v = 0
    if max_acres_v is not None and max_acres_v < 0:
        max_acres_v = None
    if min_acres_v is not None and max_acres_v is not None and min_acres_v > max_acres_v:
        min_acres_v, max_acres_v = max_acres_v, min_acres_v

    tx_buf_miles_v = _to_float(f.get("txBuf")) or 0.0
    ss_buf_miles_v = _to_float(f.get("ssBuf")) or 0.0
    tx_min_kv_v = _to_float(f.get("txMinKv"))
    tx_max_kv_v = _to_float(f.get("txMaxKv"))
    ss_min_kv_v = _to_float(f.get("ssMinKv"))
    ss_max_kv_v = _to_float(f.get("ssMaxKv"))
    if tx_min_kv_v is None:
        tx_min_kv_v = 0.0
    if tx_max_kv_v is None:
        tx_max_kv_v = 10000.0
    if tx_min_kv_v > tx_max_kv_v:
        tx_min_kv_v, tx_max_kv_v = tx_max_kv_v, tx_min_kv_v
    if ss_min_kv_v is None:
        ss_min_kv_v = 0.0
    if ss_max_kv_v is None:
        ss_max_kv_v = 10000.0
    if ss_min_kv_v > ss_max_kv_v:
        ss_min_kv_v, ss_max_kv_v = ss_max_kv_v, ss_min_kv_v

    hc_buf_miles_v = _to_float(f.get("hcBuf")) or 0.0
    hc_min_kw_v = _to_float(f.get("hcMinKw"))
    hc_max_kw_v = _to_float(f.get("hcMaxKw"))
    if hc_min_kw_v is None:
        hc_min_kw_v = 0.0
    if hc_max_kw_v is None:
        hc_max_kw_v = 100000000.0
    if hc_min_kw_v > hc_max_kw_v:
        hc_min_kw_v, hc_max_kw_v = hc_max_kw_v, hc_min_kw_v

    tx_enabled = bool(f.get("txEnabled"))
    ss_enabled = bool(f.get("ssEnabled"))
    hc_enabled = bool(f.get("hcEnabled"))

    tx_buf_m = tx_buf_miles_v * 1609.34
    ss_buf_m = ss_buf_miles_v * 1609.34
    hc_buf_m = hc_buf_miles_v * 1609.34

    boundary_json = json.dumps(request.boundary)
    country_code = getattr(request, "country_code", None) or "US"
    tables = _resolve_parcel_search_tables(country_code)

    # Build the production query from active filters so PostgreSQL can use the
    # base-table GIST indexes directly.
    tx_active = tx_enabled and tx_buf_m > 0
    ss_active = ss_enabled and ss_buf_m > 0
    hc_active = hc_enabled and hc_buf_m > 0
    sql = _build_parcel_search_sql(
        tables,
        tx_active=tx_active,
        ss_active=ss_active,
        hc_active=hc_active,
        include_total_count=request.offset == 0,
    )

    params = {
        "boundary": boundary_json,
        "min_acres": min_acres_v,
        "max_acres": max_acres_v,
        "tx_min_kv": tx_min_kv_v,
        "tx_max_kv": tx_max_kv_v,
        "ss_min_kv": ss_min_kv_v,
        "ss_max_kv": ss_max_kv_v,
        "hc_min_kw": hc_min_kw_v,
        "hc_max_kw": hc_max_kw_v,
        "tx_buf_deg": tx_buf_m / METERS_PER_DEGREE,
        "ss_buf_deg": ss_buf_m / METERS_PER_DEGREE,
        "hc_buf_deg": hc_buf_m / METERS_PER_DEGREE,
        "limit": request.limit,
        "offset": request.offset,
    }

    total_count = None
    filter_summary = None

    def execute_search():
        audit_summary = None
        with database_service.get_connection_with_retry() as session:
            session.execute(
                text(f"SET LOCAL statement_timeout = {PARCEL_SEARCH_STATEMENT_TIMEOUT_MS}")
            )

            main_started = time.perf_counter()
            search_result = session.execute(sql, params).fetchone()
            logger.info(
                "Parcel search main query completed in %.1f ms",
                (time.perf_counter() - main_started) * 1000,
            )

            if request.offset == 0 and request.include_filter_audit:
                audit_started = time.perf_counter()
                try:
                    audit_summary = _compute_filter_audit(
                        session=session,
                        boundary_json=boundary_json,
                        min_acres=min_acres_v,
                        max_acres=max_acres_v,
                        tx_enabled=tx_enabled,
                        tx_buf_m=tx_buf_m,
                        tx_min_kv=tx_min_kv_v,
                        tx_max_kv=tx_max_kv_v,
                        ss_enabled=ss_enabled,
                        ss_buf_m=ss_buf_m,
                        ss_min_kv=ss_min_kv_v,
                        ss_max_kv=ss_max_kv_v,
                        hc_enabled=hc_enabled,
                        hc_buf_m=hc_buf_m,
                        hc_min_kw=hc_min_kw_v,
                        hc_max_kw=hc_max_kw_v,
                        country_code=country_code,
                    )
                    logger.info(
                        "Parcel search filter audit completed in %.1f ms",
                        (time.perf_counter() - audit_started) * 1000,
                    )
                except Exception as audit_err:
                    logger.warning(
                        "Error computing filter audit after %.1f ms: %s",
                        (time.perf_counter() - audit_started) * 1000,
                        audit_err,
                    )
        return search_result, audit_summary

    try:
        result, filter_summary = await run_in_threadpool(execute_search)
                    
        row = result[0] if result and result[0] is not None else None
        if row is None:
            geojson = {"type": "FeatureCollection", "features": [], "batch_count": 0}
        else:
            geojson = row
            # Ensure batch_count present for progressive loading (frontend knows when to stop)
            if "batch_count" not in geojson and "features" in geojson:
                geojson["batch_count"] = len(geojson["features"])
        if request.offset == 0:
            total_count = int(geojson.pop("total_count", 0) or 0)
        else:
            geojson.pop("total_count", None)
        if total_count is not None:
            geojson["metadata"] = {
                "total_count": min(total_count, 50000),  # cap for display
                "batch_size": request.limit,
            }
        if filter_summary is not None:
            geojson["filter_summary"] = filter_summary
    except DBAPIError as e:
        if getattr(e.orig, "pgcode", None) == "57014":
            logger.warning("Parcel search exceeded database statement timeout")
            raise HTTPException(
                status_code=504,
                detail="Parcel search timed out. Try a smaller area or narrower filters.",
            ) from e
        logger.exception("Database error in search_parcels_geojson")
        raise HTTPException(status_code=500, detail="Parcel search failed.") from e
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error in search_parcels_geojson: {e}")
        raise HTTPException(status_code=500, detail="Parcel search failed.") from e

    return geojson


class ParcelBuildableAnalysisRequest(BaseModel):
    parcel_objectids: List[int]  # List of objectids to fetch from us_parcels table
    polygon: Dict[str, Any]
    # Optional analysis options to control which constraints are applied
    options: Dict[str, Any] | None = None


def analyze_parcel_constraints_bulk(
    parcel_geometries: List[Dict[str, Any]],
    building_setback: float = 10.0,
    road_setback: float = 10.0,
    options: Dict[str, Any] | None = None,
    country_code: str = "US",
) -> List[Dict[str, Any]]:
    """
    Analyze buildable areas for multiple parcels by clipping actual constraints.
    This function is optimized for bulk processing of individual parcels.
    
    Args:
        parcel_geometries: List of parcel geometries with properties
        building_setback: Setback distance from buildings in feet
        road_setback: Setback distance from roads in feet
    
    Returns:
        List of results with buildable area calculations
    """
    from shapely.geometry import shape, Point
    from shapely.ops import unary_union
    from shapely.validation import make_valid
    import geopandas as gpd
    from sqlalchemy import text
    from app.api.v1.processed_aoi import clip_raster_to_polygons
    from app.core.database import get_db
    
    results = []
    
    try:
        # Get database connection
        db = next(get_db())
        wetland_table = section_data_source_resolver.get_table_sync(
            country_code, "constraint_map_analysis", "wetland"
        )
        floodland_table = section_data_source_resolver.get_table_sync(
            country_code, "constraint_map_analysis", "floodland"
        )
        buildings_table = section_data_source_resolver.get_table_sync(
            country_code, "constraint_map_analysis", "buildings"
        )
        roads_table = section_data_source_resolver.get_table_sync(
            country_code, "constraint_map_analysis", "roads"
        )
        tree_canopy_table = section_data_source_resolver.get_table_sync(
            country_code, "constraint_map_analysis", "tree_canopy"
        )
        transmission_table = section_data_source_resolver.get_table_sync(
            country_code, "constraint_map_analysis", "transmission_lines"
        )
        
        # Process parcels in batches for efficiency
        batch_size = 50
        for i in range(0, len(parcel_geometries), batch_size):
            batch = parcel_geometries[i:i + batch_size]
            
            for parcel_data in batch:
                try:
                    parcel_geom = parcel_data.get('geometry')
                    parcel_props = parcel_data.get('properties', {})
                    parcel_id = parcel_data.get('id', 'unknown')
                    
                    if not parcel_geom:
                        continue
                    
                    # Convert to Shapely geometry
                    parcel_shape = shape(parcel_geom)
                    if not parcel_shape.is_valid:
                        parcel_shape = make_valid(parcel_shape)
                    
                    if parcel_shape.is_empty:
                        continue
                    
                    # Calculate total parcel area
                    parcel_gdf = gpd.GeoDataFrame([{'geometry': parcel_shape}], crs='EPSG:4326')
                    parcel_gdf = parcel_gdf.to_crs('EPSG:5070')  # Albers Equal Area
                    total_parcel_acres = parcel_gdf.geometry.area.iloc[0] * 0.000247105
                    
                    # Start with full parcel as buildable
                    buildable_geom = parcel_shape
                    
                    # Merge options and toggles
                    opts = options or {}
                    exclude_wetlands: bool = bool(opts.get("excludeWetlands", True))
                    exclude_floodlands: bool = bool(opts.get("excludeFloodlands", True))
                    exclude_buildings: bool = bool(opts.get("excludeBuildings", True))
                    exclude_roads: bool = bool(opts.get("excludeRoads", True))
                    exclude_tree_canopy: bool = bool(opts.get("excludeTreeCanopy", True))
                    exclude_transmission: bool = bool(opts.get("excludeTransmission", False))
                    slope_cfg = opts.get("slopeExclusion") or {}
                    slope_enabled: bool = bool(slope_cfg.get("enabled", False))
                    slope_threshold: float = float(slope_cfg.get("thresholdPercent", 0))

                    # Convert setbacks from feet to degrees (approximate)
                    # 1 degree â‰ˆ 69 miles â‰ˆ 364,320 feet
                    building_setback_deg = (float(opts.get("buildingSetbackFt", building_setback)) / 364320.0) if exclude_buildings else 0.0
                    road_setback_deg = (float(opts.get("roadSetbackFt", road_setback)) / 364320.0) if exclude_roads else 0.0
                    
                    # 1. Clip wetlands (federal and state)
                    try:
                        # Query wetlands that intersect with parcel
                        wetland_query = text(f"""
                            SELECT ST_AsGeoJSON(wkb_geometry) as geom
                            FROM {wetland_table} 
                            WHERE ST_Intersects(wkb_geometry, ST_GeomFromText(:wkt, 4326))
                        """)
                        
                        result = db.execute(wetland_query, {"wkt": parcel_shape.wkt})
                        wetland_geoms = []
                        for row in result:
                            try:
                                wetland_geom = shape(row.geom)
                                if wetland_geom.is_valid and not wetland_geom.is_empty:
                                    wetland_geoms.append(wetland_geom)
                            except:
                                continue
                        
                        # Remove wetlands from buildable area
                        if exclude_wetlands and wetland_geoms:
                            wetland_union = unary_union(wetland_geoms)
                            if wetland_union.is_valid and not wetland_union.is_empty:
                                buildable_geom = buildable_geom.difference(wetland_union)
                    except Exception as e:
                        logger.warning(f"Error processing wetlands for parcel {parcel_id}: {e}")
                        # Rollback the transaction to prevent cascade failures
                        db.rollback()
                    
                    # 2. Clip flood zones (FEMA)
                    try:
                        flood_query = text(f"""
                            SELECT ST_AsGeoJSON(geom) as geom
                            FROM {floodland_table} 
                            WHERE ST_Intersects(geom, ST_GeomFromText(:wkt, 4326))
                            AND {excluded_flood_zone_sql('fld_zone')}
                        """)
                        
                        result = db.execute(flood_query, {"wkt": parcel_shape.wkt})
                        flood_geoms = []
                        for row in result:
                            try:
                                flood_geom = shape(row.geom)
                                if flood_geom.is_valid and not flood_geom.is_empty:
                                    flood_geoms.append(flood_geom)
                            except:
                                continue
                        
                        # Remove flood zones from buildable area
                        if exclude_floodlands and flood_geoms:
                            flood_union = unary_union(flood_geoms)
                            if flood_union.is_valid and not flood_union.is_empty:
                                buildable_geom = buildable_geom.difference(flood_union)
                    except Exception as e:
                        logger.warning(f"Error processing flood zones for parcel {parcel_id}: {e}")
                        # Rollback the transaction to prevent cascade failures
                        db.rollback()
                    
                    # 3. Clip buildings with setback
                    try:
                        building_query = text(f"""
                            SELECT ST_AsGeoJSON(ST_Buffer(ST_Transform(geom, 4326), :buffer)) as geom
                            FROM {buildings_table} 
                            WHERE ST_Intersects(ST_Transform(geom, 4326), ST_GeomFromText(:wkt, 4326))
                        """)
                        
                        result = db.execute(building_query, {
                            "wkt": parcel_shape.wkt,
                            "buffer": building_setback_deg
                        })
                        building_geoms = []
                        for row in result:
                            try:
                                building_geom = shape(row.geom)
                                if building_geom.is_valid and not building_geom.is_empty:
                                    building_geoms.append(building_geom)
                            except:
                                continue
                        
                        # Remove building setbacks from buildable area
                        if exclude_buildings and building_geoms:
                            building_union = unary_union(building_geoms)
                            if building_union.is_valid and not building_union.is_empty:
                                buildable_geom = buildable_geom.difference(building_union)
                    except Exception as e:
                        logger.warning(f"Error processing buildings for parcel {parcel_id}: {e}")
                        # Rollback the transaction to prevent cascade failures
                        db.rollback()
                    
                    # 4. Clip roads with setback
                    try:
                        road_query = text(f"""
                            SELECT ST_AsGeoJSON(ST_Buffer(ST_Transform(geom, 4326), :buffer)) as geom
                            FROM {roads_table} 
                            WHERE ST_Intersects(ST_Transform(geom, 4326), ST_GeomFromText(:wkt, 4326))
                        """)
                        
                        result = db.execute(road_query, {
                            "wkt": parcel_shape.wkt,
                            "buffer": road_setback_deg
                        })
                        road_geoms = []
                        for row in result:
                            try:
                                road_geom = shape(row.geom)
                                if road_geom.is_valid and not road_geom.is_empty:
                                    road_geoms.append(road_geom)
                            except:
                                continue
                        
                        # Remove road setbacks from buildable area
                        if exclude_roads and road_geoms:
                            road_union = unary_union(road_geoms)
                            if road_union.is_valid and not road_union.is_empty:
                                buildable_geom = buildable_geom.difference(road_union)
                    except Exception as e:
                        logger.warning(f"Error processing roads for parcel {parcel_id}: {e}")
                        # Rollback the transaction to prevent cascade failures
                        db.rollback()
                    
                    # 5. Clip tree canopy (if available)
                    try:
                        tree_query = text(f"""
                            SELECT ST_AsGeoJSON(ST_Transform(geom, 4326)) as geom
                            FROM {tree_canopy_table} 
                            WHERE ST_Intersects(ST_Transform(geom, 4326), ST_GeomFromText(:wkt, 4326))
                        """)
                        
                        result = db.execute(tree_query, {"wkt": parcel_shape.wkt})
                        tree_geoms = []
                        for row in result:
                            try:
                                tree_geom = shape(row.geom)
                                if tree_geom.is_valid and not tree_geom.is_empty:
                                    tree_geoms.append(tree_geom)
                            except:
                                continue
                        
                        # Remove tree canopy from buildable area
                        if exclude_tree_canopy and tree_geoms:
                            tree_union = unary_union(tree_geoms)
                            if tree_union.is_valid and not tree_union.is_empty:
                                # Apply optional canopy setback distance
                                canopy_setback_ft = float(opts.get("treeCanopySetbackFt", 0) or 0)
                                if canopy_setback_ft > 0:
                                    canopy_buf_deg = (canopy_setback_ft / 364320.0)
                                    tree_union = tree_union.buffer(canopy_buf_deg)
                                buildable_geom = buildable_geom.difference(tree_union)
                    except Exception as e:
                        logger.warning(f"Error processing tree canopy for parcel {parcel_id}: {e}")
                        # Rollback the transaction to prevent cascade failures
                        db.rollback()

                    # 5b. Transmission lines with optional setback
                    try:
                        if exclude_transmission:
                            trans_query = text(f"""
                                SELECT ST_AsGeoJSON(ST_Buffer(ST_Transform(geom, 4326), :buffer)) as geom
                                FROM {transmission_table} 
                                WHERE ST_Intersects(ST_Transform(geom, 4326), ST_GeomFromText(:wkt, 4326))
                            """)
                            trans_setback_ft = float(opts.get("transmissionSetbackFt", 100) or 0)
                            trans_buf_deg = (trans_setback_ft / 364320.0)
                            result = db.execute(trans_query, {"wkt": parcel_shape.wkt, "buffer": trans_buf_deg})
                            trans_geoms = []
                            for row in result:
                                try:
                                    tg = shape(row.geom)
                                    if tg.is_valid and not tg.is_empty:
                                        trans_geoms.append(tg)
                                except:
                                    continue
                            if trans_geoms:
                                trans_union = unary_union(trans_geoms)
                                if trans_union.is_valid and not trans_union.is_empty:
                                    buildable_geom = buildable_geom.difference(trans_union)
                    except Exception as e:
                        logger.warning(f"Error processing transmission for parcel {parcel_id}: {e}")
                        # Rollback the transaction to prevent cascade failures
                        db.rollback()

                    # 6. Slope exclusion if enabled
                    try:
                        if slope_enabled and slope_threshold > 0:
                            # Get slope polygons for this parcel and build exclusion mask based on threshold
                            gdf_lt10, gdf_10_15, gdf_gt15 = clip_raster_to_polygons(parcel_shape, geom_crs="EPSG:4326")
                            to_union = []
                            if slope_threshold <= 10:
                                # exclude >= 10% -> union 10-15 and >15
                                if not gdf_10_15.empty and gdf_10_15.geometry.notnull().any():
                                    to_union.append(unary_union([g for g in gdf_10_15.geometry.dropna()]))
                                if not gdf_gt15.empty and gdf_gt15.geometry.notnull().any():
                                    to_union.append(unary_union([g for g in gdf_gt15.geometry.dropna()]))
                            elif slope_threshold <= 15:
                                # exclude >15% only
                                if not gdf_gt15.empty and gdf_gt15.geometry.notnull().any():
                                    to_union.append(unary_union([g for g in gdf_gt15.geometry.dropna()]))

                            if to_union:
                                slope_union = unary_union(to_union)
                                if slope_union and slope_union.is_valid and not slope_union.is_empty:
                                    buildable_geom = buildable_geom.difference(slope_union)
                    except Exception as e:
                        logger.warning(f"Error processing slope exclusion for parcel {parcel_id}: {e}")
                    
                    # Calculate final buildable area
                    if buildable_geom.is_valid and not buildable_geom.is_empty:
                        buildable_gdf = gpd.GeoDataFrame([{'geometry': buildable_geom}], crs='EPSG:4326')
                        buildable_gdf = buildable_gdf.to_crs('EPSG:5070')
                        buildable_area_acres = buildable_gdf.geometry.area.iloc[0] * 0.000247105
                        buildable_percentage = buildable_area_acres / total_parcel_acres if total_parcel_acres > 0 else 0
                    else:
                        buildable_area_acres = 0.0
                        buildable_percentage = 0.0
                    
                    # Ensure buildable area doesn't exceed total area
                    buildable_area_acres = min(buildable_area_acres, total_parcel_acres)
                    buildable_percentage = min(buildable_percentage, 1.0)
                    
                    result = {
                        "id": parcel_id,
                        "total_acres": round(total_parcel_acres, 2),
                        "buildable_acres": round(buildable_area_acres, 2),
                        "buildable_percentage": round(buildable_percentage * 100, 1),
                        "geometry": parcel_geom,
                        "properties": parcel_props
                    }
                    
                    results.append(result)
                    logger.info(f"Processed parcel {parcel_id}: {buildable_area_acres:.2f} buildable acres ({buildable_percentage*100:.1f}%) of {total_parcel_acres:.2f} total acres")
                    
                except Exception as e:
                    # Handle both dict and string parcel_data formats
                    parcel_id = parcel_data.get('id', 'unknown') if isinstance(parcel_data, dict) else str(parcel_data)
                    logger.error(f"Error processing parcel {parcel_id}: {e}")
                    continue
        
        db.close()
        return results
        
    except Exception as e:
        logger.error(f"Error in bulk parcel constraint analysis: {e}")
        return []
