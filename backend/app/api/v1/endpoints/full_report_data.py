from fastapi import APIRouter, HTTPException, Depends
from typing import Dict, Any, List, Optional, Tuple
from pydantic import BaseModel
import asyncio
import contextvars
import uuid
import json
import time
import logging
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor
from fastapi.responses import StreamingResponse, JSONResponse
from app.api.v1.endpoints import executive_summary, geoprocessing, parcel_analysis, weather, environmental, soil_analysis, zoning, zoning_details, county_sentiment, fema_nri, permitting
from app.api.v1.bess_static import (
    technology_overview as bess_technology_overview_text,
    safety_requirements as bess_safety_requirements_text,
)
from app.core.database import get_db
from app.core.auth import get_current_user
from app.api.dependencies import check_superadmin
from app.core.subscription_auth import check_subscription_or_basic
from sqlalchemy.orm import Session
from shapely.geometry import shape
from shapely.ops import unary_union
from app.services.project_types import normalize_components, project_types
from app.services.fb_db_service import DatabaseService
from app.services.storage_access import require_project_access
from app.services.cache_service import cache_service
from google.cloud import firestore
from app.api.v1.endpoints.iso_timeline_procedure import ISOTimelineRequest, get_iso_procedure_timeline

# Set up logging
logger = logging.getLogger(__name__)

router = APIRouter()
# v5: DDR dataset tabs on real schemas, FAA tool verdict, quality of life, wind RC, hybrids.
FULL_REPORT_CACHE_SCHEMA_VERSION = "v6_water_availability_ai_text"

class FullReportRequest(BaseModel):
    project_id: str
    request_id: str | None = None
    force_refresh: bool = False
    seed_urls: list[str] | None = None
    selected_sections: list[str] | None = None  # Frontend ids e.g. executive-summary; when set, only these sections are generated
    # Who the report is for; only attributes AI usage (epsa_ai_usage) when no current_user is passed (worker jobs).
    user_id: str | None = None
    organization_id: str | None = None

def serialize_response(obj):
    """Helper function to serialize response objects"""
    if hasattr(obj, 'dict'):
        return obj.dict()
    elif hasattr(obj, 'model_dump'):
        return obj.model_dump()
    elif isinstance(obj, (list, tuple)):
        return [serialize_response(item) for item in obj]
    elif isinstance(obj, dict):
        return {k: serialize_response(v) for k, v in obj.items()}
    return obj

def generate_cache_key(project_id: str, state_code: str, geojson_hash: str, project_types_key: str = "") -> str:
    """Generate a cache key for the full report data (project types: a hybrid change yields new sections)."""
    parts = ["full_report", FULL_REPORT_CACHE_SCHEMA_VERSION, project_id, state_code, geojson_hash]
    if project_types_key:
        parts.append(project_types_key)
    return cache_service.generate_key(*parts)

def generate_geojson_hash(geojson: Dict[str, Any]) -> str:
    """Generate a hash of the geojson for cache key generation"""
    import hashlib
    # Sort the geojson to ensure consistent hashing
    sorted_geojson = json.dumps(geojson, sort_keys=True, separators=(',', ':'))
    return hashlib.md5(sorted_geojson.encode()).hexdigest()

async def get_constraint_map_hash(project_id: str) -> str:
    """Get a hash of the current constraint map data to detect changes"""
    try:
        project_data = await DatabaseService.get_document("projects", project_id)
        if not project_data:
            return "no_project"
        
        constraint_map = project_data.get("constraintMap", {})
        if not constraint_map:
            return "no_constraint_map"
        
        # Create a hash of the constraint map data
        import hashlib
        constraint_data = json.dumps(constraint_map, sort_keys=True, separators=(',', ':'))
        return hashlib.md5(constraint_data.encode()).hexdigest()
    except Exception as e:
        logger.warning(f"Error getting constraint map hash: {str(e)}")
        return "error"

async def get_bess_layout_hash(project_id: str) -> str:
    """
    Get a hash of the current normalized BESS layout payload cached by /bess/layout.
    Returns a stable string when no layout exists.
    """
    try:
        from app.services.bess_layout_store import load_layout

        layout = load_layout(project_id)
        if not layout:
            return "no_bess_layout"
        import hashlib
        payload = json.dumps(layout, sort_keys=True, separators=(',', ':'))
        return hashlib.md5(payload.encode()).hexdigest()
    except Exception as e:
        logger.warning(f"Error getting BESS layout hash: {str(e)}")
        return "error"

async def check_cache_validity(project_id: str, cached_constraint_hash: str, cached_bess_hash: str | None = None) -> bool:
    """
    Check if cached full-report is still valid by comparing:
      - current constraint map hash
      - current BESS layout hash (when cached value provided)
    Backward compatible: if cached_bess_hash is None (old cache entry), validate only constraints.
    """
    try:
        current_constraint_hash = await get_constraint_map_hash(project_id)
        if cached_bess_hash is None:
            return cached_constraint_hash == current_constraint_hash
        current_bess_hash = await get_bess_layout_hash(project_id)
        return (cached_constraint_hash == current_constraint_hash) and (cached_bess_hash == current_bess_hash)
    except Exception as e:
        logger.warning(f"Error checking cache validity: {str(e)}")
        return False

def _site_ahj(geojson: Dict[str, Any], county_name: Optional[str]) -> Dict[str, Any]:
    """The AHJ containing the site's centre, else the nearest one (as Quality of Life names it)."""
    try:
        center_lon, center_lat = zoning_details.calculate_aoi_center(geojson)
    except Exception as e:
        logger.warning(f"AHJ lookup skipped, no AOI centre: {e}")
        return {}
    return zoning_details.determine_ahj(center_lat, center_lon, county_name)


async def process_combined_zoning_analysis(geojson: Dict[str, Any], county_name: str = None) -> Dict[str, Any]:
    """
    Process both zoning analysis and zoning details in a combined response.
    This ensures both are called together when zoning is selected.
    For multiple AOIs, fetches zone details for each separate AOI.
    """
    try:
        import geojson as geojson_lib
        from shapely.geometry import mapping
        
        # Call zoning analysis first to get AOI info
        zoning_task = zoning.analyze_zoning(zoning.AOIRequest(geojson=geojson))
        zoning_result = await zoning_task
        zoning_analysis_data = serialize_response(zoning_result)
        
        # Detect separate AOIs from the input GeoJSON
        geojson_obj = geojson_lib.loads(geojson_lib.dumps(geojson))
        geometries = []
        
        if isinstance(geojson_obj, geojson_lib.FeatureCollection):
            for feature in geojson_obj.features:
                geom = shape(feature.geometry)
                if not geom.is_valid:
                    geom = geom.buffer(0)
                if not geom.is_empty:
                    geometries.append(geom)
        elif isinstance(geojson_obj, geojson_lib.Feature):
            geom = shape(geojson_obj.geometry)
            if not geom.is_valid:
                geom = geom.buffer(0)
            if not geom.is_empty:
                geometries.append(geom)
        else:
            geom = shape(geojson_obj)
            if not geom.is_valid:
                geom = geom.buffer(0)
            if not geom.is_empty:
                geometries.append(geom)
        
        # Detect separate AOIs
        separate_aois = zoning.detect_separate_aois(geometries)
        
        # Fetch zone details for each separate AOI concurrently
        zoning_details_tasks = []
        for aoi_geoms in separate_aois:
            # Convert AOI geometries back to GeoJSON
            if len(aoi_geoms) == 1:
                aoi_geom = aoi_geoms[0]
            else:
                # Union multiple geometries in the same AOI
                aoi_geom = unary_union(aoi_geoms)
                if not aoi_geom.is_valid:
                    aoi_geom = aoi_geom.buffer(0)
            
            # Convert to GeoJSON format
            aoi_geojson = {
                "type": "FeatureCollection",
                "features": [{
                    "type": "Feature",
                    "geometry": mapping(aoi_geom),
                    "properties": {}
                }]
            }
            
            # Create task for this AOI
            task = zoning_details.get_zoning_details(
                zoning_details.ZoningDetailsRequest(geojson=aoi_geojson, county_name=county_name)
            )
            zoning_details_tasks.append(task)
        
        # Wait for all zone details to complete
        zoning_details_results = await asyncio.gather(*zoning_details_tasks, return_exceptions=True)
        
        # Collect zone resource data from all AOIs
        all_zone_resources = []
        primary_zoning_details = None
        primary_ahj_info = None
        
        for i, result in enumerate(zoning_details_results):
            if isinstance(result, Exception):
                logger.warning(f"Error fetching zone details for AOI {i+1}: {str(result)}")
                continue
            
            zoning_details_data = serialize_response(result)
            zone_info = zoning_details_data.get("zoning_details", {}).get("zoning", {})
            
            # Collect zone resource data if available
            if zone_info and zone_info.get("zone_code"):
                all_zone_resources.append({
                    "zone_code": zone_info.get("zone_code", "-"),
                    "zone_name": zone_info.get("zone_name", "-"),
                    "zone_type": zone_info.get("zone_type", "-"),
                    "zone_sub_type": zone_info.get("zone_sub_type", "-"),
                    "zone_guide": zone_info.get("zone_guide", "-"),
                    "zone_link": zone_info.get("zone_link", "-"),
                })
            
            # Use first successful result as primary (for backward compatibility)
            if primary_zoning_details is None and not isinstance(result, Exception):
                primary_zoning_details = zoning_details_data
                primary_ahj_info = zoning_details_data.get("ahj_info", {})
        
        # If no zone details were fetched, fall back to single call
        if primary_zoning_details is None:
            logger.warning("No zone details fetched for any AOI, falling back to single call")
            zoning_details_result = await zoning_details.get_zoning_details(
                zoning_details.ZoningDetailsRequest(geojson=geojson, county_name=county_name)
            )
            primary_zoning_details = serialize_response(zoning_details_result)
            primary_ahj_info = primary_zoning_details.get("ahj_info", {})
            
            # Also add to zone resources if available
            zone_info = primary_zoning_details.get("zoning_details", {}).get("zoning", {})
            if zone_info and zone_info.get("zone_code"):
                all_zone_resources.append({
                    "zone_code": zone_info.get("zone_code", "-"),
                    "zone_name": zone_info.get("zone_name", "-"),
                    "zone_type": zone_info.get("zone_type", "-"),
                    "zone_sub_type": zone_info.get("zone_sub_type", "-"),
                    "zone_guide": zone_info.get("zone_guide", "-"),
                    "zone_link": zone_info.get("zone_link", "-"),
                })
        
        # Merge the data structures to provide both old and new format compatibility
        return {
            # New enhanced structure (primary)
            "zoning_details": primary_zoning_details.get("zoning_details", {}),
            "analysis_summary": primary_zoning_details.get("analysis_summary", ""),
            "ahj_info": primary_ahj_info,
            "center_point": primary_zoning_details.get("center_point", {}),
            "data_quality": primary_zoning_details.get("data_quality", {}),
            # Add all zone resources for multiple AOIs
            "zone_resources": all_zone_resources,
            
            # Legacy structure for backward compatibility
            "zoning_analysis": zoning_analysis_data,
            "geojson": zoning_analysis_data.get("geojson", {"type": "FeatureCollection", "features": []})
        }
        
    except Exception as e:
        logger.error(f"Error in combined zoning analysis: {str(e)}")
        # If one fails, try to return what we can
        try:
            zoning_result = await zoning.analyze_zoning(zoning.AOIRequest(geojson=geojson))
            zoning_analysis_data = serialize_response(zoning_result)
            return {
                # New enhanced structure (with fallback)
                "zoning_details": {},
                "analysis_summary": "Zoning analysis completed but detailed zoning information is not available.",
                # The AHJ does not depend on the zoning provider: name it (or the nearest) regardless.
                "ahj_info": await asyncio.to_thread(_site_ahj, geojson, county_name),
                "center_point": {},
                "data_quality": {"source": "fallback", "confidence": "low"},
                
                # Legacy structure for backward compatibility
                "zoning_analysis": zoning_analysis_data,
                "geojson": zoning_analysis_data.get("geojson", {"type": "FeatureCollection", "features": []}),
                "error": f"Zoning details failed: {str(e)}"
            }
        except Exception as zoning_error:
            logger.error(f"Both zoning analyses failed: {str(zoning_error)}")
            raise zoning_error

