from fastapi import HTTPException, Depends
from typing import Dict, Any, List, Optional
import json
import httpx
from datetime import datetime
from pydantic import BaseModel
from app.models.user import User
from app.services.fb_db_service import DatabaseService
from app.services.storage_service import storage_service
from sqlalchemy import text
from app.core.database import get_db
from app.services.section_data_source_resolver import section_data_source_resolver
from app.services.dataset_coverage_resolver import (
    COVERED,
    UNAVAILABLE,
    dataset_coverage_resolver,
    extract_admin1_code,
)
from app.services.archaeological_site_analysis import (
    build_archaeological_analysis_summary,
    collect_archaeological_features,
    display_source_name,
    split_archaeological_features,
    unique_sources,
)
from app.services import site_dataset_analysis as sda
import logging
from contextlib import contextmanager
from shapely.geometry import mapping, shape, Point
from shapely.ops import unary_union


# Set up logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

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

class WetlandsAnalysisRequest(BaseModel):
    project_id: str

class WetlandFeature(BaseModel):
    geometry: Dict[str, Any]
    properties: Dict[str, Any]
    type: str = "Feature"

class WetlandsAnalysisResponse(BaseModel):
    total_acres: float
    features: List[WetlandFeature]
    analysis_summary: str

class FederalWetlandsAnalysisRequest(BaseModel):
    project_id: str

class FederalWetlandsAnalysisResponse(BaseModel):
    total_acres: float
    features: List[WetlandFeature]
    analysis_summary: str

class StateWetlandsAnalysisRequest(BaseModel):
    project_id: str

class StateWetlandsAnalysisResponse(BaseModel):
    total_acres: float
    features: List[WetlandFeature]
    analysis_summary: str

class TESpeciesAnalysisRequest(BaseModel):
    project_id: str
    buffer_miles: float = 25.0  # Default 25 mile buffer

class TESpecies(BaseModel):
    scientific_name: str
    common_name: str
    critical_habitat_present: bool
    distance_miles: float = 0.0

class CriticalHabitat(BaseModel):
    species: str
    geometry: Dict[str, Any]
    properties: Dict[str, Any]
    type: str = "Feature"

class TESpeciesAnalysisResponse(BaseModel):
    critical_habitats: List[CriticalHabitat]
    analysis_summary: str

class ProtectedSpeciesFeature(BaseModel):
    species: str
    geometry: Dict[str, Any]
    properties: Dict[str, Any]
    type: str = "Feature"

class ProtectedSpeciesAnalysisRequest(BaseModel):
    project_id: str
    buffer_miles: float = 25.0  # Default 25 mile buffer

class ProtectedSpeciesAnalysisResponse(BaseModel):
    species: List[ProtectedSpeciesFeature]
    analysis_summary: str
    project_id: str
    buffer_miles: float = 25.0  # Default 25 mile buffer

class ProtectedSpeciesFeature(BaseModel):
    geometry: Dict[str, Any]
    properties: Dict[str, Any]
    type: str = "Feature"

class ProtectedSpeciesResponse(BaseModel):
    species: List[ProtectedSpeciesFeature]
    analysis_summary: str

class ArchaeologicalAnalysisRequest(BaseModel):
    project_id: str
    buffer_miles: float = 3.0  # Default 3 mile buffer for archaeological sites

class HistoricSiteFeature(BaseModel):
    geometry: Dict[str, Any]
    properties: Dict[str, Any]
    type: str = "Feature"

class ArchaeologicalAnalysisResponse(BaseModel):
    site_features: List[HistoricSiteFeature]
    analysis_summary: str
    state_dataset: str = "unavailable"
    state_code: Optional[str] = None
    national_count: int = 0
    state_count: int = 0

class ConservationAnalysisRequest(BaseModel):
    project_id: str
    buffer_miles: float = 10.0  # Default 10 mile buffer

class ConservationEasementFeature(BaseModel):
    geometry: Dict[str, Any]
    properties: Dict[str, Any]
    type: str = "Feature"

class ConservationAnalysisResponse(BaseModel):
    conservation_features: List[ConservationEasementFeature]
    analysis_summary: str

class FEMAAnalysisRequest(BaseModel):
    project_id: str

class FEMAFloodZoneFeature(BaseModel):
    geometry: Dict[str, Any]
    properties: Dict[str, Any]
    type: str = "Feature"

class FEMAAnalysisResponse(BaseModel):
    total_acres: float
    features: List[FEMAFloodZoneFeature]
    analysis_summary: str

class HurricaneAnalysisRequest(BaseModel):
    project_id: str
    buffer_distance: float = 60.0  # Default buffer distance
    buffer_unit: str = "Nautical Miles"  # Default unit: "Nautical Miles" or "Miles"

class HurricaneStorm(BaseModel):
    storm_id: str
    name: str
    year: int
    category: str
    basin: str
    geometry: Dict[str, Any]
    properties: Dict[str, Any]
    type: str = "Feature"

class HurricaneAnalysisResponse(BaseModel):
    storms: List[Dict[str, Any]]  # Raw NOAA API response data
    total_storms: int
    buffer_distance: float
    buffer_unit: str
    analysis_summary: str

async def _load_constraint_geojson_from_storage(constraint_map: Dict[str, Any]) -> Dict[str, Any]:
    """
    Helper to load full constraint GeoJSON. Prefers Storage pointer, falls back to inline.
    """
    # Prefer storage pointer
    storage_ptr = constraint_map.get("geojsonStorage") if isinstance(constraint_map, dict) else None
    if storage_ptr and storage_ptr.get("path"):
        try:
            bytes_data = storage_service.get_file_by_path(storage_ptr["path"])  # sync SDK
            return json.loads(bytes_data.decode("utf-8"))
        except Exception:
            pass

    # Fallback to inline structure
    inline = constraint_map.get("geojson", {}) if isinstance(constraint_map, dict) else {}
    if inline and inline.get("features"):
        deserialized = []
        for feature in inline.get("features", []):
            geom = feature.get("geometry")
            if isinstance(geom, str):
                try:
                    geom = json.loads(geom)
                except json.JSONDecodeError:
                    continue
            deserialized.append({**feature, "geometry": geom})
        inline["features"] = deserialized
    return inline

async def analyze_wetlands(
    request: WetlandsAnalysisRequest
) -> WetlandsAnalysisResponse:
    """
    Get wetlands analysis data including total acreage and wetland features.
    """
    try:
        # Get project data
        project_data = await DatabaseService.get_document("projects", request.project_id)
        if not project_data:
            raise HTTPException(status_code=404, detail=f"Project {request.project_id} not found")

        # Check if constraint map exists
        constraint_map = project_data.get('constraintMap', {})
        if not constraint_map:
            raise HTTPException(
                status_code=400, 
                detail="Constraint map data not found. Please generate the constraint map analysis first."
            )

        # Extract data from constraintMap - now handling Local and Federal Wetlands separately
        areas_acres = constraint_map.get('areasAcres', {})
        local_wetlands_acres = float(areas_acres.get('localWetlands', 0))
        federal_wetlands_acres = float(areas_acres.get('federalWetlands', 0))
        total_wetlands_acres = local_wetlands_acres + federal_wetlands_acres
        
        # Filter wetland features from GeoJSON - include both local and federal wetlands
        geojson_data = await _load_constraint_geojson_from_storage(constraint_map)
        wetland_features = []
        
        # Check if wetlands are stored in separate collections
        if geojson_data:
            # Initialize empty list
            all_wetland_features = []
            
            # Get wetland features from main features array
            if 'features' in geojson_data:
                all_wetland_features = [
                    feature for feature in geojson_data['features']
                    if feature.get('properties', {}).get('constraintType') in ['federalWetlands', 'localWetlands']
                ]
            
            # Process the features
            wetland_features = [
                {
                    **feature,
                    'geometry': json.loads(feature['geometry']) if isinstance(feature['geometry'], str) else feature['geometry']
                }
                for feature in all_wetland_features
            ]

        # Generate analysis summary based on wetland types found
        if local_wetlands_acres > 0 and federal_wetlands_acres > 0:
            analysis_summary = (
                f"Based on the project's constraint map analysis, EPSA has reviewed the National Wetlands Inventory dataset "
                f"for the project site and identified that the proposed site contains {total_wetlands_acres:.2f} acres of "
                f"wetlands within the project boundary, consisting of {local_wetlands_acres:.2f} acres of local wetlands "
                f"and {federal_wetlands_acres:.2f} acres of federal wetlands. The figure illustrates the presence of wetlands on the proposed site."
            )
        elif local_wetlands_acres > 0:
            analysis_summary = (
                f"Based on the project's constraint map analysis, EPSA has reviewed the National Wetlands Inventory dataset "
                f"for the project site and identified that the proposed site contains {local_wetlands_acres:.2f} acres of "
                f"local wetlands within the project boundary. The figure illustrates the presence of wetlands on the proposed site."
            )
        elif federal_wetlands_acres > 0:
            analysis_summary = (
                f"Based on the project's constraint map analysis, EPSA has reviewed the National Wetlands Inventory dataset "
                f"for the project site and identified that the proposed site contains {federal_wetlands_acres:.2f} acres of "
                f"federal wetlands within the project boundary. The figure illustrates the presence of wetlands on the proposed site."
            )
        else:
            analysis_summary = (
                f"Based on the project's constraint map analysis, EPSA has reviewed the National Wetlands Inventory dataset "
                f"for the project site and identified that <b>no</b> wetlands are present within the project boundary."
            )

        return WetlandsAnalysisResponse(
            total_acres=total_wetlands_acres,
            features=wetland_features,
            analysis_summary=analysis_summary
        )

    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