# Backend tasks that are not report sections of their own: progress counts them with the section
# they feed (when that section is in the run).
PROGRESS_PARENT_SECTION: Dict[str, str] = {
    'fcc': 'aviation_communication_compliance',
    'fema_nri_analysis': 'meteorology_assessment',
    'bess_safety_requirements': 'bess_technology_overview',
    'ai_report_insights': 'executive_summary',
}


def frontend_to_backend_section(section_id: str) -> str:
    """Report page section id (e.g. 'nearby-water-body') -> backend task key ('waterbodies')."""
    m = {
        'nearby-water-body': 'waterbodies',
        'nearby_water_body': 'waterbodies',
        'technology-overview': 'bess_technology_overview',
        'technology_overview': 'bess_technology_overview',
        'bess-technology-overview': 'bess_technology_overview',
    }
    return m.get(section_id, section_id.replace('-', '_'))


def selected_backend_sections(selected: Optional[List[str]]) -> Optional[set]:
    return {frontend_to_backend_section(s) for s in selected} if selected else None


def progress_section_of(task_name: str, task_names: List[str]) -> str:
    parent = PROGRESS_PARENT_SECTION.get(task_name)
    return parent if parent and parent in task_names else task_name


def progress_sections(task_names: List[str]) -> Dict[str, set]:
    """Report section -> the task names that must finish before it counts as done."""
    sections: Dict[str, set] = {}
    for name in task_names:
        sections.setdefault(progress_section_of(name, task_names), set()).add(name)
    return sections


# DDR dataset tabs inside Environmental Due Diligence, per project type. Water wells are a
# section of their own (water_wells).
ENVIRONMENTAL_DATASET_TABS: Dict[str, tuple] = {
    'state_species_analysis': ('solar', 'bess', 'datacenter'),
    'mining_analysis': ('solar', 'bess', 'datacenter'),
    'oil_gas_wells_analysis': ('solar', 'bess', 'datacenter'),
}


async def _water_wells(project_id: str) -> Dict[str, Any]:
    """Water Wells section: groundwater wells near the site (the block the map tab and PDF read)."""
    return {'water_wells_analysis': await environmental.analyze_water_wells(project_id)}


async def process_environmental_analyses(project_id: str, project_types: Optional[List[str]] = None) -> Dict[str, Any]:
    """Process all environmental analyses concurrently and return combined results"""
    tasks = {
        'wetlands_analysis': environmental.analyze_wetlands(
            environmental.WetlandsAnalysisRequest(project_id=project_id)
        ),
        'federal_wetlands_analysis': environmental.analyze_federal_wetlands(
            environmental.FederalWetlandsAnalysisRequest(project_id=project_id)
        ),
        'state_wetlands_analysis': environmental.analyze_state_wetlands(
            environmental.StateWetlandsAnalysisRequest(project_id=project_id)
        ),
        'fema_analysis': environmental.analyze_fema_flood_zones(
            environmental.FEMAAnalysisRequest(project_id=project_id)
        ),
        'te_species_analysis': environmental.analyze_te_species(
            environmental.TESpeciesAnalysisRequest(project_id=project_id, buffer_miles=5.0)
        ),
        'archaeological_analysis': environmental.analyze_archaeological_sites(
            environmental.ArchaeologicalAnalysisRequest(project_id=project_id, buffer_miles=2.0)
        ),
        'conservation_analysis': environmental.analyze_conservation_easements(
            environmental.ConservationAnalysisRequest(project_id=project_id, buffer_miles=2.0)
        ),
        'land_cover_analysis': environmental.analyze_land_cover(
            environmental.LandCoverAnalysisRequest(project_id=project_id)
        ),
    }
    dataset_tab_analyses = {
        'state_species_analysis': environmental.analyze_state_species,
        'mining_analysis': environmental.analyze_mining,
        'oil_gas_wells_analysis': environmental.analyze_oil_gas_wells,
    }
    for name, analyze in dataset_tab_analyses.items():
        if set(project_types or ['solar']) & set(ENVIRONMENTAL_DATASET_TABS[name]):
            tasks[name] = analyze(project_id)
    
    results = {}
    try:
        completed_tasks = await asyncio.gather(*[task for task in tasks.values()], return_exceptions=True)
        for (name, task), result in zip(tasks.items(), completed_tasks):
            if isinstance(result, Exception):
                results[name] = {'error': 'PROCESSING_FAILED : ' + str(getattr(result, 'detail', result))}

            else:
                results[name] = serialize_response(result)
        return results
    except Exception as e:
        return {'error': str(e)}

async def _aviation_with_notice_criteria(project_id: str, geojson: Any, project_types: List[str]) -> Dict[str, Any]:
    """FAA obstacles plus the 14 CFR 77.9 notice criteria screen for the project boundary."""
    from app.services.faa_notice_criteria import screen_notice_criteria

    result = serialize_response(
        await geoprocessing.faa_obstacles_infra_endpoint(
            geoprocessing.FaaObstaclesInfraRequest(project_id=project_id)
        )
    )
    if isinstance(result, dict):
        try:
            site = environmental._project_aoi_geometry({"aoiFeatures": geojson})
            result['notice_criteria'] = await asyncio.to_thread(
                screen_notice_criteria, site, project_types
            )
        except Exception as e:
            logger.error(f"FAA notice criteria screen failed: {e}")
    return result

async def _ai_report_insights(project_id: str, results: Dict[str, Any], state_code: str, county_name: str,
                              project_type: str, project_components: Optional[List[str]],
                              types: List[str]) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    """Claude-written Project Overview and Observations, from this report's own results.

    Returns (insights, usage); usage describes the model call (tokens, latency) when one was made.
    """
    from app.services import ai_report_writer
    from app.services.report_request_builder import build_report_request

    project = await DatabaseService.get_document("projects", project_id) or {}
    project_name = project.get("projectName") or project.get("name") or "Project"
    location = ", ".join(p for p in (county_name, state_code) if p)
    report_json = {
        "project_id": project_id,
        "project_type": project_type,
        "project_components": list(project_components or []),
        "sections": {k: {"data": v} for k, v in results.items() if isinstance(v, dict)},
        "screenshots": {},
    }
    request = build_report_request(report_json, project_name, location or "-")
    bullets = await asyncio.to_thread(ai_report_writer.template_observations, request)
    facts = ai_report_writer.build_report_facts(
        results, project_name=project_name, county=county_name, state_code=state_code, project_types=types,
        report_request=request,
    )
    insights, usage = await asyncio.to_thread(ai_report_writer.generate_report_insights, facts, bullets)
    if insights:
        # Stored ready to print, so the export lays the text out instead of re-deriving it.
        insights.update(ai_report_writer.pdf_ready(insights, bullets))
    return insights, usage


def _quality_of_life(lat: float, lng: float, project_types: List[str]) -> Dict[str, Any]:
    """AreaVibes livability of the AHJ: the place containing the site, else the nearest place."""
    from app.core.database import SessionLocal
    from app.services import quality_of_life as qol
    from app.services.section_data_source_resolver import section_data_source_resolver

    places = section_data_source_resolver.get_table_sync("US", "quality_of_life", "places")
    livability = section_data_source_resolver.get_table_sync("US", "quality_of_life", "livability")
    db = SessionLocal()
    try:
        match = qol.find_livability(db, places, livability, lat, lng)
        ahj = qol.nearest_place(db, places, lat, lng)
    finally:
        db.close()
    return qol.build_quality_of_life(match, ahj, project_types)

# Create ThreadPoolExecutors for parallel processing
sentiment_thread_pool = ThreadPoolExecutor(max_workers=1)  # For county sentiment analysis
zoning_thread_pool = ThreadPoolExecutor(max_workers=1)  # For zoning analysis

def run_background_task(task_name: str, task_info: dict, start_time: float):
    """Run a task in a separate thread"""
    try:
        # Run the coroutine in the thread
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        
        # Select the appropriate thread pool based on task type
        if task_name == 'county_sentiment_analysis':
            thread_pool = sentiment_thread_pool
            logger.info(f"Using sentiment thread pool for task: {task_name}")
        elif task_name == 'zoning':
            thread_pool = zoning_thread_pool
            logger.info(f"Using zoning thread pool for task: {task_name}")
        else:
            error_msg = f"Unknown background task type: {task_name}"
            logger.error(error_msg)
            raise ValueError(error_msg)
            
        # Run the task in the selected thread pool
        logger.info(f"Starting background task execution: {task_name}")
        result = loop.run_until_complete(task_info['task'])
        loop.close()
        
        time_taken = round(time.time() - start_time, 2)
        logger.info(f"Background task completed: {task_name} in {time_taken}s")
        
        return task_name, {
            'result': serialize_response(result) if result else None,
            'timing': {
                'time_taken': time_taken,
                'status': 'completed',
                'priority': task_info['metadata']['priority'],
                'expected_duration': task_info['metadata']['avg_duration']
            }
        }
        
    except Exception as e:
        # Handle all exceptions including HTTPException
        time_taken = round(time.time() - start_time, 2)
        
        # Try to extract error details more robustly
        if hasattr(e, 'detail'):
            error_msg = str(e.detail)
        elif hasattr(e, 'message'):
            error_msg = str(e.message)
        else:
            error_msg = str(e)
            
        # Check if it's an HTTPException-like error
        if hasattr(e, 'status_code'):
            error_code = getattr(e, 'status_code', 500)
            logger.error(f"Background task failed with HTTP error: {task_name} after {time_taken}s - Error: {error_msg} (Status: {error_code})")
        else:
            logger.error(f"Background task failed: {task_name} after {time_taken}s - Error: {error_msg}")
            logger.error(f"Exception type: {type(e).__name__}")
        
        return task_name, {
            'result': None,
            'timing': {
                'time_taken': time_taken,
                'status': 'failed',
                'error': "PROCESSING_FAILED : " + error_msg,
                'priority': task_info['metadata']['priority'],
                'error_code': getattr(e, 'status_code', 500) if hasattr(e, 'status_code') else None
            }
        }

async def process_background_task(task_name: str, task_info: dict, start_time: float, event_queue: asyncio.Queue):
    """Process a task in background using ThreadPool and send results through event queue"""
    try:
        # Select the appropriate thread pool based on task type
        if task_name == 'county_sentiment_analysis':
            thread_pool = sentiment_thread_pool
            logger.info(f"Processing county sentiment task in background: {task_name}")
        elif task_name == 'zoning':
            thread_pool = zoning_thread_pool
            logger.info(f"Processing zoning task in background: {task_name}")
        else:
            error_msg = f"Unknown background task type: {task_name}"
            logger.error(error_msg)
            raise ValueError(error_msg)
            
        # Submit the task to the thread pool
        logger.info(f"Submitting task to thread pool: {task_name}")
        # copy_context: the task's GeoServer calls (e.g. the AHJ lookup) run as the job's user.
        future = thread_pool.submit(contextvars.copy_context().run, run_background_task, task_name, task_info, start_time)
        
        # Get the result from the future
        logger.info(f"Waiting for task result: {task_name}")
        task_name, task_data = await asyncio.get_event_loop().run_in_executor(None, future.result)
        
        if task_data['result'] is not None:
            logger.info(f"Task completed successfully: {task_name}")
            await event_queue.put(('section_complete', task_name, task_data))
        else:
            logger.warning(f"Task completed with no result: {task_name}")
            await event_queue.put(('section_error', task_name, task_data))
            
        return task_name, task_data
        
    except Exception as e:
        time_taken = round(time.time() - start_time, 2)
        
        # More robust error message extraction
        if hasattr(e, 'detail'):
            error_msg = str(e.detail)
        elif hasattr(e, 'message'):
            error_msg = str(e.message)
        else:
            error_msg = str(e)
            
        # Check if it's an HTTPException-like error
        if hasattr(e, 'status_code'):
            error_code = getattr(e, 'status_code', 500)
            logger.error(f"Background task failed with HTTP error: {task_name} - Error: {error_msg} (Status: {error_code})")
        else:
            logger.error(f"Error processing background task: {task_name} - Error: {error_msg}")
            logger.error(f"Exception type: {type(e).__name__}")
        
        error_data = {
            'result': None,
            'timing': {
                'time_taken': time_taken,
                'status': 'failed',
                'error': "PROCESSING_FAILED : " + error_msg,
                'priority': task_info['metadata']['priority'],
                'error_code': getattr(e, 'status_code', 500) if hasattr(e, 'status_code') else None
            }
        }
        await event_queue.put(('section_error', task_name, error_data))
        return task_name, error_data

async def process_task(task_name: str, task_info: dict, start_time: float) -> tuple:
    """Process a single task and return its result with metadata"""
    try:
        result = await task_info['task']
        time_taken = round(time.time() - start_time, 2)
        
        # Handle unified response structure from executive summary API
        if task_name == 'executive_summary' and hasattr(result, 'success'):
            # This is an ApiResponse object from the unified response structure
            if result.success:
                # Success case - extract the data
                logger.info(f"Executive summary task completed successfully: {result.message}")
                return (task_name, {
                    'result': serialize_response(result.data) if result.data else None,
                    'timing': {
                        'time_taken': time_taken,
                        'status': 'completed',
                        'priority': task_info['metadata']['priority'],
                        'expected_duration': task_info['metadata']['avg_duration']
                    }
                })
            else:
                # Error case - return error information
                logger.warning(f"Executive summary task failed: {result.message} (Error Code: {getattr(result, 'error_code', 'N/A')})")
                return (task_name, {
                    'result': None,
                    'timing': {
                        'time_taken': time_taken,
                        'status': 'failed',
                        'error': "PROCESSING_FAILED : " + result.message,
                        'priority': task_info['metadata']['priority']
                    }
                })
        
        # Handle other tasks normally
        return (task_name, {
            'result': serialize_response(result) if result else None,
            'timing': {
                'time_taken': time_taken,
                'status': 'completed',
                'priority': task_info['metadata']['priority'],
                'expected_duration': task_info['metadata']['avg_duration']
            }
        })
    except Exception as e:
        time_taken = round(time.time() - start_time, 2)
        return (task_name, {
            'result': None,
            'timing': {
                'time_taken': time_taken,
                'status': 'failed',
                'error': "PROCESSING_FAILED : " + str(getattr(e, 'detail', str(e))),
                'priority': task_info['metadata']['priority']
            }
        })