async def analyze_federal_wetlands(
    request: FederalWetlandsAnalysisRequest
) -> FederalWetlandsAnalysisResponse:
    """
    Get federal wetlands analysis data including total acreage and wetland features.
    """
    try:
        # Get project data
        project_data = await DatabaseService.get_document("projects", request.project_id)
        if not project_data:
            raise HTTPException(status_code=404, detail=f"Project {request.project_id} not found")

        # Check if constraint map exists
        constraint_map = project_data.get('constraintMap', {})
        if not constraint_map:
            raise HTTPException(
                status_code=400, 
                detail="Constraint map data not found. Please generate the constraint map analysis first."
            )

        # Extract federal wetlands data from constraintMap
        areas_acres = constraint_map.get('areasAcres', {})
        federal_wetlands_acres = float(areas_acres.get('federalWetlands', 0))
        
        # Filter federal wetland features from GeoJSON
        geojson_data = await _load_constraint_geojson_from_storage(constraint_map)
        federal_wetland_features = []
        
        if geojson_data:
            # Get federal wetland features from main features array
            if 'features' in geojson_data:
                federal_features = [
                    feature for feature in geojson_data['features']
                    if feature.get('properties', {}).get('constraintType') == 'federalWetlands'
                ]
            
            # Process the features
            federal_wetland_features = [
                {
                    **feature,
                    'geometry': json.loads(feature['geometry']) if isinstance(feature['geometry'], str) else feature['geometry']
                }
                for feature in federal_features
            ]

        # Generate analysis summary for federal wetlands
        if federal_wetlands_acres > 0:
            analysis_summary = (
                f"Based on the project's constraint map analysis, EPSA has reviewed the National Wetlands Inventory dataset "
                f"for the project site and identified that the proposed site contains {federal_wetlands_acres:.2f} acres of "
                f"federal wetlands within the project boundary. The figure illustrates the presence of wetlands on the proposed site."
            )
        else:
            analysis_summary = (
                f"Based on the project's constraint map analysis, EPSA has reviewed the National Wetlands Inventory dataset "
                f"for the project site and identified that <b>no</b> federal wetlands are present within the project boundary."
            )

        return FederalWetlandsAnalysisResponse(
            total_acres=federal_wetlands_acres,
            features=federal_wetland_features,
            analysis_summary=analysis_summary
        )

    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

async def analyze_state_wetlands(
    request: StateWetlandsAnalysisRequest
) -> StateWetlandsAnalysisResponse:
    """
    Get state/local wetlands analysis data including total acreage and wetland features.
    """
    try:
        # Get project data
        project_data = await DatabaseService.get_document("projects", request.project_id)
        if not project_data:
            raise HTTPException(status_code=404, detail=f"Project {request.project_id} not found")

        # Check if constraint map exists
        constraint_map = project_data.get('constraintMap', {})
        if not constraint_map:
            raise HTTPException(
                status_code=400, 
                detail="Constraint map data not found. Please generate the constraint map analysis first."
            )

        # Extract local/state wetlands data from constraintMap
        areas_acres = constraint_map.get('areasAcres', {})
        local_wetlands_acres = float(areas_acres.get('localWetlands', 0))
        
        # Filter state/local wetland features from GeoJSON
        geojson_data = await _load_constraint_geojson_from_storage(constraint_map)
        state_wetland_features = []
        
        if geojson_data:
            # Get local wetland features from main features array
            if 'features' in geojson_data:
                local_features = [
                    feature for feature in geojson_data['features']
                    if feature.get('properties', {}).get('constraintType') == 'localWetlands'
                ]
            
            # Process the features
            state_wetland_features = [
                {
                    **feature,
                    'geometry': json.loads(feature['geometry']) if isinstance(feature['geometry'], str) else feature['geometry']
                }
                for feature in local_features
            ]

        # Generate analysis summary for state wetlands
        if local_wetlands_acres > 0:
            analysis_summary = (
                f"Based on the project's constraint map analysis, EPSA has reviewed state wetlands data "
                f"for the project site and identified that the proposed site contains {local_wetlands_acres:.2f} acres of "
                f"state wetlands within the project boundary. The figure illustrates the presence of state wetlands on the proposed site."
            )
        else:
            analysis_summary = (
                f"Based on the project's constraint map analysis, EPSA has reviewed state wetlands data "
                f"for the project site and identified that <b>no</b> state wetlands are present within the project boundary."
            )

        return StateWetlandsAnalysisResponse(
            total_acres=local_wetlands_acres,
            features=state_wetland_features,
            analysis_summary=analysis_summary
        )

    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

async def analyze_te_species(
    request: TESpeciesAnalysisRequest
) -> TESpeciesAnalysisResponse:
    """
    Analyze threatened and endangered species within a buffer around the project center.
    """
    try:
        # Get project data from Firebase
        project_data = await DatabaseService.get_document("projects", request.project_id)
        if not project_data:
            raise HTTPException(status_code=404, detail=f"Project {request.project_id} not found")

        # Get center point from projectCoordinates if available
        project_coordinates = project_data.get("projectCoordinates")
        if project_coordinates and len(project_coordinates) == 2:
            center_lat = float(project_coordinates[0])
            center_lng = float(project_coordinates[1])
            logger.info(f"Using stored project center point: lat={center_lat}, lng={center_lng}")
        else:
            # Fallback to calculating from AOI features if projectCoordinates not available
            logger.info("No projectCoordinates found, calculating from AOI features")
            
            # Get AOI features from the project document
            aoi_features = project_data.get("aoiFeatures", [])
            if not aoi_features:
                raise HTTPException(status_code=404, detail="No AOI features found for project and no project coordinates available.")

            # Deserialize geometry from JSON strings back to objects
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

            # Calculate center point from all AOI geometries (excluding exclusion features)
            all_geometries = []
            for feature in deserialized_features:
                # Skip only features explicitly marked as exclusion
                feature_type = feature.get("properties", {}).get("epsaFeatureType")
                if feature_type == "exclusion":
                    continue
                # Include all other features (including those without epsaFeatureType property)
                geom = shape(feature["geometry"])
                all_geometries.append(geom)

            if not all_geometries:
                raise HTTPException(status_code=404, detail="No boundary AOI features found for center calculation.")

            # Union all geometries and get centroid
            combined_geom = unary_union(all_geometries)
            center_point = combined_geom.centroid
            center_lat = center_point.y
            center_lng = center_point.x
            logger.info(f"Calculated center point from AOI: lat={center_lat}, lng={center_lng}")

        # Convert buffer from miles to meters (1 mile = 1609.344 meters)
        buffer_meters = request.buffer_miles * 1609.344

        critical_habitat_table = section_data_source_resolver.get_table_sync(
            "US",
            "environmental_due_diligence",
            "critical_habitat",
        )

        # Query for ALL critical habitat features within buffer with clipped geometries
        habitat_query = text(f"""
            WITH center_point AS (
                SELECT ST_SetSRID(ST_MakePoint(:lng, :lat), 4326) AS geom
            ),
            buffer_area AS (
                SELECT ST_Transform(ST_Buffer(ST_Transform(geom, 3857), :buffer_meters), 4326) AS geom
                FROM center_point
            ),
            habitats_in_buffer AS (
                SELECT 
                    ch.*,
                    ST_Intersection(ch.geom, buffer_area.geom) as clipped_geom,
                    ROUND((ST_Distance(
                        ST_Transform(center_point.geom, 3857),
                        ST_Transform(ch.geom, 3857)
                    ) / 1609.344)::numeric, 2) as distance_miles
                FROM {critical_habitat_table} ch
                CROSS JOIN center_point
                CROSS JOIN buffer_area
                WHERE ST_Intersects(ch.geom, buffer_area.geom)
                ORDER BY ST_Distance(
                    ST_Transform(center_point.geom, 3857),
                    ST_Transform(ch.geom, 3857)
                )
            )
            SELECT jsonb_build_object(
                'type', 'FeatureCollection',
                'features', COALESCE(jsonb_agg(
                    jsonb_build_object(
                        'type', 'Feature',
                        'geometry', ST_AsGeoJSON(hib.clipped_geom)::jsonb,
                        'properties', jsonb_build_object(
                            'species', hib.comname,
                            'scientific_name', hib.sciname,
                            'spcode', hib.spcode,
                            'vipcode', hib.vipcode,
                            'distance_miles', hib.distance_miles,
                            'constraintType', 'critical_habitat'
                        )
                    )
                    ORDER BY hib.distance_miles
                ), '[]'::jsonb)
            )
            FROM habitats_in_buffer hib;
        """)

        try:
            with get_db_connection() as conn:
                # Execute critical habitat query
                habitat_result = conn.execute(
                    habitat_query,
                    {
                        "lat": center_lat,
                        "lng": center_lng,
                        "buffer_meters": buffer_meters
                    }
                )
                habitat_data = habitat_result.scalar()

        except Exception as e:
            logger.error(f"Database query error: {str(e)}")
            # If the species tables don't exist, return empty results with a note
            return TESpeciesAnalysisResponse(
                critical_habitats=[],
                analysis_summary=f"T&E species database is not yet available. Analysis was performed for a {request.buffer_miles}-mile buffer around the project center point."
            )

        # Parse critical habitat results
        critical_habitats = []
        if habitat_data and habitat_data.get("features"):
            for feature in habitat_data["features"]:
                critical_habitats.append(CriticalHabitat(
                    species=feature.get("properties", {}).get("species", ""),
                    geometry=feature.get("geometry", {}),
                    properties=feature.get("properties", {}),
                    type="Feature"
                ))

        # Generate analysis summary based on critical habitats found
        total_habitats_count = len(critical_habitats)
        
        if total_habitats_count > 0:
            analysis_summary = (
                f"A Threatened and Endangered Species assessment is essential for making "
                f"responsible land use decisions and supporting ecological sustainability. A preliminary "
                f"evaluation conducted through EPSA, using the United States Fish and Wildlife Service "
                f"(USFWS) database, identified {total_habitats_count} critical habitat {'area' if total_habitats_count == 1 else 'areas'} within a {request.buffer_miles}-mile radius of "
                f"the proposed site."
            )
        else:
            analysis_summary = (
                f"A Threatened and Endangered Species assessment is essential for making "
                f"responsible land use decisions and supporting ecological sustainability. A preliminary "
                f"evaluation conducted through EPSA, using the United States Fish and Wildlife Service "
                f"(USFWS) database, identified <b>no</b> critical habitat areas within a {request.buffer_miles}-mile radius of the proposed site. "
                f"However, it is essential to consult with the USFWS and conduct an on-site environmental "
                f"survey to assess the presence of any threatened or endangered species. This step is crucial "
                f"to mitigate potential environmental risks and ensure compliance with regulatory "
                f"requirements."
            )

        return TESpeciesAnalysisResponse(
            critical_habitats=critical_habitats,
            analysis_summary=analysis_summary
        )

    except Exception as e:
        logger.error(f"Error in T&E species analysis: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))

async def analyze_protected_species(
    request:    ProtectedSpeciesAnalysisRequest
) -> ProtectedSpeciesAnalysisResponse:
    """
    Analyze protected species from protected_species table within a buffer around the project center.
    This endpoint queries the protected_species table and returns species data for the report.
    """
    try:
        # Get project data from Firebase
        project_data = await DatabaseService.get_document("projects", request.project_id)
        if not project_data:
            raise HTTPException(status_code=404, detail=f"Project {request.project_id} not found")

        # Get center point from projectCoordinates if available
        project_coordinates = project_data.get("projectCoordinates")
        if project_coordinates and len(project_coordinates) == 2:
            center_lat = float(project_coordinates[0])
            center_lng = float(project_coordinates[1])
            logger.info(f"Using stored project center point for protected species: lat={center_lat}, lng={center_lng}")
        else:
            # Fallback to calculating from AOI features if projectCoordinates not available
            logger.info("No projectCoordinates found, calculating from AOI features for protected species")
            
            # Get AOI features from the project document
            aoi_features = project_data.get("aoiFeatures", [])
            if not aoi_features:
                raise HTTPException(status_code=404, detail="No AOI features found for project and no project coordinates available.")

            # Deserialize geometry from JSON strings back to objects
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

            # Calculate center point from all AOI geometries (excluding exclusion features)
            all_geometries = []
            for feature in deserialized_features:
                # Skip only features explicitly marked as exclusion
                feature_type = feature.get("properties", {}).get("epsaFeatureType")
                if feature_type == "exclusion":
                    continue
                # Include all other features (including those without epsaFeatureType property)
                geom = shape(feature["geometry"])
                all_geometries.append(geom)

            if not all_geometries:
                raise HTTPException(status_code=404, detail="No boundary AOI features found for center calculation.")

            # Union all geometries and get centroid
            combined_geom = unary_union(all_geometries)
            center_point = combined_geom.centroid
            center_lat = center_point.y
            center_lng = center_point.x
            logger.info(f"Calculated center point from AOI for protected species: lat={center_lat}, lng={center_lng}")

        # Convert buffer from miles to meters (1 mile = 1609.344 meters)
        buffer_meters = request.buffer_miles * 1609.344

        endangered_species_table = section_data_source_resolver.get_table_sync(
            "US",
            "environmental_due_diligence",
            "endangered_species",
        )

        # Query for ALL protected species features within buffer with clipped geometries
        # Fix SRID issue: ensure esr.geom has SRID 4326 before spatial operations
        species_query = text(f"""
            WITH center_point AS (
                SELECT ST_SetSRID(ST_MakePoint(:lng, :lat), 4326) AS geom
            ),
            buffer_area AS (
                SELECT ST_Transform(ST_Buffer(geom::geography, :buffer_meters)::geometry, 4326) AS geom
                FROM center_point
            ),
            species_in_buffer AS (
                SELECT 
                    esr.*,
                    -- Optimized: Only validate invalid geometries, skip validation for valid ones
                    CASE 
                        WHEN esr.geom IS NULL OR ST_IsEmpty(esr.geom) THEN NULL
                        ELSE 
                            ST_Intersection(
                                CASE 
                                    -- Check if geometry is valid first
                                    WHEN ST_IsValid(esr.geom) THEN 
                                        -- Valid geometry: just fix SRID if needed
                                        CASE 
                                            WHEN ST_SRID(esr.geom) = 0 THEN ST_SetSRID(esr.geom, 4326)
                                            ELSE esr.geom
                                        END
                                    ELSE 
                                        -- Invalid geometry: fix SRID and validate
                                        ST_Buffer(
                                            CASE 
                                                WHEN ST_SRID(esr.geom) = 0 THEN ST_SetSRID(esr.geom, 4326)
                                                ELSE esr.geom
                                            END,
                                            0
                                        )
                                END, 
                                buffer_area.geom
                            )
                    END as clipped_geom,
                    -- Calculate distance safely
                    CASE 
                        WHEN esr.geom IS NULL OR ST_IsEmpty(esr.geom) THEN NULL
                        ELSE 
                            ROUND((
                                ST_Distance(
                                    ST_Transform(center_point.geom, 3857),
                                    ST_Transform(
                                        CASE 
                                            WHEN ST_SRID(esr.geom) = 0 THEN ST_SetSRID(esr.geom, 4326)
                                            ELSE esr.geom
                                        END, 
                                        3857
                                    )
                                ) / 1609.344
                            )::numeric, 2)
                    END as distance_miles
                FROM {endangered_species_table} esr
                CROSS JOIN center_point
                CROSS JOIN buffer_area
                WHERE esr.geom IS NOT NULL
                AND NOT ST_IsEmpty(esr.geom)
                AND esr.geom && buffer_area.geom  -- Fast bounding box check (uses spatial index)
                AND ST_Intersects(esr.geom, buffer_area.geom)  -- Precise check
                ORDER BY ST_Distance(
                    ST_Transform(center_point.geom, 3857),
                    ST_Transform(
                        CASE 
                            WHEN ST_SRID(esr.geom) = 0 THEN ST_SetSRID(esr.geom, 4326)
                            ELSE esr.geom
                        END, 
                        3857
                    )
                )
                LIMIT 1000  -- Prevent huge result sets
            )
            SELECT jsonb_build_object(
                'type', 'FeatureCollection',
                'features', COALESCE(jsonb_agg(
                    jsonb_build_object(
                        'type', 'Feature',
                        'geometry', ST_AsGeoJSON(sib.clipped_geom)::jsonb,
                        'properties', jsonb_build_object(
                            'scientific_name', COALESCE(sib.scientific_name, ''),
                            'common_name', COALESCE(sib.comman_name, ''),
                            'species_group', COALESCE(sib.species_group, ''),
                            'survey_phase', COALESCE(sib.phase, ''),
                            'esa_listing_status', COALESCE(sib.esa_listing_status, ''),
                            'status_category', COALESCE(sib.status_category, ''),
                            'federal_status', COALESCE(sib.esa_listing_status, ''),
                            'state_status', NULL,
                            'listing_category', COALESCE(sib.status_category, ''),
                            'preferred_habitat', NULL,
                            'geographic_range', NULL,
                            'location', COALESCE(sib.address_city, ''),
                            'address_city', COALESCE(sib.address_city, ''),
                            'distance_miles', COALESCE(sib.distance_miles, 0.0),
                            'constraintType', 'endangered_species_range'
                        )
                    )
                    ORDER BY sib.distance_miles NULLS LAST
                ), '[]'::jsonb)
            )
            FROM species_in_buffer sib
            WHERE sib.clipped_geom IS NOT NULL
            AND NOT ST_IsEmpty(sib.clipped_geom);
        """)
            

        try:
            with get_db_connection() as conn:
                # Execute endangered species range query
                species_result = conn.execute(
                    species_query,
                    {
                        "lat": center_lat,
                        "lng": center_lng,
                        "buffer_meters": buffer_meters
                    }
                )
                species_data = species_result.scalar()
                # logger.info(f"Species data: {species_data}")

                # Log the raw result structure
                if species_data:
                    # logger.info(f"Species data keys: {species_data.keys() if isinstance(species_data, dict) else 'Not a dict'}")
                    if isinstance(species_data, dict) and "features" in species_data:
                        logger.info(f"Number of features returned: {len(species_data.get('features', []))}")
                    else:
                        logger.warning(f"Unexpected data structure: {species_data}")
                else:
                    logger.warning("Query returned None or empty result")

        except Exception as e:
            logger.error(f"Database query error for endangered species range: {str(e)}")
            # If the species table doesn't exist, return empty results with a note
            return ProtectedSpeciesResponse(
                species=[],
                analysis_summary=f"Protected Species database is not yet available. Analysis was performed for a {request.buffer_miles}-mile buffer around the project center point."
            )

        # Parse protected species results
        species_features = []
        if species_data and species_data.get("features"):
            for feature in species_data["features"]:
                scientific_name = feature.get("properties", {}).get("scientific_name", "")

                 # Generate image URL if scientific name exists
                image_url = None
                if scientific_name:
                    # Construct storage path: IPAC_images/{Scientific Name}.jpg
                    # Note: Scientific names may have spaces, which need to be preserved
                    storage_path = f"IPAC_images/{scientific_name}.jpg"
                    
                    # Generate signed URL (expires in 1 hour)
                    image_url = storage_service.get_signed_url(storage_path, expiration_seconds=360000)
                
                # Add image_url to properties
                properties = feature.get("properties", {})
                properties["image_url"] = image_url

                species_features.append(ProtectedSpeciesFeature(
                    geometry=feature.get("geometry", {}),
                    properties=properties,
                    type="Feature"
                ))

        # Generate analysis summary based on species found
        total_species_count = len(species_features)
        
        if total_species_count > 0:
            analysis_summary = (
                f"A Protected Species assessment is essential for making "
                f"responsible land use decisions and supporting ecological sustainability. A preliminary "
                f"evaluation conducted through EPSA, using the United States Fish and Wildlife Service "
                f"(USFWS) database, identified {total_species_count} protected species within a {request.buffer_miles}-mile radius of "
                f"the proposed site. The table below provides detailed information about each species, including "
                f"their conservation status, preferred habitat, and geographic range."
            )
        else:
            analysis_summary = (
                f"A Protected Species assessment is essential for making "
                f"responsible land use decisions and supporting ecological sustainability. A preliminary "
                f"evaluation conducted through EPSA, using the United States Fish and Wildlife Service "
                f"(USFWS) database, identified <b>no</b> protected species within a {request.buffer_miles}-mile radius of the proposed site. "
                f"However, it is essential to consult with the USFWS and conduct an on-site environmental "
                f"survey to assess the presence of any protected species. This step is crucial "
                f"to mitigate potential environmental risks and ensure compliance with regulatory "
                f"requirements."
            )

        return ProtectedSpeciesResponse(
            species=species_features,
            analysis_summary=analysis_summary
        )

    except Exception as e:
        logger.error(f"Error in protected species analysis: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))

async def analyze_archaeological_sites(
    request: ArchaeologicalAnalysisRequest
) -> ArchaeologicalAnalysisResponse:
    """
    Analyze archaeological and cultural sites within a buffer around the project center.
    """
    try:
        # Get project data from Firebase
        project_data = await DatabaseService.get_document("projects", request.project_id)
        if not project_data:
            raise HTTPException(status_code=404, detail=f"Project {request.project_id} not found")

        # Get center point from projectCoordinates if available
        project_coordinates = project_data.get("projectCoordinates")
        if project_coordinates and len(project_coordinates) == 2:
            center_lat = float(project_coordinates[0])
            center_lng = float(project_coordinates[1])
            logger.info(f"Using stored project center point for archaeological analysis: lat={center_lat}, lng={center_lng}")
        else:
            # Fallback to calculating from AOI features if projectCoordinates not available
            logger.info("No projectCoordinates found, calculating from AOI features for archaeological analysis")
            
            # Get AOI features from the project document
            aoi_features = project_data.get("aoiFeatures", [])
            if not aoi_features:
                raise HTTPException(status_code=404, detail="No AOI features found for project and no project coordinates available.")

            # Deserialize geometry from JSON strings back to objects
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

            # Calculate center point from all AOI geometries (excluding exclusion features)
            all_geometries = []
            for feature in deserialized_features:
                # Skip only features explicitly marked as exclusion
                feature_type = feature.get("properties", {}).get("epsaFeatureType")
                if feature_type == "exclusion":
                    continue
                # Include all other features (including those without epsaFeatureType property)
                geom = shape(feature["geometry"])
                all_geometries.append(geom)

            if not all_geometries:
                raise HTTPException(status_code=404, detail="No boundary AOI features found for center calculation.")

            # Union all geometries and get centroid
            combined_geom = unary_union(all_geometries)
            center_point = combined_geom.centroid
            center_lat = center_point.y
            center_lng = center_point.x
            logger.info(f"Calculated center point from AOI for archaeological analysis: lat={center_lat}, lng={center_lng}")

        # Convert buffer from miles to meters (1 mile = 1609.344 meters)
        buffer_meters = request.buffer_miles * 1609.344

        admin1_code = extract_admin1_code(project_data)
        coverage = dataset_coverage_resolver.resolve("US", "archaeological", admin1_code)
        nrhp_table = section_data_source_resolver.get_table_sync(
            "US",
            "environmental_due_diligence",
            "nrhp",
        )
        state_table = None
        if coverage.state.is_covered:
            state_table = section_data_source_resolver.get_table_sync(
                "US",
                "environmental_due_diligence",
                "state_archaeological",
            )

        try:
            with get_db_connection() as conn:
                raw_features, state_status = collect_archaeological_features(
                    conn,
                    nrhp_table=nrhp_table,
                    state_table=state_table,
                    admin1_code=admin1_code,
                    lat=center_lat,
                    lng=center_lng,
                    buffer_meters=buffer_meters,
                )
        except Exception as e:
            logger.error(f"Database query error: {str(e)}")
            raise HTTPException(
                status_code=500,
                detail="Error accessing archaeological sites database"
            )

        site_features = []
        for feature in raw_features:
            props = dict(feature.get("properties") or {})
            if props.get("source"):
                props["source"] = display_source_name(props.get("source"))
            site_features.append(
                HistoricSiteFeature(
                    geometry=feature.get("geometry", {}),
                    properties=props,
                    type="Feature",
                )
            )

        national_features, state_features = split_archaeological_features(raw_features)
        analysis_summary = build_archaeological_analysis_summary(
            buffer_miles=request.buffer_miles,
            national_count=len(national_features),
            state_count=len(state_features),
            state_sources=unique_sources(state_features),
            state_status=state_status,
            admin1_code=admin1_code,
        )

        return ArchaeologicalAnalysisResponse(
            site_features=site_features,
            analysis_summary=analysis_summary,
            state_dataset=state_status,
            state_code=admin1_code,
            national_count=len(national_features),
            state_count=len(state_features),
        )

    except Exception as e:
        logger.error(f"Error in archaeological analysis: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))

async def analyze_fema_flood_zones(
    request: FEMAAnalysisRequest
) -> FEMAAnalysisResponse:
    """
    Analyze FEMA flood zones within the project area with detailed database table data.
    """
    try:
        # Get project data
        project_data = await DatabaseService.get_document("projects", request.project_id)
        if not project_data:
            raise HTTPException(status_code=404, detail=f"Project {request.project_id} not found")

        # Check if constraint map exists
        constraint_map = project_data.get('constraintMap', {})
        if not constraint_map:
            raise HTTPException(
                status_code=400, 
                detail="Constraint map data not found. Please generate the constraint map analysis first."
            )

        # Extract FEMA flood zone data from constraintMap
        total_flood_zone_acres = float(constraint_map.get('areasAcres', {}).get('floodlands', 0))
        
        geojson_data = await _load_constraint_geojson_from_storage(constraint_map)
        if geojson_data and 'features' in geojson_data:
            flood_zone_features = [
                {
                    **feature,
                    'geometry': json.loads(feature['geometry']) if isinstance(feature['geometry'], str) else feature['geometry']
                }
                for feature in geojson_data['features']
                if feature.get('properties', {}).get('constraintType') == 'floodlands'
            ] 

        # Generate analysis summary based on findings
        if total_flood_zone_acres > 0:
            analysis_summary = (
                f"Based on the project's constraint map analysis, EPSA has reviewed the FEMA flood zone dataset "
                f"for the project site and identified that the proposed site contains {total_flood_zone_acres:.2f} acres of "
                f"flood zones within the project boundary. The figure illustrates the presence of flood zones on the proposed site."
            )
        else:
            analysis_summary = (
                f"Based on the project's constraint map analysis, EPSA has reviewed the FEMA flood zone dataset "
                f"for the project site and identified that <b>no</b> flood zones are present within the project boundary."
            )

        return FEMAAnalysisResponse(
            total_acres=total_flood_zone_acres,
            features=flood_zone_features,
            analysis_summary=analysis_summary
        )

    except Exception as e:
        logger.error(f"Error in FEMA flood analysis: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))

async def analyze_conservation_easements(
    request: ConservationAnalysisRequest
) -> ConservationAnalysisResponse:
    """
    Analyze conservation easements and protected lands within a buffer around the project center.
    """
    try:
        # Get project data from Firebase
        project_data = await DatabaseService.get_document("projects", request.project_id)
        if not project_data:
            raise HTTPException(status_code=404, detail=f"Project {request.project_id} not found")

        # Get center point from projectCoordinates if available
        project_coordinates = project_data.get("projectCoordinates")
        if project_coordinates and len(project_coordinates) == 2:
            center_lat = float(project_coordinates[0])
            center_lng = float(project_coordinates[1])
            logger.info(f"Using stored project center point for conservation analysis: lat={center_lat}, lng={center_lng}")
        else:
            # Fallback to calculating from AOI features if projectCoordinates not available
            logger.info("No projectCoordinates found, calculating from AOI features for conservation analysis")
            
            # Get AOI features from the project document
            aoi_features = project_data.get("aoiFeatures", [])
            if not aoi_features:
                raise HTTPException(status_code=404, detail="No AOI features found for project and no project coordinates available.")

            # Deserialize geometry from JSON strings back to objects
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

            # Calculate center point from all AOI geometries (excluding exclusion features)
            all_geometries = []
            for feature in deserialized_features:
                # Skip only features explicitly marked as exclusion
                feature_type = feature.get("properties", {}).get("epsaFeatureType")
                if feature_type == "exclusion":
                    continue
                # Include all other features (including those without epsaFeatureType property)
                geom = shape(feature["geometry"])
                all_geometries.append(geom)

            if not all_geometries:
                raise HTTPException(status_code=404, detail="No boundary AOI features found for center calculation.")

            # Union all geometries and get centroid
            combined_geom = unary_union(all_geometries)
            center_point = combined_geom.centroid
            center_lat = center_point.y
            center_lng = center_point.x
            logger.info(f"Calculated center point from AOI for conservation analysis: lat={center_lat}, lng={center_lng}")

        # Convert buffer from miles to meters (1 mile = 1609.344 meters)
        buffer_meters = request.buffer_miles * 1609.344

        nced_table = section_data_source_resolver.get_table_sync(
            "US",
            "environmental_due_diligence",
            "nced",
        )

        # Query PostGIS for ALL conservation easement features within the buffer
        conservation_query = text(f"""
            WITH center_point AS (
                SELECT ST_SetSRID(ST_MakePoint(:lng, :lat), 4326) AS geom
            ),
            buffer_area AS (
                SELECT ST_Transform(ST_Buffer(ST_Transform(geom, 3857), :buffer_meters), 4326) AS geom
                FROM center_point
            ),
            easements_in_buffer AS (
                SELECT 
                    nced.*,
                    ST_Intersection(nced.geometry, buffer_area.geom) as clipped_geom,
                    ROUND((ST_Distance(
                        ST_Transform(center_point.geom, 3857),
                        ST_Transform(nced.geometry, 3857)
                    ) / 1609.344)::numeric, 2) as distance_miles
                FROM {nced_table} nced
                CROSS JOIN center_point
                CROSS JOIN buffer_area
                WHERE ST_Intersects(nced.geometry, buffer_area.geom)
                ORDER BY ST_Distance(
                    ST_Transform(center_point.geom, 3857),
                    ST_Transform(nced.geometry, 3857)
                )
            )
            SELECT jsonb_build_object(
                'type', 'FeatureCollection',
                'features', COALESCE(jsonb_agg(
                    jsonb_build_object(
                        'type', 'Feature',
                        'geometry', ST_AsGeoJSON(eib.clipped_geom)::jsonb,
                        'properties', jsonb_build_object(
                            'site_name', eib.site_name,
                            'year_est', eib.year_est,
                            'esmt_acres', eib.esmt_acres,
                            'county', eib.county,
                            'state', eib.state,
                            'public_access', eib.public_access,
                            'esmt_holder_name', eib.esmt_holder_name,
                            'esmt_holder_type', eib.esmt_holder_type,
                            'esmt_purpose', eib.esmt_purpose,
                            'gap_code', eib.gap_code,
                            'own_type', eib.own_type,
                            'data_source', eib.data_source,
                            'data_agg', eib.data_agg,
                            'co_esmt_holder1', eib.co_esmt_holder1,
                            'co_esmt_holder2', eib.co_esmt_holder2,
                            'esmt_duration', eib.esmt_duration,
                            'esmt_term', eib.esmt_term,
                            'data_provider', eib.data_provider,
                            'iucn_code', eib.iucn_code,
                            'distance_miles', eib.distance_miles,
                            'constraintType', 'conservation_easement'
                        )
                    )
                    ORDER BY eib.distance_miles
                ), '[]'::jsonb)
            )
            FROM easements_in_buffer eib;
        """)

        try:
            with get_db_connection() as conn:
                # Execute conservation easement query
                conservation_result = conn.execute(
                    conservation_query,
                    {
                        "lat": center_lat,
                        "lng": center_lng,
                        "buffer_meters": buffer_meters
                    }
                )
                conservation_data = conservation_result.scalar()

        except Exception as e:
            logger.error(f"Database query error: {str(e)}")
            # If the conservation tables don't exist, return empty results with a note
            return ConservationAnalysisResponse(
                conservation_features=[],
                analysis_summary=f"Conservation easement database is not yet available. Analysis was performed for a {request.buffer_miles}-mile buffer around the project center point."
            )

        # Parse conservation easement results
        conservation_features = []
        if conservation_data and conservation_data.get("features"):
            for feature in conservation_data["features"]:
                conservation_features.append(ConservationEasementFeature(
                    geometry=feature.get("geometry", {}),
                    properties=feature.get("properties", {}),
                    type="Feature"
                ))

        # Generate analysis summary based on conservation easements found
        total_easements_count = len(conservation_features)
        
        if total_easements_count > 0:
            analysis_summary = (
                f"A conservation easement is a legal agreement that restricts certain types of "
                f"development or land use to preserve the land's conservation values. EPSA conducted a "
                f"comprehensive review using the National Conservation Easement Database, which "
                f"identified {total_easements_count} easements within a {request.buffer_miles}-mile radius of the project center."
            )
        else:
            analysis_summary = (
                f"A conservation easement is a legal agreement that restricts certain types of "
                f"development or land use to preserve the land's conservation values. EPSA conducted a "
                f"comprehensive review using the National Conservation Easement Database, which "
                f"identified <b>no</b> easements within a {request.buffer_miles}-mile radius of the project center. However, it is "
                f"recommended to conduct a detailed title search to verify the absence of easements, "
                f"encroachments, or other restrictions that could potentially impact the project. Additionally, it "
                f"is advisable to consult with the relevant local authorities to ensure compliance with any "
                f"county or state regulatory policies."
            )

        return ConservationAnalysisResponse(
            conservation_features=conservation_features,
            analysis_summary=analysis_summary
        )

    except Exception as e:
        logger.error(f"Error in conservation analysis: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))

async def analyze_hurricanes(
    request: HurricaneAnalysisRequest
) -> HurricaneAnalysisResponse:
    """
    Analyze hurricane storm data within a buffer around the project center using NOAA Hurricane Database.
    """
    try:
        # Get project data from Firebase
        project_data = await DatabaseService.get_document("projects", request.project_id)
        if not project_data:
            raise HTTPException(status_code=404, detail=f"Project {request.project_id} not found")

        # Get center point from projectCoordinates if available
        project_coordinates = project_data.get("projectCoordinates")
        if project_coordinates and len(project_coordinates) == 2:
            center_lat = float(project_coordinates[0])
            center_lng = float(project_coordinates[1])
            logger.info(f"Using stored project center point for hurricane analysis: lat={center_lat}, lng={center_lng}")
        else:
            # Fallback to calculating from AOI features if projectCoordinates not available
            logger.info("No projectCoordinates found, calculating from AOI features for hurricane analysis")
            
            # Get AOI features from the project document
            aoi_features = project_data.get("aoiFeatures", [])
            if not aoi_features:
                raise HTTPException(status_code=404, detail="No AOI features found for project and no project coordinates available.")

            # Deserialize geometry from JSON strings back to objects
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

            # Calculate center point from all AOI geometries (excluding exclusion features)
            all_geometries = []
            for feature in deserialized_features:
                # Skip only features explicitly marked as exclusion
                feature_type = feature.get("properties", {}).get("epsaFeatureType")
                if feature_type == "exclusion":
                    continue
                # Include all other features (including those without epsaFeatureType property)
                geom = shape(feature["geometry"])
                all_geometries.append(geom)

            if not all_geometries:
                raise HTTPException(status_code=404, detail="No boundary AOI features found for center calculation.")

            # Union all geometries and get centroid
            combined_geom = unary_union(all_geometries)
            center_point = combined_geom.centroid
            center_lat = center_point.y
            center_lng = center_point.x
            logger.info(f"Calculated center point from AOI for hurricane analysis: lat={center_lat}, lng={center_lng}")

        # Convert buffer distance to meters based on unit
        if request.buffer_unit.lower() in ["nautical miles", "nautical mile", "nm"]:
            # 1 nautical mile = 1852 meters
            buffer_meters = request.buffer_distance * 1852
        elif request.buffer_unit.lower() in ["miles", "mile", "mi"]:
            # 1 mile = 1609.344 meters  
            buffer_meters = request.buffer_distance * 1609.344
        else:
            # Default to nautical miles if unit not recognized
            logger.warning(f"Unrecognized buffer unit: {request.buffer_unit}, defaulting to nautical miles")
            buffer_meters = request.buffer_distance * 1852

        # Prepare payload for NOAA Hurricane API
        noaa_payload = {
            "aoi": f"SRID=4326;POINT ({center_lng} {center_lat})",
            "buffer": int(buffer_meters)
        }

        # Call NOAA Hurricane API
        noaa_url = "https://coast.noaa.gov/hurricanes/api/v1/search/stormsByAOI"
        
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                logger.info(f"Calling NOAA Hurricane API with payload: {noaa_payload}")
                response = await client.post(noaa_url, json=noaa_payload)
                response.raise_for_status()
                hurricane_data = response.json()
                
        except httpx.HTTPError as e:
            logger.error(f"Error calling NOAA Hurricane API: {str(e)}")
            raise HTTPException(
                status_code=500,
                detail=f"Error retrieving hurricane data from NOAA API: {str(e)}"
            )
        except Exception as e:
            logger.error(f"Unexpected error calling NOAA Hurricane API: {str(e)}")
            raise HTTPException(
                status_code=500,
                detail="Error retrieving hurricane data from external service"
            )

        # Extract storms from nested response structure
        # NOAA API returns: {"data": {"message": "Success", "storms": [...]}}
        all_storms = []
        if hurricane_data and isinstance(hurricane_data, dict):
            data_section = hurricane_data.get('data', {})
            all_storms = data_section.get('storms', []) if isinstance(data_section, dict) else []
        
        # Filter storms to last 20 years
        current_year = datetime.now().year
        cutoff_year = current_year - 20
        storms = []
        
        for storm in all_storms:
            # Check if storm is from the last 20 years using yearsInAOI field
            years_in_aoi = storm.get('yearsInAOI', [])
            if years_in_aoi and isinstance(years_in_aoi, list):
                # Check if any year in yearsInAOI is within last 20 years
                for year in years_in_aoi:
                    try:
                        if int(year) >= cutoff_year:
                            storms.append(storm)
                            break  # Found a qualifying year, add storm and break
                    except (ValueError, TypeError):
                        continue
            else:
                # Fallback to checking individual year field if yearsInAOI is not available
                try:
                    storm_year = int(storm.get('year', 0))
                    if storm_year >= cutoff_year:
                        storms.append(storm)
                except (ValueError, TypeError):
                    continue

        # Generate analysis summary
        total_storms = len(storms)
        
        if total_storms > 0:
            # Get unique years for summary from raw storm data
            years = []
            for storm in storms:
                try:
                    year = int(storm.get("year", 0))
                    if year > 0:
                        years.append(year)
                except (ValueError, TypeError):
                    continue
            years = sorted(list(set(years)))
            year_range = f"{min(years)}-{max(years)}" if len(years) > 1 else str(years[0]) if years else "various years"
            
            analysis_summary = (
                f"Hurricane risk assessment is crucial for infrastructure planning and emergency preparedness. "
                f"Using the NOAA Hurricane Database, EPSA identified {total_storms} hurricane storm {'track' if total_storms == 1 else 'tracks'} "
                f"within a {request.buffer_distance}-{request.buffer_unit.lower()} radius of the project center from {year_range} "
                f"(filtered to show only storms from the last 20 years: {cutoff_year}-{current_year}). "
                f"This analysis helps assess the recent historical hurricane exposure and potential risk to the proposed project site."
            )
        else:
            analysis_summary = (
                f"Hurricane risk assessment is crucial for infrastructure planning and emergency preparedness. "
                f"Using the NOAA Hurricane Database, EPSA found <b>no</b> hurricane storm tracks within a "
                f"{request.buffer_distance}-{request.buffer_unit.lower()} radius of the project center "
                f"(filtered to show only storms from the last 20 years: {cutoff_year}-{current_year}). "
                f"While this indicates lower recent historical hurricane exposure, it is recommended to consider "
                f"broader regional hurricane patterns and climate projections for comprehensive risk assessment."
            )

        return HurricaneAnalysisResponse(
            storms=storms,
            total_storms=total_storms,
            buffer_distance=request.buffer_distance,
            buffer_unit=request.buffer_unit,
            analysis_summary=analysis_summary
        )

    except Exception as e:
        logger.error(f"Error in hurricane analysis: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))


# NLCD class codes from the Annual NLCD 2025 raster attribute table.
NLCD_LAND_COVER_CLASSES = {
    11: ("Open Water", "#466B9F"),
    12: ("Perennial Ice/Snow", "#D1DEF8"),
    21: ("Developed, Open Space", "#DEC5C5"),
    22: ("Developed, Low Intensity", "#D99282"),
    23: ("Developed, Medium Intensity", "#EB0000"),
    24: ("Developed, High Intensity", "#AB0000"),
    31: ("Barren Land", "#B3AC9F"),
    41: ("Deciduous Forest", "#68AB5F"),
    42: ("Evergreen Forest", "#1C5F2C"),
    43: ("Mixed Forest", "#B5C58F"),
    52: ("Shrub/Scrub", "#CCB879"),
    71: ("Grassland/Herbaceous", "#DFDFC2"),
    81: ("Pasture/Hay", "#DCD939"),
    82: ("Cultivated Crops", "#AB6C28"),
    90: ("Woody Wetlands", "#B8D9EB"),
    95: ("Emergent Herbaceous Wetlands", "#6C9FB8"),
}


class LandCoverAnalysisRequest(BaseModel):
    project_id: str


class LandCoverClassRow(BaseModel):
    class_code: int
    class_name: str
    acres: float
    percentage: float
    color: str


class LandCoverAnalysisResponse(BaseModel):
    total_acres: float
    classes: List[LandCoverClassRow]
    features: List[WetlandFeature]
    analysis_summary: str
    source: str = "USGS Annual NLCD 2025"


def _project_aoi_geometry(project_data: Dict[str, Any]) -> Dict[str, Any]:
    """Union non-exclusion AOI polygons into one GeoJSON geometry."""
    aoi_value = (
        project_data.get("aoiFeatures")
        or project_data.get("aoi_features")
        or project_data.get("aoiGeoJSON")
    )
    if isinstance(aoi_value, dict) and aoi_value.get("type") in ("Polygon", "MultiPolygon"):
        return aoi_value

    features: List[Any] = []
    if isinstance(aoi_value, dict) and aoi_value.get("type") == "FeatureCollection":
        features = aoi_value.get("features") or []
    elif isinstance(aoi_value, list):
        features = aoi_value

    geoms = []
    for feature in features:
        if not isinstance(feature, dict):
            continue
        props = feature.get("properties") or {}
        if props.get("epsaFeatureType") == "exclusion":
            continue
        geom = feature.get("geometry") if feature.get("type") == "Feature" or "geometry" in feature else feature
        if isinstance(geom, str):
            try:
                geom = json.loads(geom)
            except json.JSONDecodeError:
                continue
        if not isinstance(geom, dict) or geom.get("type") not in ("Polygon", "MultiPolygon"):
            continue
        try:
            geoms.append(shape(geom))
        except Exception:
            continue

    if not geoms:
        raise HTTPException(status_code=404, detail="No AOI polygon found for land cover analysis.")

    combined = unary_union(geoms)
    if combined.is_empty:
        raise HTTPException(status_code=404, detail="AOI geometry is empty.")
    return mapping(combined)


def _land_cover_summary(classes: List[LandCoverClassRow], total_acres: float) -> str:
    if not classes or total_acres <= 0:
        return (
            "Based on the USGS Annual National Land Cover Database (2025), EPSA found no classified "
            "land cover pixels intersecting the project boundary."
        )
    top = classes[0]
    others = classes[1:3]
    extra = ""
    if others:
        extra = " Other notable classes include " + ", ".join(
            f"{row.class_name} ({row.percentage:.1f}%)" for row in others
        ) + "."
    return (
        f"Based on the USGS Annual National Land Cover Database (2025), the dominant land cover class within "
        f"the project boundary is {top.class_name} ({top.percentage:.1f}%, {top.acres:.2f} acres).{extra} "
        f"The figure shows land cover clipped to the project area."
    )


async def analyze_land_cover(request: LandCoverAnalysisRequest) -> LandCoverAnalysisResponse:
    """Clip the NLCD land cover raster to the project AOI and summarize class acres."""
    project_data = await DatabaseService.get_document("projects", request.project_id)
    if not project_data:
        raise HTTPException(status_code=404, detail=f"Project {request.project_id} not found")

    aoi_geom = _project_aoi_geometry(project_data)
    land_cover_table = section_data_source_resolver.get_table_sync(
        "US",
        "environmental_due_diligence",
        "land_cover",
    )

    query = text(f"""
        WITH aoi AS (
            SELECT ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(:geom_json), 4326)) AS geom
        ),
        clipped AS (
            SELECT ST_Clip(
                CASE WHEN ST_SRID(t.rast) = 0 THEN ST_SetSRID(t.rast, 5070) ELSE t.rast END,
                CASE
                    WHEN COALESCE(NULLIF(ST_SRID(t.rast), 0), 5070) = 4326 THEN a.geom
                    ELSE ST_Transform(a.geom, COALESCE(NULLIF(ST_SRID(t.rast), 0), 5070))
                END,
                TRUE
            ) AS rast
            FROM {land_cover_table} t, aoi a
            WHERE COALESCE(t.year, 2025) = 2025
              AND t.rast && CASE
                    WHEN COALESCE(NULLIF(ST_SRID(t.rast), 0), 5070) = 4326 THEN a.geom
                    ELSE ST_Transform(a.geom, COALESCE(NULLIF(ST_SRID(t.rast), 0), 5070))
                  END
              AND ST_Intersects(
                    CASE WHEN ST_SRID(t.rast) = 0 THEN ST_SetSRID(t.rast, 5070) ELSE t.rast END,
                    CASE
                        WHEN COALESCE(NULLIF(ST_SRID(t.rast), 0), 5070) = 4326 THEN a.geom
                        ELSE ST_Transform(a.geom, COALESCE(NULLIF(ST_SRID(t.rast), 0), 5070))
                    END
                  )
        ),
        dumped AS (
            SELECT (dp).val::int AS class_code, (dp).geom AS geom
            FROM clipped, LATERAL ST_DumpAsPolygons(rast, 1) AS dp
            WHERE (dp).val > 0
        ),
        dissolved AS (
            SELECT class_code, ST_Union(geom) AS geom
            FROM dumped
            GROUP BY class_code
        )
        SELECT
            class_code,
            ST_Area(ST_Transform(
                CASE WHEN ST_SRID(geom) = 0 THEN ST_SetSRID(geom, 5070) ELSE geom END,
                5070
            )) * 0.000247105 AS acres,
            ST_AsGeoJSON(
                ST_Transform(
                    ST_SimplifyPreserveTopology(
                        CASE WHEN ST_SRID(geom) = 0 THEN ST_SetSRID(geom, 5070) ELSE geom END,
                        CASE WHEN COALESCE(NULLIF(ST_SRID(geom), 0), 5070) = 4326 THEN 0.00005 ELSE 15 END
                    ),
                    4326
                )
            ) AS geojson
        FROM dissolved
        ORDER BY acres DESC
    """)

    classes: List[LandCoverClassRow] = []
    features: List[WetlandFeature] = []
    try:
        with get_db_connection() as db:
            db.execute(text("SET LOCAL statement_timeout = '60000'"))
            rows = db.execute(query, {"geom_json": json.dumps(aoi_geom)}).mappings().all()
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Land cover query failed: {e}")
        raise HTTPException(status_code=500, detail=f"Land cover analysis failed: {e}")

    raw_rows = []
    for row in rows:
        acres = float(row["acres"] or 0)
        if acres <= 0:
            continue
        code = int(row["class_code"])
        name, color = NLCD_LAND_COVER_CLASSES.get(code, (f"Class {code}", "#808080"))
        raw_rows.append((code, name, color, acres, row["geojson"]))

    total_acres = sum(item[3] for item in raw_rows)
    for code, name, color, acres, geojson in raw_rows:
        percentage = (acres / total_acres * 100.0) if total_acres else 0.0
        classes.append(
            LandCoverClassRow(
                class_code=code,
                class_name=name,
                acres=round(acres, 2),
                percentage=round(percentage, 1),
                color=color,
            )
        )
        geometry = None
        if isinstance(geojson, str):
            try:
                geometry = json.loads(geojson)
            except json.JSONDecodeError:
                geometry = None
        elif isinstance(geojson, dict):
            geometry = geojson
        if geometry:
            features.append(
                WetlandFeature(
                    geometry=geometry,
                    properties={
                        "class_code": code,
                        "class_name": name,
                        "acres": round(acres, 2),
                        "percentage": round(percentage, 1),
                        "fillColor": color,
                        "fillOpacity": 0.85,
                    },
                )
            )

    total_acres = round(total_acres, 2)
    return LandCoverAnalysisResponse(
        total_acres=total_acres,
        classes=classes,
        features=features,
        analysis_summary=_land_cover_summary(classes, total_acres),
    )


class CroplandAnalysisRequest(BaseModel):
    project_id: str


async def analyze_cropland(request: CroplandAnalysisRequest) -> LandCoverAnalysisResponse:
    """Clip the cropland raster to the project AOI and summarize class acres."""
    from app.services.cdl_analysis import CDL_YEAR, classes_from_code_acres, cropland_summary

    project_data = await DatabaseService.get_document("projects", request.project_id)
    if not project_data:
        raise HTTPException(status_code=404, detail=f"Project {request.project_id} not found")

    aoi_geom = _project_aoi_geometry(project_data)
    crop_land_table = section_data_source_resolver.get_table_sync(
        "US",
        "environmental_due_diligence",
        "crop_land",
    )

    # crop_land stores EPSG:4326 pixels with SRID 0. The GiST index is on rast,
    # so the bbox test compares against the AOI with that same unset SRID.
    query = text(f"""
        WITH aoi AS (
            SELECT ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(:geom_json), 4326)) AS geom
        ),
        clipped AS (
            SELECT ST_Clip(
                CASE WHEN ST_SRID(t.rast) = 0 THEN ST_SetSRID(t.rast, 4326) ELSE t.rast END,
                CASE
                    WHEN COALESCE(NULLIF(ST_SRID(t.rast), 0), 4326) = 4326 THEN a.geom
                    ELSE ST_Transform(a.geom, ST_SRID(t.rast))
                END,
                TRUE
            ) AS rast
            FROM {crop_land_table} t, aoi a
            WHERE COALESCE(t.year, 2025) = 2025
              AND t.rast && CASE
                    WHEN COALESCE(NULLIF(ST_SRID(t.rast), 0), 4326) = 4326 THEN ST_SetSRID(a.geom, 0)
                    ELSE ST_Transform(a.geom, ST_SRID(t.rast))
                  END
              AND ST_Intersects(
                    CASE WHEN ST_SRID(t.rast) = 0 THEN ST_SetSRID(t.rast, 4326) ELSE t.rast END,
                    CASE
                        WHEN COALESCE(NULLIF(ST_SRID(t.rast), 0), 4326) = 4326 THEN a.geom
                        ELSE ST_Transform(a.geom, ST_SRID(t.rast))
                    END
                  )
        ),
        dumped AS (
            SELECT (dp).val::int AS class_code, (dp).geom AS geom
            FROM clipped, LATERAL ST_DumpAsPolygons(rast, 1) AS dp
            WHERE (dp).val > 0
        ),
        dissolved AS (
            SELECT class_code, ST_Union(geom) AS geom
            FROM dumped
            GROUP BY class_code
        )
        SELECT
            class_code,
            ST_Area(ST_Transform(
                CASE WHEN ST_SRID(geom) = 0 THEN ST_SetSRID(geom, 4326) ELSE geom END,
                5070
            )) * 0.000247105 AS acres,
            ST_AsGeoJSON(
                ST_Transform(
                    ST_SimplifyPreserveTopology(
                        CASE WHEN ST_SRID(geom) = 0 THEN ST_SetSRID(geom, 4326) ELSE geom END,
                        CASE WHEN COALESCE(NULLIF(ST_SRID(geom), 0), 4326) = 4326 THEN 0.00005 ELSE 15 END
                    ),
                    4326
                )
            ) AS geojson
        FROM dissolved
        ORDER BY acres DESC
    """)

    try:
        with get_db_connection() as db:
            db.execute(text("SET LOCAL statement_timeout = '120000'"))
            rows = db.execute(query, {"geom_json": json.dumps(aoi_geom)}).mappings().all()
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Cropland query failed: {e}")
        raise HTTPException(status_code=500, detail=f"Cropland analysis failed: {e}")

    code_rows = []
    for row in rows:
        acres = float(row["acres"] or 0)
        if acres <= 0:
            continue
        code_rows.append((int(row["class_code"]), acres, row["geojson"]))

    grouped, total_acres, feature_rows = classes_from_code_acres(code_rows)
    classes = [LandCoverClassRow(**row) for row in grouped]
    features = [
        WetlandFeature(geometry=feature["geometry"], properties=feature["properties"])
        for feature in feature_rows
    ]
    return LandCoverAnalysisResponse(
        total_acres=total_acres,
        classes=classes,
        features=features,
        analysis_summary=cropland_summary(grouped, total_acres),
        source=f"USDA NASS Cropland Data Layer {CDL_YEAR}",
    )





# ---------------------------------------------------------------------------
# DDR dataset tabs: state T&E species, mining & minerals, oil & gas wells,
# water wells. Each returns {analysis_summary, state_code, datasets: [...]}
# where every dataset carries its own table and map features.
# ---------------------------------------------------------------------------

# Search radius per tab (miles from the project center).
STATE_SPECIES_BUFFER_MILES = 5.0  # same as the federal critical habitat tab
MINING_BUFFER_MILES = 2.0
OIL_GAS_WELLS_BUFFER_MILES = 1.0
WATER_WELLS_BUFFER_MILES = 5.0  # USGS well network is sparse
WATER_WELLS_FALLBACK_MILES = 25.0  # nothing within 5 mi: report the nearest wells instead
WATER_WELLS_FALLBACK_COUNT = 5


def _project_site(project_data: Dict[str, Any]) -> tuple[float, float, Optional[Dict[str, Any]]]:
    """(lat, lng, AOI geometry) for a project; AOI is None when it cannot be built."""
    try:
        aoi = _project_aoi_geometry(project_data)
    except HTTPException:
        aoi = None
    coords = project_data.get("projectCoordinates")
    if coords and len(coords) == 2:
        return float(coords[0]), float(coords[1]), aoi
    if not aoi:
        raise HTTPException(status_code=404, detail="No project coordinates or AOI found for project.")
    centroid = shape(aoi).centroid
    return centroid.y, centroid.x, aoi


def _state_partition_has_rows(conn, table: str, admin1_code: str) -> bool:
    row = conn.execute(
        text(f"SELECT EXISTS (SELECT 1 FROM {table} WHERE admin1_code = :code)"),
        {"code": admin1_code},
    ).scalar()
    return bool(row)


def _query_dataset(
    spec,
    logical_key: str,
    *,
    lat: float,
    lng: float,
    aoi: Optional[Dict[str, Any]],
    buffer_miles: float,
    admin1_code: Optional[str] = None,
    state_level: bool = False,
    coverage_key: Optional[str] = None,
    source: Optional[str] = None,
    source_column: Optional[str] = None,
) -> Dict[str, Any]:
    """Query one dataset table and return its dataset_result payload.

    State tables (library layout) count as covered when the dataset library lists the
    state or the state partition holds rows; federal tables (flat layout, named by
    `source` or a per-row `source_column`) are covered when the query runs.
    """
    table = section_data_source_resolver.get_table_sync("US", "environmental_due_diligence", logical_key)
    try:
        with get_db_connection() as conn:
            if state_level:
                covered = bool(admin1_code) and (
                    dataset_coverage_resolver.resolve("US", coverage_key or "", admin1_code).state.is_covered
                    or _state_partition_has_rows(conn, table, admin1_code)
                )
                if not covered:
                    return sda.dataset_result(spec, [], status=UNAVAILABLE, buffer_miles=buffer_miles)
            raw = sda.query_dataset_features(
                conn,
                table,
                lat=lat,
                lng=lng,
                buffer_miles=buffer_miles,
                aoi_geometry=aoi,
                admin1_code=admin1_code if state_level else None,
                constraint_type=spec.constraint_type,
                layout="library" if state_level else "flat",
                source=source,
                source_column=source_column,
            )
    except Exception as e:
        logger.error(f"{spec.title} query failed on {table}: {e}")
        return sda.dataset_result(spec, [], status=UNAVAILABLE, buffer_miles=buffer_miles)
    return sda.dataset_result(spec, sda.normalize_features(spec, raw), status=COVERED, buffer_miles=buffer_miles)


async def _load_site(project_id: str) -> tuple[Dict[str, Any], float, float, Optional[Dict[str, Any]], Optional[str]]:
    project_data = await DatabaseService.get_document("projects", project_id)
    if not project_data:
        raise HTTPException(status_code=404, detail=f"Project {project_id} not found")
    lat, lng, aoi = _project_site(project_data)
    return project_data, lat, lng, aoi, extract_admin1_code(project_data)


async def analyze_state_species(project_id: str) -> Dict[str, Any]:
    _, lat, lng, aoi, admin1 = await _load_site(project_id)
    result = _query_dataset(
        sda.STATE_SPECIES, "state_species", lat=lat, lng=lng, aoi=aoi,
        buffer_miles=STATE_SPECIES_BUFFER_MILES, admin1_code=admin1,
        state_level=True, coverage_key="critical_hab_threatened_species",
    )
    return {
        "analysis_summary": sda.build_state_species_summary(result, admin1),
        "state_code": admin1,
        "datasets": [result],
    }


async def analyze_mining(project_id: str) -> Dict[str, Any]:
    _, lat, lng, aoi, admin1 = await _load_site(project_id)
    minerals = _query_dataset(
        sda.MINERAL_RESOURCES, "mineral_resources", lat=lat, lng=lng, aoi=aoi,
        buffer_miles=MINING_BUFFER_MILES, source="USGS Mineral Resources Data System (MRDS)",
    )
    mines = _query_dataset(
        sda.MINES, "mines", lat=lat, lng=lng, aoi=aoi, buffer_miles=MINING_BUFFER_MILES,
        admin1_code=admin1, state_level=True, coverage_key="mining",
    )
    return {
        "analysis_summary": sda.build_mining_summary(mines, minerals, admin1),
        "state_code": admin1,
        "datasets": [minerals, mines],
    }


async def analyze_oil_gas_wells(project_id: str) -> Dict[str, Any]:
    _, lat, lng, aoi, admin1 = await _load_site(project_id)
    result = _query_dataset(
        sda.OIL_GAS_WELLS, "oil_gas_wells", lat=lat, lng=lng, aoi=aoi,
        buffer_miles=OIL_GAS_WELLS_BUFFER_MILES, admin1_code=admin1,
        state_level=True, coverage_key="oil_and_gas_wells",
    )
    return {
        "analysis_summary": sda.build_oil_gas_wells_summary(result, admin1),
        "state_code": admin1,
        "datasets": [result],
    }


async def analyze_water_wells(project_id: str) -> Dict[str, Any]:
    _, lat, lng, aoi, admin1 = await _load_site(project_id)
    result = _query_dataset(
        sda.WATER_WELLS, "water_wells", lat=lat, lng=lng, aoi=aoi,
        buffer_miles=WATER_WELLS_BUFFER_MILES, source="USGS", source_column="agency_name",
    )
    if result["status"] == COVERED and not result["count"]:
        wider = _query_dataset(
            sda.WATER_WELLS, "water_wells", lat=lat, lng=lng, aoi=aoi,
            buffer_miles=WATER_WELLS_FALLBACK_MILES, source="USGS", source_column="agency_name",
        )
        if wider["count"]:
            result = sda.dataset_result(
                sda.WATER_WELLS, wider["features"][:WATER_WELLS_FALLBACK_COUNT],
                status=COVERED, buffer_miles=WATER_WELLS_FALLBACK_MILES,
            )
            result["nearest_fallback_from_miles"] = WATER_WELLS_BUFFER_MILES
    return {
        "analysis_summary": sda.build_water_wells_summary(result),
        "state_code": admin1,
        "datasets": [result],
    }