async def generate_report_events(request: FullReportRequest, geojson: Dict[str, Any], state_code: str, county_name: str, project_type: str, db: Session, current_user=None, project_components: Optional[List[str]] = None):
    """
    Generator function that yields SSE formatted data as each report section completes
    """
    # Every technology in the project: primary type + hybrid components.
    types = project_types(project_type, project_components)
    try:
        results = {}
        start_times = {}
        task_timings = {}
        
        # Pre-calculate geometry once for all tasks with robust error handling
        features = geojson.get("features", [])
        geometries = []
        
        # Convert features to shapely geometries with validation
        for feature in features:
            try:
                geom = shape(feature["geometry"])
                if not geom.is_empty:
                    # Fix invalid geometries using buffer(0) trick
                    if not geom.is_valid:
                        logger.warning(f"Invalid geometry detected in report processing, attempting to fix...")
                        from shapely.validation import make_valid
                        geom = make_valid(geom)
                        # If make_valid fails, try buffer(0) method
                        if not geom.is_valid:
                            geom = geom.buffer(0)
                    
                    if geom.is_valid and not geom.is_empty:
                        geometries.append(geom)
                    else:
                        logger.warning(f"Could not fix invalid geometry in report processing, skipping...")
                        
            except Exception as e:
                logger.warning(f"Error converting feature to geometry in report processing: {str(e)}")
                continue
        
        if not geometries:
            raise HTTPException(status_code=400, detail="No valid geometries found in GeoJSON features for report processing")
        
        # Safely combine geometries
        try:
            if len(geometries) == 1:
                combined_geom = geometries[0]
            else:
                combined_geom = unary_union(geometries)
            centroid = combined_geom.centroid
        except Exception as e:
            logger.warning(f"Failed to union geometries in report processing, using weighted average: {str(e)}")
            # Fallback: calculate weighted average of individual centroids
            total_area = 0
            weighted_lat = 0
            weighted_lng = 0
            
            for geom in geometries:
                try:
                    area = geom.area
                    centroid = geom.centroid
                    total_area += area
                    weighted_lat += centroid.y * area
                    weighted_lng += centroid.x * area
                except Exception:
                    continue
            
            if total_area > 0:
                center_lat = weighted_lat / total_area
                center_lng = weighted_lng / total_area
                centroid = type('Point', (), {'x': center_lng, 'y': center_lat})()
            else:
                # Last resort: simple average of centroids
                center_lat = sum(g.centroid.y for g in geometries) / len(geometries)
                center_lng = sum(g.centroid.x for g in geometries) / len(geometries)
                centroid = type('Point', (), {'x': center_lng, 'y': center_lat})()
        
        # Define task priorities and expected durations
        task_metadata = {
            'executive_summary': {'priority': 1, 'avg_duration': 2.0},
            'county_sentiment_analysis': {'priority': 2, 'avg_duration': 10},
            'site_access': {'priority': 3, 'avg_duration': 2.0},
            'quality_of_life': {'priority': 3, 'avg_duration': 1.0},
            'feasibility_matrix': {'priority': 99, 'avg_duration': 0.1},
            'land_ownership_details': {'priority': 3, 'avg_duration': 2.0},
            'solar_resource': {'priority': 4, 'avg_duration': 2.0},
            'meteorology_assessment': {'priority': 5, 'avg_duration': 2.0},
            'constraint_map_analysis': {'priority': 6, 'avg_duration': 2.0},
            'battery_sizing': {'priority': 7, 'avg_duration': 0.5},
            'system_design_equipment': {'priority': 7, 'avg_duration': 2.5},
            'energy_yield_analysis': {'priority': 8, 'avg_duration': 3.0},
            'electrical': {'priority': 9, 'avg_duration': 4.0},
            'iso_procedure_timeline': {'priority': 9, 'avg_duration': 1.0},
            'powerplants': {'priority': 13, 'avg_duration': 2.0},
            'existing_datacenters': {'priority': 13, 'avg_duration': 2.0},
            'gas_pipelines': {'priority': 14, 'avg_duration': 2.0},
            'waterbodies': {'priority': 15, 'avg_duration': 2.0},
            'water_wells': {'priority': 15, 'avg_duration': 2.0},
            'fiber_optics': {'priority': 16, 'avg_duration': 2.0},
            'fema_nri_analysis': {'priority': 5, 'avg_duration': 1.5},
            'fcc': {'priority': 13, 'avg_duration': 2.0},
            'aviation_communication_compliance': {'priority': 14, 'avg_duration': 2.0},
            'environmental_due_diligence': {'priority': 10, 'avg_duration': 4.0},  # Combined environmental analyses
            'protected_species_analysis': {'priority': 10, 'avg_duration': 2.0},  # Independent section, not part of environmental_due_diligence
            'topography': {'priority': 11, 'avg_duration': 2.5},
            'soil_survey': {'priority': 12, 'avg_duration': 3.0},
            'zoning': {'priority': 2, 'avg_duration': 10},  # Combined zoning analysis and details
            'financial_incentives': {'priority': 14, 'avg_duration': 2.0},
            'hurricanes': {'priority': 15, 'avg_duration': 3.0},
            'bess_technology_overview': {'priority': 3, 'avg_duration': 1.0},
            'bess_safety_requirements': {'priority': 3, 'avg_duration': 1.0},
            'permitting': {'priority': 2, 'avg_duration': 5}, # adding permitting which saransh did, missed due to conflict with merge - refer 97f65a7e8299cc143a94ce9f82ea1e033f46bffb for details
        }

        async def get_bess_sizing_from_cache(project_id: str) -> Dict[str, Any]:
            """Latest BESS sizing/layout saved by /bess/layout (cache, else project storage)."""
            from app.services.bess_layout_store import load_layout

            data = await asyncio.to_thread(load_layout, project_id)
            if not data:
                # No BESS data available yet; return a friendly placeholder
                return {
                    "message": "No BESS layout has been generated for this project.",
                    "available": False
                }
            from app.services.bess_sizing_summary import build_battery_sizing_summary

            return {
                "available": True,
                **data,
                "analysis_summary": build_battery_sizing_summary({"available": True, **data}),
            }
        
        # Simple async wrappers for BESS static text sections
        async def get_bess_technology_overview() -> Dict[str, Any]:
            return {
                'title': 'BESS Technology Overview',
                'content': bess_technology_overview_text(),
                'safety_title': 'BESS Safety Requirements',
                'safety_content': bess_safety_requirements_text(),
            }

        async def get_bess_safety_requirements() -> Dict[str, Any]:
            return {
                'title': 'BESS Safety Requirements',
                'content': bess_safety_requirements_text(),
            }

        async def get_iso_procedure_timeline_items() -> Dict[str, Any]:
            """
            Delegate to ISO timeline endpoint logic to get summary and items.
            """
            try:
                req = ISOTimelineRequest(geometry=geojson)
                resp = await get_iso_procedure_timeline(req)
                # Convert to plain dict
                return getattr(resp, "model_dump", None) and resp.model_dump() or resp.dict()
            except Exception as e:
                logger.error(f"ISO procedure timeline task failed: {str(e)}")
                return {"items": [], "error": "PROCESSING_FAILED : " + str(e)}

        # Compute allowed sections first to avoid creating coroutines for excluded tasks
        allowed = selected_backend_sections(request.selected_sections)

        def _include(key: str) -> bool:
            return allowed is None or key in allowed

        # Create tasks with metadata (only for included sections to avoid "coroutine never awaited")
        tasks = {}
        if _include('executive_summary'):
            tasks['executive_summary'] = {
                'task': executive_summary.get_executive_summary(state_code),
                'metadata': task_metadata['executive_summary']
            }
        if _include('county_sentiment_analysis'):
            tasks['county_sentiment_analysis'] = {
                'task': county_sentiment.get_county_sentiment(
                    county_sentiment.CountySentimentRequest(
                        project_id=request.project_id,
                        force_refresh=request.force_refresh,
                        seed_urls=request.seed_urls
                    )
                ),
                'metadata': task_metadata['county_sentiment_analysis']
            }
        if _include('site_access'):
            tasks['site_access'] = {
                'task': geoprocessing.get_site_access_analysis(
                    geoprocessing.SiteAccessRequest(
                        lat=centroid.y, lon=centroid.x,
                        aoi=environmental._project_aoi_geometry({"aoiFeatures": geojson}),
                    )
                ),
                'metadata': task_metadata['site_access']
            }
        if _include('quality_of_life'):
            tasks['quality_of_life'] = {
                'task': asyncio.to_thread(_quality_of_life, centroid.y, centroid.x, types),
                'metadata': task_metadata['quality_of_life']
            }
        if _include('land_ownership_details'):
            tasks['land_ownership_details'] = {
                'task': parcel_analysis.analyze_parcels_for_aoi(
                    parcel_analysis.ParcelAnalysisRequest(project_id=request.project_id, geojson=geojson),
                    current_user=None,  # Not used for internal calls
                    db=db,
                    user_context={
                        'userId': getattr(current_user, 'userId', None) if current_user else None,
                        'email': getattr(current_user, 'email', None) if current_user else None,
                        'organizationId': getattr(current_user, 'organizationId', None) if current_user else None,
                    } if current_user else None
                ),
                'metadata': task_metadata['land_ownership_details']
            }
        if _include('solar_resource'):
            tasks['solar_resource'] = {
                'task': geoprocessing.get_solar_resource_assessment(
                    geoprocessing.SolarResourceRequest(lat=centroid.y, lon=centroid.x)
                ),
                'metadata': task_metadata['solar_resource']
            }
        if _include('meteorology_assessment'):
            tasks['meteorology_assessment'] = {
                'task': weather.get_meteorology_analysis(
                    {"project_id": request.project_id, "latitude": centroid.y, "longitude": centroid.x, "project_types": types},
                    db=db
                ),
                'metadata': task_metadata['meteorology_assessment']
            }
        if _include('constraint_map_analysis'):
            tasks['constraint_map_analysis'] = {
                'task': geoprocessing.get_existing_constraint_map(request.project_id),
                'metadata': task_metadata['constraint_map_analysis']
            }
        if _include('battery_sizing'):
            tasks['battery_sizing'] = {
                'task': get_bess_sizing_from_cache(request.project_id),
                'metadata': task_metadata['battery_sizing']
            }
        if 'solar' in types:
            if _include('system_design_equipment'):
                tasks['system_design_equipment'] = {
                    'task': geoprocessing.design_pv_system(
                        geoprocessing.PVSystemRequest(project_id=request.project_id)
                    ),
                    'metadata': task_metadata['system_design_equipment']
                }
            if _include('energy_yield_analysis'):
                tasks['energy_yield_analysis'] = {
                    'task': geoprocessing.calculate_energy_yield(
                        geoprocessing.EnergyYieldRequest(project_id=request.project_id)
                    ),
                    'metadata': task_metadata['energy_yield_analysis']
                }
        if _include('bess_technology_overview') or _include('bess_safety_requirements'):
            tasks['bess_technology_overview'] = {
                'task': get_bess_technology_overview(),
                'metadata': task_metadata['bess_technology_overview']
            }
            tasks['bess_safety_requirements'] = {
                'task': get_bess_safety_requirements(),
                'metadata': task_metadata['bess_safety_requirements']
            }
        if _include('electrical'):
            tasks['electrical'] = {
                'task': geoprocessing.electrical_infra(
                    geoprocessing.ElectricalInfraRequest(project_id=request.project_id, state_code=state_code, county_name=county_name)
                ),
                'metadata': task_metadata['electrical']
            }
        # Generation (solar/BESS) goes through the ISO queue; a data center alone does not.
        if types != ['datacenter'] and _include('iso_procedure_timeline'):
            tasks['iso_procedure_timeline'] = {
                'task': get_iso_procedure_timeline_items(),
                'metadata': task_metadata['iso_procedure_timeline']
            }
        if _include('power_plants'):
            tasks['power_plants'] = {
                'task': geoprocessing.powerplants_infra(
                    geoprocessing.PowerPlantInfraRequest(
                        project_id=request.project_id
                    )
                ),
                'metadata': task_metadata['powerplants']
            }
        if _include('gas_pipelines'):
            tasks['gas_pipelines'] = {
                'task': geoprocessing.gas_pipelines_infra(
                    geoprocessing.GasPipelineInfraRequest(
                        project_id=request.project_id
                    )
                ),
                'metadata': task_metadata.get('gas_pipelines', {'priority': 14, 'avg_duration': 2.0})
            }
        if 'datacenter' in types:
            if _include('waterbodies'):
                tasks['waterbodies'] = {
                    'task': geoprocessing.waterbodies_infra(
                        geoprocessing.WaterBodiesInfraRequest(project_id=request.project_id)
                    ),
                    'metadata': task_metadata.get('waterbodies', {'priority': 15, 'avg_duration': 2.0})
                }
            if _include('water_wells'):
                tasks['water_wells'] = {
                    'task': _water_wells(request.project_id),
                    'metadata': task_metadata['water_wells']
                }
            if _include('fiber_optics'):
                tasks['fiber_optics'] = {
                    'task': geoprocessing.fiber_optics_infra(
                        geoprocessing.FiberOpticsInfraRequest(
                            project_id=request.project_id
                        )
                    ),
                    'metadata': task_metadata.get('fiber_optics', {'priority': 16, 'avg_duration': 2.0})
                }
            if _include('existing_datacenters'):
                tasks['existing_datacenters'] = {
                    'task': geoprocessing.existing_datacenters_infra(
                        geoprocessing.ExistingDatacenterInfraRequest(
                            project_id=request.project_id
                        )
                    ),
                    'metadata': task_metadata['existing_datacenters']
                }
        # NRI is shown under Meteorology on the frontend; ensure it runs whenever meteorology is selected.
        if _include('fema_nri_analysis') or _include('meteorology_assessment'):
            tasks['fema_nri_analysis'] = {
                'task': fema_nri._get_fema_nri_analysis(
                    fema_nri.FemaNriRequest(
                        project_id=request.project_id,
                        project_coordinates=[centroid.y, centroid.x]  # [lat, lng]
                    ),
                    db
                ),
                'metadata': task_metadata['fema_nri_analysis']
            }
        # FCC data powers the FCC tab inside Aviation & Communication Compliance.
        # Ensure it is fetched whenever aviation_communication_compliance is selected.
        if _include('fcc') or _include('aviation_communication_compliance'):
            tasks['fcc'] = {
                'task': geoprocessing.fcc_tv_stations_infra_endpoint(
                    geoprocessing.FccTvStationsInfraRequest(
                        project_id=request.project_id
                    )
                ),
                'metadata': task_metadata['fcc']
            }
        if _include('aviation_communication_compliance'):
            tasks['aviation_communication_compliance'] = {
                'task': _aviation_with_notice_criteria(request.project_id, geojson, types),
                'metadata': task_metadata.get('aviation_communication_compliance', {'name': 'Aviation and Communication Compliance', 'priority': 8})
            }
        if _include('environmental_due_diligence'):
            tasks['environmental_due_diligence'] = {
                'task': process_environmental_analyses(request.project_id, types),
                'metadata': task_metadata['environmental_due_diligence']
            }
        if _include('protected_species_analysis'):
            tasks['protected_species_analysis'] = {
                'task': environmental.analyze_protected_species(
                    environmental.ProtectedSpeciesAnalysisRequest(project_id=request.project_id, buffer_miles=25.0)
                ),
                'metadata': task_metadata['protected_species_analysis']
            }
        if _include('topography'):
            tasks['topography'] = {
                'task': geoprocessing.slope_analysis(
                    geoprocessing.SlopeAnalysisRequest(project_id=request.project_id, geojson=geojson)
                ),
                'metadata': task_metadata['topography']
            }
        if _include('soil_survey'):
            tasks['soil_survey'] = {
                'task': soil_analysis.get_clipped_soil(
                    soil_analysis.SoilRequest(project_id=request.project_id, geojson=geojson, project_type=project_type)
                ),
                'metadata': task_metadata['soil_survey']
            }
        if _include('zoning'):
            tasks['zoning'] = {
                'task': process_combined_zoning_analysis(geojson, county_name),
                'metadata': task_metadata['zoning']
            }
        
        # modified version of permitting saransh added, refer 97f65a7e8299cc143a94ce9f82ea1e033f46bffb for details
        if _include('permitting'):
            tasks['permitting'] = {
                'task': permitting.get_permitting_data(
                    permitting.PermittingRequest(
                        project_id=request.project_id,
                        latitude=centroid.y,
                        longitude=centroid.x,
                        county=county_name,
                        state_code=state_code,
                        geojson=geojson,
                        project_type=project_type,
                        project_types=types,
                    )
                ),
                'metadata': task_metadata['permitting']
            }

        if _include('hurricanes'):
            tasks['hurricanes'] = {
                'task': environmental.analyze_hurricanes(
                    environmental.HurricaneAnalysisRequest(
                        project_id=request.project_id,
                        buffer_distance=30.0,
                        buffer_unit="Nautical Miles"
                    )
                ),
                'metadata': task_metadata['hurricanes']
            }
        if _include('financial_incentives'):
            tasks['financial_incentives'] = {
                'task': None,  # Combined LIC + EC fetched below during processing
                'metadata': task_metadata['financial_incentives']
            }

        from app.services import ai_report_writer
        # Claude writes the overview and observations last, from everything above.
        ai_insights_enabled = _include('executive_summary') and ai_report_writer.is_configured()
        ai_usage: Optional[Dict[str, Any]] = None

        # Progress counts report sections (what the user selected), not backend tasks: helper tasks
        # count with the section they feed, and a section counts once, when all its tasks are done
        # (succeeded or failed). The feasibility matrix and the AI text run after the loop below.
        all_task_names = list(tasks)
        if _include('feasibility_matrix'):
            all_task_names.append('feasibility_matrix')
        if ai_insights_enabled:
            all_task_names.append('ai_report_insights')
        pending_by_section = progress_sections(all_task_names)
        total_tasks = len(pending_by_section)
        completed_tasks = 0

        def _completed_increment_for_task(task_name: str) -> int:
            """1 when this task finishes the last outstanding task of its section, else 0."""
            section = progress_section_of(task_name, all_task_names)
            pending = pending_by_section.get(section)
            if pending is None or task_name not in pending:
                return 0
            pending.discard(task_name)
            return 0 if pending else 1

        # Record start time
        start_time = time.time()
        for task_name in tasks:
            start_times[task_name] = start_time

        # Initial status event
        yield f"data: {json.dumps({'type': 'status', 'message': 'Started processing', 'completed': 0, 'total': total_tasks, 'task_metadata': task_metadata})}\n\n"

        # Group tasks by priority
        priority_groups = {}
        for task_name, task_info in tasks.items():
            priority = task_info['metadata']['priority']
            if priority not in priority_groups:
                priority_groups[priority] = {}
            priority_groups[priority][task_name] = task_info

        # Create event queue for background tasks
        event_queue = asyncio.Queue()
        background_tasks = set()

        # Helper to fetch split financial incentives datasets (LIC + EC + Opportunity Zones)
        async def fetch_financial_incentives_split():
            try:
                lic_resp = await geoprocessing.get_financial_incentives_report(
                    geoprocessing.FinancialIncentivesRequest(
                        project_id=request.project_id,
                        geojson=geojson
                    )
                )
            except Exception as e:
                logger.warning(f"LIC fetch failed: {e}")
                lic_resp = { 'type': 'FeatureCollection', 'features': [] }

            try:
                ec_resp = await geoprocessing.get_energy_community_report(
                    geoprocessing.FinancialIncentivesRequest(
                        project_id=request.project_id,
                        geojson=geojson
                    )
                )
            except Exception as e:
                logger.warning(f"EC fetch failed: {e}")
                ec_resp = { 'type': 'FeatureCollection', 'features': [] }

            try:
                oz_resp = await geoprocessing.get_opportunity_zones_report(
                    geoprocessing.FinancialIncentivesRequest(
                        project_id=request.project_id,
                        geojson=geojson
                    )
                )
            except Exception as e:
                logger.warning(f"Opportunity Zones fetch failed: {e}")
                oz_resp = { 'type': 'FeatureCollection', 'features': [] }

            return { 'lowIncome': lic_resp, 'energyCommunity': ec_resp, 'opportunityZones': oz_resp }

        # Process each priority group
        for priority in sorted(priority_groups.keys()):
            current_tasks = priority_groups[priority]
            
            # Separate background tasks (county sentiment and zoning) from other tasks
            regular_tasks = {}
            background_tasks_list = []
            
            for name, info in current_tasks.items():
                if name in ['county_sentiment_analysis', 'zoning']:
                    background_tasks_list.append((name, info))
                else:
                    regular_tasks[name] = info
            
            # Start background tasks if any exist
            for name, info in background_tasks_list:
                task = asyncio.create_task(process_background_task(name, info, start_times[name], event_queue))
                background_tasks.add(task)
                task.add_done_callback(background_tasks.discard)
                logger.info(f"Started background task: {name}")
            
            # Process regular tasks concurrently
            if regular_tasks:
                task_coroutines = []
                for name, info in regular_tasks.items():
                    if name == 'financial_incentives':
                        async def run_fi(name=name):
                            start = start_times[name]
                            try:
                                data = await fetch_financial_incentives_split()
                                time_taken = round(time.time() - start, 2)
                                return (name, {
                                    'result': data,
                                    'timing': {
                                        'time_taken': time_taken,
                                        'status': 'completed',
                                        'priority': tasks[name]['metadata']['priority'],
                                        'expected_duration': tasks[name]['metadata']['avg_duration']
                                    }
                                })
                            except Exception as e:
                                time_taken = round(time.time() - start, 2)
                                return (name, {
                                    'result': None,
                                    'timing': {
                                        'time_taken': time_taken,
                                        'status': 'failed',
                                        'error': 'PROCESSING_FAILED : ' + str(e),
                                        'priority': tasks[name]['metadata']['priority']
                                    }
                                })
                        task_coroutines.append(run_fi())
                    else:
                        task_coroutines.append(process_task(name, info, start_times[name]))
                
                # Wait for regular tasks to complete
                task_results = await asyncio.gather(*task_coroutines)
                
                # Process regular task results
                for task_name, task_data in task_results:
                    completed_tasks += _completed_increment_for_task(task_name)
                    
                    if task_data['result'] is not None:
                        results[task_name] = task_data['result']
                        task_timings[task_name] = task_data['timing']
                        
                        # Send completion event
                        event_data = {'type': 'section_complete', 'section': task_name, 'data': task_data['result'], 'completed': completed_tasks, 'total': total_tasks, 'timing': task_data['timing']}
                        yield f"data: {json.dumps(event_data)}\n\n"
                    else:
                        task_timings[task_name] = task_data['timing']
                        error_message = task_data['timing'].get('error', 'Unknown error')
                        error_code = task_data['timing'].get('error_code')
                        
                        logger.error(f"Task '{task_name}' failed: {error_message} (Error Code: {error_code})")
                        
                        error_data = {'type': 'section_error', 'section': task_name, 'error': error_message, 'error_code': error_code, 'completed': completed_tasks, 'total': total_tasks, 'timing': task_data['timing']}
                        yield f"data: {json.dumps(error_data)}\n\n"
            
            # Check for any completed background tasks
            while not event_queue.empty():
                event_type, task_name, task_data = await event_queue.get()
                completed_tasks += _completed_increment_for_task(task_name)
                
                if event_type == 'section_complete':
                    results[task_name] = task_data['result']
                    task_timings[task_name] = task_data['timing']
                    
                    event_data = {'type': 'section_complete', 'section': task_name, 'data': task_data['result'], 'completed': completed_tasks, 'total': total_tasks, 'timing': task_data['timing']}
                    yield f"data: {json.dumps(event_data)}\n\n"
                else:  # section_error
                    task_timings[task_name] = task_data['timing']
                    error_message = task_data['timing'].get('error', 'Unknown error')
                    error_code = task_data['timing'].get('error_code')
                    
                    logger.error(f"Background task '{task_name}' failed: {error_message} (Error Code: {error_code})")
                    
                    error_data = {'type': 'section_error', 'section': task_name, 'error': error_message, 'error_code': error_code, 'completed': completed_tasks, 'total': total_tasks, 'timing': task_data['timing']}
                    yield f"data: {json.dumps(error_data)}\n\n"

        # Wait for any remaining background tasks to complete
        if background_tasks:
            logger.info(f"Waiting for {len(background_tasks)} background tasks to complete...")
            await asyncio.gather(*background_tasks)
            
            # Process any remaining events in the queue
            while not event_queue.empty():
                event_type, task_name, task_data = await event_queue.get()
                completed_tasks += _completed_increment_for_task(task_name)
                
                if event_type == 'section_complete':
                    results[task_name] = task_data['result']
                    task_timings[task_name] = task_data['timing']
                    
                    event_data = {'type': 'section_complete', 'section': task_name, 'data': task_data['result'], 'completed': completed_tasks, 'total': total_tasks, 'timing': task_data['timing']}
                    yield f"data: {json.dumps(event_data)}\n\n"
                else:  # section_error
                    task_timings[task_name] = task_data['timing']
                    error_message = task_data['timing'].get('error', 'Unknown error')
                    error_code = task_data['timing'].get('error_code')
                    
                    logger.error(f"Background task '{task_name}' failed: {error_message} (Error Code: {error_code})")
                    
                    error_data = {'type': 'section_error', 'section': task_name, 'error': error_message, 'error_code': error_code, 'completed': completed_tasks, 'total': total_tasks, 'timing': task_data['timing']}
                    yield f"data: {json.dumps(error_data)}\n\n"

        if _include('feasibility_matrix'):
            matrix_start = time.time()
            try:
                from app.services.feasibility_matrix import extract_metrics, score_matrix

                results['feasibility_matrix'] = score_matrix(extract_metrics(results), types)
                timing = {'time_taken': round(time.time() - matrix_start, 2), 'status': 'completed'}
                completed_tasks += _completed_increment_for_task('feasibility_matrix')
                task_timings['feasibility_matrix'] = timing
                event_data = {'type': 'section_complete', 'section': 'feasibility_matrix', 'data': results['feasibility_matrix'],
                              'completed': completed_tasks, 'total': total_tasks, 'timing': timing}
                yield f"data: {json.dumps(event_data)}\n\n"
            except Exception as e:
                logger.error(f"Feasibility matrix failed: {e}")
                completed_tasks += _completed_increment_for_task('feasibility_matrix')
                timing = {'time_taken': round(time.time() - matrix_start, 2), 'status': 'failed', 'error': str(e)}
                task_timings['feasibility_matrix'] = timing
                error_data = {'type': 'section_error', 'section': 'feasibility_matrix', 'error': str(e),
                              'completed': completed_tasks, 'total': total_tasks, 'timing': timing}
                yield f"data: {json.dumps(error_data)}\n\n"

        if ai_insights_enabled:
            ai_start = time.time()
            try:
                insights, usage = await _ai_report_insights(
                    request.project_id, results, state_code, county_name, project_type, project_components, types
                )
                job_id = request.request_id
                try:
                    uuid.UUID(str(job_id))
                except (TypeError, ValueError):
                    job_id = None
                ai_usage = await asyncio.to_thread(
                    ai_report_writer.record_usage, usage,
                    organization_id=(getattr(current_user, 'organizationId', None) if current_user else None)
                    or request.organization_id,
                    user_id=(getattr(current_user, 'userId', None) if current_user else None) or request.user_id,
                    project_id=request.project_id, report_job_id=job_id, project_type='+'.join(types),
                    metadata={'request_id': request.request_id, 'observations': len((insights or {}).get('observations') or [])},
                )
                if insights and ai_usage:
                    insights['usage'] = {**insights.get('usage', {}), 'cost_usd': ai_usage.get('cost_usd')}
                if not insights:
                    raise RuntimeError("Claude returned no usable report text")
                results['ai_report_insights'] = insights
                timing = {'time_taken': round(time.time() - ai_start, 2), 'status': 'completed'}
                completed_tasks += _completed_increment_for_task('ai_report_insights')
                task_timings['ai_report_insights'] = timing
                event_data = {'type': 'section_complete', 'section': 'ai_report_insights', 'data': insights,
                              'completed': completed_tasks, 'total': total_tasks, 'timing': timing}
                yield f"data: {json.dumps(event_data)}\n\n"
            except Exception as e:
                logger.warning(f"AI report text skipped: {e}")
                completed_tasks += _completed_increment_for_task('ai_report_insights')
                # 'skipped', not 'failed': the template text stands in, and the report may still be cached.
                timing = {'time_taken': round(time.time() - ai_start, 2), 'status': 'skipped', 'error': str(e)}
                task_timings['ai_report_insights'] = timing
                error_data = {'type': 'section_error', 'section': 'ai_report_insights', 'error': str(e),
                              'completed': completed_tasks, 'total': total_tasks, 'timing': timing}
                yield f"data: {json.dumps(error_data)}\n\n"

        # Send final completion summary
        total_time = round(time.time() - start_time, 2)
        if ai_usage:
            task_timings.setdefault('ai_report_insights', {})['ai_usage'] = {
                k: ai_usage.get(k) for k in ('feature', 'provider', 'model', 'status', 'input_tokens', 'output_tokens',
                                            'cache_creation_input_tokens', 'cache_read_input_tokens', 'latency_ms',
                                            'cost_usd')
            }
        successful_tasks = sum(1 for t in task_timings.values() if t['status'] == 'completed')
        failed_tasks = sum(1 for t in task_timings.values() if t['status'] == 'failed')
        
        if task_timings:
            times = [t['time_taken'] for t in task_timings.values()]
            performance_analysis = {
                'avg_task_time': round(sum(times) / len(times), 2),
                'fastest_task': min((t['time_taken'], k) for k, t in task_timings.items())[1],
                'slowest_task': max((t['time_taken'], k) for k, t in task_timings.items())[1],
            }
        else:
            performance_analysis = {
                'avg_task_time': 0,
                'fastest_task': None,
                'slowest_task': None,
            }
        completion_summary = {'type': 'completion_summary', 'total_time': total_time, 'tasks': task_timings, 'total_tasks': total_tasks, 'successful_tasks': successful_tasks, 'failed_tasks': failed_tasks, 'performance_analysis': performance_analysis}
        yield f"data: {json.dumps(completion_summary)}\n\n"

        # Only cache the results if all tasks were successful
        if failed_tasks == 0:
            try:
                # Get current constraint map hash for cache validation
                constraint_hash = await get_constraint_map_hash(request.project_id)
                # Get current BESS layout hash (for cache validation)
                bess_layout_hash = await get_bess_layout_hash(request.project_id)
                
                # Prepare cache data
                cache_data = {
                    'results': results,
                    'task_timings': task_timings,
                    'total_time': total_time,
                    'constraint_hash': constraint_hash,
                    'bess_layout_hash': bess_layout_hash,
                    'performance_analysis': completion_summary['performance_analysis'],
                    'cached_at': time.time()
                }
                
                # Generate cache key
                geojson_hash = generate_geojson_hash(geojson)
                cache_key = generate_cache_key(request.project_id, state_code, geojson_hash, '+'.join(types))
                
                # Cache for 24 hours (24 * 60 * 60  # 24 hours)
                cache_service.set(cache_key, cache_data, ttl=24 * 60 * 60 )
                logger.info(f"Cached full report data for project {request.project_id} with key: {cache_key}")
                
            except Exception as e:
                logger.warning(f"Failed to cache report data for project {request.project_id}: {str(e)}")
                # Don't fail the request if caching fails
        else:
            logger.warning(f"Skipping cache for project {request.project_id} due to {failed_tasks} failed tasks")

        # Update report status to success in Firestore
        try:
            # Query reports using the correct filter syntax
            existing_reports = await DatabaseService.query_documents(
                'reports',
                [('projectNo', '==', request.project_id)]
            )
            
            if existing_reports:
                report_doc = existing_reports[0]
                success_update = {
                    'status': 'data_generated',
                    'lastError': None,
                    'completedAt': firestore.SERVER_TIMESTAMP,
                    'totalGenerationTime': total_time,
                    'successfulTasks': completion_summary['successful_tasks'],
                    'failedTasks': completion_summary['failed_tasks'],
                    'performanceMetrics': completion_summary['performance_analysis']
                }
                await DatabaseService.update_document('reports', report_doc['id'], success_update)
                logger.info(f"Successfully completed report generation for project {request.project_id}")

        except Exception as e:
            logger.error(f"Failed to update success status for project {request.project_id}: {str(e)}")
            # Don't re-raise the exception as the report generation itself was successful

    except Exception as e:
        error_data = {
            'type': 'error',
            'message': f"Error processing full report data: {str(e)}"
        }
        yield f"data: {json.dumps(error_data)}\n\n"
        
        # Update error status in Firestore
        try:
            # Query reports using the correct filter syntax
            existing_reports = await DatabaseService.query_documents(
                'reports',
                [('projectNo', '==', request.project_id)]
            )
            
            if existing_reports:
                error_update = {
                    'status': 'error',
                    'lastError': str(e),
                    'errorTimestamp': firestore.SERVER_TIMESTAMP
                }
                await DatabaseService.update_document('reports', existing_reports[0]['id'], error_update)
        except Exception as update_error:
            logger.error(f"Failed to update error status: {str(update_error)}")

@router.post("/stream")
async def stream_full_report_data(
    request: FullReportRequest,
    current_user=Depends(get_current_user),
    db: Session = Depends(get_db),
    subscription_info: dict = Depends(check_subscription_or_basic),
):
    """
    Stream full report data using Server-Sent Events.
    Report credits are deducted here (when report is generated), not on PDF/DOCX download.
    Each section's completion will be sent as a separate event.
    """
    from app.services.api_usage_service import record_api_usage, update_api_usage_status
    from app.services.wallet_service import wallet_service
    from app.models.subscription import PlanType

    org_id = subscription_info.get("organization_id")
    plan_type = subscription_info.get("plan_type", "basic")
    is_basic = subscription_info.get("is_basic", False)

    if not org_id:
        raise HTTPException(status_code=400, detail="User has no organization")

    await require_project_access(current_user, request.project_id)

    # Payment/credit check: deduct (or verify) before starting stream
    if plan_type == PlanType.BASIC or plan_type == "basic" or is_basic:
        # Basic plan: require completed report_purchase for this project
        existing_by_report_id = await DatabaseService.query_documents(
            "transactions",
            [
                ("organizationId", "==", org_id),
                ("type", "==", "report_purchase"),
                ("reportId", "==", request.project_id),
                ("status", "==", "completed"),
            ],
        )
        existing_by_project_no = await DatabaseService.query_documents(
            "transactions",
            [
                ("organizationId", "==", org_id),
                ("type", "==", "report_purchase"),
                ("projectNo", "==", request.project_id),
                ("status", "==", "completed"),
            ],
        )
        existing_reports = await DatabaseService.query_documents(
            "reports",
            [
                ("projectNo", "==", request.project_id),
                ("organizationId", "==", org_id),
            ],
        )
        if not existing_reports and not (existing_by_report_id or existing_by_project_no):
            return JSONResponse(
                status_code=402,
                content={
                    "requires_payment": True,
                    "amount": 999,
                    "message": "Basic plan requires $999 payment per report. Please complete payment before generating the report.",
                    "project_id": request.project_id,
                    "plan_type": "basic",
                },
            )
    else:
        # Premium or Enterprise: deduct 1 credit when generating report (unless already generated)
        existing_reports = await DatabaseService.query_documents(
            "reports",
            [
                ("projectNo", "==", request.project_id),
                ("organizationId", "==", org_id),
            ],
        )
        if not existing_reports:
            wallet = await wallet_service.get_or_create_wallet(org_id)
            if wallet.credits < 1:
                return JSONResponse(
                    status_code=402,
                    content={
                        "requires_payment": True,
                        "requires_credits": True,
                        "credits_needed": 1,
                        "credits_available": wallet.credits,
                        "message": f"Insufficient credits. You have {wallet.credits} credits but need 1 credit to generate a report. Please top up your credits.",
                        "project_id": request.project_id,
                        "plan_type": plan_type,
                    },
                )
            project_name = None
            try:
                project_doc = await DatabaseService.get_document("projects", request.project_id)
                if project_doc:
                    project_name = project_doc.get("projectName") or project_doc.get("name")
            except Exception:
                pass
            try:
                success, message, _ = await wallet_service.deduct_credit(
                    org_id=org_id,
                    report_id=request.project_id,
                    project_name=project_name,
                )
                if not success:
                    return JSONResponse(
                        status_code=402,
                        content={
                            "requires_payment": True,
                            "requires_credits": True,
                            "message": message,
                            "project_id": request.project_id,
                            "plan_type": plan_type,
                        },
                    )
                logger.info(f"Deducted 1 credit from org {org_id} for report stream {request.project_id}: {message}")
            except Exception as e:
                logger.error(f"Error deducting credits for stream: {str(e)}")
                raise HTTPException(
                    status_code=500,
                    detail="Failed to deduct credits. Please try again.",
                )

    user_email = getattr(current_user, "email", None)
    log_id = None
    try:
        log_id = record_api_usage(db, "/api/v1/full-report-data/stream", user_email, status="running")
    except Exception:
        pass

    async def stream_with_immediate_response():
        """Generator that sends immediate response first, then delegates to existing logic"""
        try:
            # Send immediate server accepted event FIRST - before any processing
            yield f"data: {json.dumps({'type': 'server_accepted', 'message': 'Server accepted request', 'timestamp': time.time(), 'project_id': request.project_id})}\n\n"
            
            # Now delegate to the existing processing logic (pass org_id for report doc)
            async for event in process_full_report_stream(request, db, current_user, org_id):
                yield event
            # If we complete the stream without exceptions, mark success
            if log_id:
                try:
                    update_api_usage_status(db, log_id, "success")
                except Exception:
                    pass
        except Exception:
            # On any unhandled error, mark failed and re-raise to terminate stream
            if log_id:
                try:
                    update_api_usage_status(db, log_id, "failed")
                except Exception:
                    pass
            raise
    
    return StreamingResponse(
        stream_with_immediate_response(),
        media_type="text/event-stream",
        headers={
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
        }
    )

def _calculate_geojson_centroid(geojson: Dict[str, Any]) -> Tuple[float, float]:
    """
    Calculate the center coordinates (centroid) from GeoJSON features.
    Handles invalid geometries by using buffer(0) to fix topology issues.
    
    Args:
        geojson: GeoJSON FeatureCollection
        
    Returns:
        Tuple of (latitude, longitude) for the centroid
    """
    try:
        from shapely.geometry import shape
        from shapely.ops import unary_union
        from shapely.validation import make_valid
        
        features = geojson.get("features", [])
        if not features:
            raise ValueError("No features found in GeoJSON")
        
        # Convert features to shapely geometries with validation
        geometries = []
        for feature in features:
            try:
                geom = shape(feature["geometry"])
                if not geom.is_empty:
                    # Fix invalid geometries using buffer(0) trick
                    if not geom.is_valid:
                        logger.warning(f"Invalid geometry detected, attempting to fix...")
                        geom = make_valid(geom)
                        # If make_valid fails, try buffer(0) method
                        if not geom.is_valid:
                            geom = geom.buffer(0)
                    
                    if geom.is_valid and not geom.is_empty:
                        geometries.append(geom)
                    else:
                        logger.warning(f"Could not fix invalid geometry, skipping...")
                        
            except Exception as e:
                logger.warning(f"Error converting feature to geometry: {str(e)}")
                continue
        
        if not geometries:
            raise ValueError("No valid geometries found in GeoJSON features")
        
        # If we have only one geometry, use it directly
        if len(geometries) == 1:
            center_point = geometries[0].centroid
        else:
            # For multiple geometries, try to combine them safely
            try:
                combined_geom = unary_union(geometries)
                center_point = combined_geom.centroid
            except Exception as e:
                logger.warning(f"Failed to union geometries, using weighted average: {str(e)}")
                # Fallback: calculate weighted average of individual centroids
                total_area = 0
                weighted_lat = 0
                weighted_lng = 0
                
                for geom in geometries:
                    try:
                        area = geom.area
                        centroid = geom.centroid
                        total_area += area
                        weighted_lat += centroid.y * area
                        weighted_lng += centroid.x * area
                    except Exception:
                        continue
                
                if total_area > 0:
                    center_lat = weighted_lat / total_area
                    center_lng = weighted_lng / total_area
                    center_point = type('Point', (), {'x': center_lng, 'y': center_lat})()
                else:
                    # Last resort: simple average of centroids
                    center_lat = sum(g.centroid.y for g in geometries) / len(geometries)
                    center_lng = sum(g.centroid.x for g in geometries) / len(geometries)
                    center_point = type('Point', (), {'x': center_lng, 'y': center_lat})()
        
        center_lat = center_point.y
        center_lng = center_point.x
        
        logger.info(f"Calculated centroid from GeoJSON: {center_lat}, {center_lng}")
        return center_lat, center_lng
        
    except Exception as e:
        logger.error(f"Error calculating GeoJSON centroid: {str(e)}")
        raise ValueError(f"Failed to calculate centroid from GeoJSON: {str(e)}")

async def _load_project_context(project_id: str, with_components: bool = False) -> tuple:
    """Load AOI GeoJSON, project type, and location metadata (state_code, county_name) from Firestore for a project.

    with_components=True appends the hybrid project's component types (see app.services.project_types).
    """
    project_data = await DatabaseService.get_document("projects", project_id)
    if not project_data:
        raise HTTPException(status_code=404, detail=f"Project not found: {project_id}")

    def _ensure_feature(obj: Any) -> Optional[Dict[str, Any]]:
        try:
            if isinstance(obj, str):
                obj = json.loads(obj)
            if isinstance(obj, dict):
                # Normalize geometry if string
                geom = obj.get("geometry")
                if isinstance(geom, str):
                    obj["geometry"] = json.loads(geom)
                return obj
        except Exception:
            return None
        return None

    def _normalize_feature_collection(aoi_value: Any) -> Dict[str, Any]:
        # Accept: FeatureCollection dict, JSON string, features array (list), or None
        if aoi_value is None:
            return {"type": "FeatureCollection", "features": []}
        # If already a FeatureCollection dict
        if isinstance(aoi_value, dict) and aoi_value.get("type") == "FeatureCollection" and isinstance(aoi_value.get("features"), list):
            # Normalize any string geometries within
            features = []
            for f in aoi_value.get("features", []):
                nf = _ensure_feature(f)
                if nf:
                    features.append(nf)
            return {"type": "FeatureCollection", "features": features}
        # If string, parse then recurse
        if isinstance(aoi_value, str):
            try:
                parsed = json.loads(aoi_value)
                return _normalize_feature_collection(parsed)
            except Exception:
                return {"type": "FeatureCollection", "features": []}
        # If it's a list of features
        if isinstance(aoi_value, list):
            features = []
            for f in aoi_value:
                nf = _ensure_feature(f)
                if nf:
                    features.append(nf)
            return {"type": "FeatureCollection", "features": features}
        # Fallback
        return {"type": "FeatureCollection", "features": []}

    # Build/normalize GeoJSON FeatureCollection from stored AOI
    aoi_value = project_data.get("aoiFeatures") or project_data.get("aoi_features") or project_data.get("aoiGeoJSON")
    geojson = _normalize_feature_collection(aoi_value)

    # Filter to only AOI polygon features (exclude exclusions and non-polygon geometries)
    def _filter_polygon_aoi_features(collection: Dict[str, Any]) -> Dict[str, Any]:
        features = collection.get("features", [])
        filtered_features: List[Dict[str, Any]] = []
        for feature in features:
            try:
                geometry = feature.get("geometry") or {}
                geom_type = geometry.get("type")
                is_polygon = geom_type in ("Polygon", "MultiPolygon")
                props = feature.get("properties") or {}
                epsa_feature_type = props.get("epsaFeatureType", "aoi")
                is_aoi = epsa_feature_type != "exclusion"
                if is_polygon and is_aoi:
                    filtered_features.append(feature)
            except Exception:
                # Skip any malformed features safely
                continue
        return {"type": "FeatureCollection", "features": filtered_features}

    geojson = _filter_polygon_aoi_features(geojson)
    if not geojson.get("features"):
        raise HTTPException(status_code=400, detail="Missing AOI features for project. Please define an AOI for this project.")

    # Derive state_code and county_name from projectLocation
    state_code = None
    county_name = None
    project_location = project_data.get("projectLocation")
    try:
        if isinstance(project_location, dict):
            county_name = project_location.get("county") or project_location.get("county_name")
            state_code = project_location.get("state_code") or project_location.get("state")
        elif isinstance(project_location, str):
            parts = str(project_location).split(",")
            if len(parts) >= 3:
                state_code = parts[2].strip()
                county_name = parts[1].strip().replace(" County", "")
    except Exception:
        pass

    # If metadata is missing, generate it from GeoJSON
    if not state_code or not county_name:
        logger.info(f"Missing location metadata for project {project_id}, generating from GeoJSON...")
        try:
            # Calculate center coordinates from GeoJSON
            center_lat, center_lng = _calculate_geojson_centroid(geojson)
            
            # Get location data using PostGIS
            from .geoprocessing import get_project_location
            location_data = await get_project_location(center_lat, center_lng)
            
            state_code = location_data.get("state_code")
            county_name = location_data.get("county")
            
            # Update project with generated metadata
            update_data = {
                "projectCoordinates": [center_lat, center_lng],
                "projectLocation": location_data,
                "metadataGeneratedAt": datetime.utcnow().isoformat(),
                "updatedAt": firestore.SERVER_TIMESTAMP
            }
            
            await DatabaseService.update_document("projects", project_id, update_data)
            logger.info(f"Generated and saved metadata for project {project_id}: {county_name}, {state_code}")
            
        except Exception as e:
            logger.error(f"Failed to generate metadata from GeoJSON: {str(e)}")
            raise HTTPException(status_code=400, detail=f"Missing location metadata and failed to generate from GeoJSON: {str(e)}")
    
    if not state_code or not county_name:
        raise HTTPException(status_code=400, detail="Missing location metadata (state_code/county) for project. Please set project location.")

    # Read project type (default to 'solar' if not set)
    project_type = str(project_data.get("projectType") or "solar").lower()

    if with_components:
        components = normalize_components(project_type, project_data.get("projectComponents"))
        return geojson, state_code, county_name, project_type, components
    return geojson, state_code, county_name, project_type

def _interconnection_cache_state(electrical: Any) -> str:
    """
    What a cached electrical section holds for the interconnection procedures:
    "outdated" (saved before the current format), "lookup_failed" or "current".
    """
    from app.api.v1.electric_infra import INTERCONNECTION_FULL_NAMES

    if not isinstance(electrical, dict) or 'error' in electrical:
        return 'current'
    if 'interconnection_procedures' not in electrical or 'interconnection_source' not in electrical:
        return 'outdated'
    procedures = electrical['interconnection_procedures']
    if procedures is None:
        return 'lookup_failed'
    for p in procedures:
        full_name = INTERCONNECTION_FULL_NAMES.get(p.get('operator_id'), p.get('operator_name'))
        if 'matched_territory' not in p or p.get('contacts_format') != 2 or full_name != p.get('operator_name'):
            return 'outdated'
    return 'current'


async def _retry_electrical_section(
    project_id: str, state_code: str, county_name: str, cached_data: Dict[str, Any], cache_key: str
) -> None:
    """Fetch the electrical section again and keep it if the procedure lookup now works."""
    from . import geoprocessing

    try:
        fresh = serialize_response(await geoprocessing.electrical_infra(geoprocessing.ElectricalInfraRequest(
            project_id=project_id, state_code=state_code, county_name=county_name
        )))
    except Exception as e:
        logger.warning(f"Could not refresh the cached electrical section for project {project_id}: {e}")
        return
    if fresh.get('interconnection_procedures') is None:
        return

    cached_data['results']['electrical'] = fresh
    # Keep the report's original expiry; the other sections are as old as they were.
    age = time.time() - (cached_data.get('cached_at') or time.time())
    cache_service.set(cache_key, cached_data, ttl=max(60, int(24 * 60 * 60 - age)))


async def process_full_report_stream(request: FullReportRequest, db: Session, current_user=None, org_id: Optional[str] = None):
    """Original streaming logic moved to separate function. org_id used for report doc ownership and queries."""
    try:
        # Load project context from Firestore
        geojson, state_code, county_name, project_type, project_components = await _load_project_context(
            request.project_id, with_components=True
        )
        # Track report generation in reports collection (scoped by org when org_id provided)
        query_filters = [('projectNo', '==', request.project_id)]
        if org_id:
            query_filters.append(('organizationId', '==', org_id))
        existing_reports = await DatabaseService.query_documents(
            'reports',
            query_filters
        )

        current_timestamp = firestore.SERVER_TIMESTAMP
        # Lets the admin reports list filter and label by (hybrid) project type.
        report_type_fields = {'projectType': project_type, 'projectComponents': project_components}
        
        # Generate cache key and check for cached data first
        geojson_hash = generate_geojson_hash(geojson)
        cache_key = generate_cache_key(
            request.project_id, state_code, geojson_hash, '+'.join(project_types(project_type, project_components))
        )
        
        # Check if we have cached data
        cached_data = cache_service.get(cache_key)
        using_cached_data = False
        
        if cached_data:
            # Check if the cached data is still valid (constraint map and BESS layout haven't changed)
            cached_constraint_hash = cached_data.get('constraint_hash')
            cached_bess_hash = cached_data.get('bess_layout_hash')
            is_cache_valid = await check_cache_validity(request.project_id, cached_constraint_hash, cached_bess_hash)

            # Legacy safeguard: if older cache lacks BESS hash, invalidate when a newer BESS layout exists
            if is_cache_valid and cached_bess_hash is None:
                try:
                    from app.services.bess_layout_store import load_layout

                    normalized_bess = load_layout(request.project_id) or {}
                    saved_at = normalized_bess.get('saved_at') or 0
                    cached_at = cached_data.get('cached_at') or 0
                    if isinstance(saved_at, (int, float)) and isinstance(cached_at, (int, float)) and saved_at > cached_at:
                        is_cache_valid = False
                        logger.info(f"Invalidating legacy full-report cache for project {request.project_id}: newer BESS layout detected")
                except Exception as e:
                    logger.warning(f"Failed legacy BESS cache freshness check: {e}")
            
            # Cached before the procedures were saved in their current form: generate the report again.
            electrical = (cached_data.get('results') or {}).get('electrical')
            if _interconnection_cache_state(electrical) == 'outdated':
                is_cache_valid = False

            if is_cache_valid:
                using_cached_data = True
                logger.info(f"Using cached data for project {request.project_id}")
                
                # Only update last accessed timestamp when using cached data
                if existing_reports:
                    report_doc = existing_reports[0]
                    report_id = report_doc['id']
                    cache_access_update = {
                        'lastDataAccessedAt': current_timestamp,
                        'status': 'data_retrieved_from_cache'
                    }
                    try:
                        await DatabaseService.update_document('reports', report_id, cache_access_update)
                    except Exception as db_error:
                        logger.error(f"Error updating cache access tracking: {str(db_error)}")
                        pass
                
                # The cache holds every section of the project type; replay only the selected ones.
                allowed = selected_backend_sections(request.selected_sections)
                # A failed procedure lookup is retried on its own; the other sections stay cached.
                if ((allowed is None or 'electrical' in allowed)
                        and _interconnection_cache_state(electrical) == 'lookup_failed'):
                    await _retry_electrical_section(
                        request.project_id, state_code, county_name, cached_data, cache_key
                    )

                # Stream cached data
                results = cached_data.get('results', {}) or {}
                if allowed is not None:
                    names = list(results)
                    results = {k: v for k, v in results.items()
                               if progress_section_of(k, names) in allowed or k in allowed}
                pending_by_section = progress_sections(list(results))
                cached_total = len(pending_by_section)
                # Send initial status
                yield f"data: {json.dumps({'type': 'status', 'message': 'Retrieved from cache', 'completed': 0, 'total': cached_total, 'cached': True})}\n\n"
                
                # Stream cached results
                completed = 0
                result_names = list(results)
                for section_name, section_data in results.items():
                    pending = pending_by_section.get(progress_section_of(section_name, result_names), set())
                    pending.discard(section_name)
                    if not pending:
                        completed += 1
                    yield f"data: {json.dumps({'type': 'section_complete', 'section': section_name, 'data': section_data, 'completed': completed, 'total': cached_total, 'timing': {'time_taken': 0, 'status': 'completed', 'cached': True}, 'cached': True})}\n\n"
                
                # Send completion summary
                yield f"data: {json.dumps({'type': 'completion_summary', 'total_time': cached_data.get('total_time', 0), 'tasks': cached_data.get('task_timings', {}), 'total_tasks': cached_total, 'successful_tasks': len(results), 'failed_tasks': 0, 'performance_analysis': cached_data.get('performance_analysis', {}), 'cached': True})}\n\n"
                return
            else:
                logger.info(f"Cache invalid for project {request.project_id} - inputs changed (constraints/BESS), generating new report")
                # Delete invalid cache
                cache_service.delete(cache_key)
        else:
            logger.info(f"No cached data found for project {request.project_id}, generating new report")

        # Only increment dataGenerationCount if we're actually generating new data (not using cache)
        if not using_cached_data:
            if existing_reports:
                # Update existing report tracking
                report_doc = existing_reports[0]
                report_id = report_doc['id']
                current_status = report_doc.get('status', '')
                
                # Handle page reload scenario
                if current_status == 'data_processing':
                    logger.info(f"Detected interrupted report generation for project {request.project_id}. Starting new generation.")
                    
                    # Update tracking data for the new attempt
                    tracking_update = {
                        'dataGenerationCount': report_doc.get('dataGenerationCount', 0) + 1,
                        'lastDataGeneratedAt': current_timestamp,
                        'status': 'data_processing',
                        'lastError': 'Previous generation interrupted by page reload',
                        'retryCount': report_doc.get('retryCount', 0) + 1,
                        'lastRetryAt': current_timestamp,
                        **report_type_fields,
                    }
                else:
                    # Normal update for a new report generation
                    tracking_update = {
                        'dataGenerationCount': report_doc.get('dataGenerationCount', 0) + 1,
                        'lastDataGeneratedAt': current_timestamp,
                        'status': 'data_processing',
                        'retryCount': 0,
                        'lastError': None,
                        **report_type_fields,
                    }
                
                try:
                    await DatabaseService.update_document('reports', report_id, tracking_update)
                except Exception as db_error:
                    logger.error(f"Error updating report tracking: {str(db_error)}")
                    # Continue with report generation even if tracking update fails
                    pass
                    
            else:
                # Create new report document (include organizationId when available)
                report_data = {
                    'projectNo': request.project_id,
                    'dataGenerationCount': 1,
                    'lastDataGeneratedAt': current_timestamp,
                    'fileGenerationCount': 0,
                    'lastFileGeneratedAt': None,
                    'status': 'data_processing',
                    'retryCount': 0,
                    'lastError': None,
                    **report_type_fields,
                }
                if org_id:
                    report_data['organizationId'] = org_id
                try:
                    await DatabaseService.create_document('reports', report_data)
                except Exception as db_error:
                    logger.error(f"Error creating report tracking: {str(db_error)}")
                    # Continue with report generation even if tracking creation fails
                    pass



        # Generate and yield events from the report generation
        async for event in generate_report_events(request, geojson, state_code, county_name, project_type, db, current_user, project_components):
            yield event

    except Exception as e:
        error_msg = f"Error in report generation: {str(e)}"
        logger.error(error_msg)
        
        # Try to update report status to error if possible
        try:
            existing_reports = await DatabaseService.query_documents(
                'reports',
                [('projectNo', '==', request.project_id)]
            )
            if existing_reports:
                error_update = {
                    'status': 'error',
                    'lastError': error_msg,
                    'errorTimestamp': firestore.SERVER_TIMESTAMP
                }
                await DatabaseService.update_document('reports', existing_reports[0]['id'], error_update)
        except Exception as update_error:
            logger.error(f"Failed to update error status: {str(update_error)}")
            
        # Yield error event instead of raising exception
        yield f"data: {json.dumps({'type': 'error', 'message': error_msg, 'timestamp': time.time()})}\n\n"

@router.delete("/cache/{project_id}")
async def invalidate_report_cache(project_id: str, current_user=Depends(get_current_user)):
    """
    Invalidate cached report data for a specific project.
    This should be called when constraint map data changes.
    """
    await require_project_access(current_user, project_id)

    try:
        # Clear all cache entries for this project
        pattern = f"full_report:{project_id}:*"
        deleted_count = cache_service.clear_pattern(pattern)
        
        logger.info(f"Invalidated {deleted_count} cache entries for project {project_id}")
        
        return {
            "status": "success",
            "message": f"Invalidated {deleted_count} cache entries for project {project_id}",
            "deleted_count": deleted_count
        }
        
    except Exception as e:
        logger.error(f"Error invalidating cache for project {project_id}: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Error invalidating cache: {str(e)}")

@router.get("/cache/status")
async def get_cache_status(current_user=Depends(check_superadmin)):
    """
    Get cache status and statistics
    """
    try:
        stats = cache_service.get_stats()
        return {
            "status": "success",
            "cache_stats": stats
        }
    except Exception as e:
        logger.error(f"Error getting cache status: {str(e)}")
        raise HTTPException(status_code=500, detail=f"Error getting cache status: {str(e)}") 