"""
PDF Models

Standalone Pydantic models for PDF generation.
Extracted from reports.py to eliminate dependencies in modular processors.
"""

from pydantic import BaseModel, EmailStr, Field, validator
from typing import List, Optional, Union, Dict, Any
from enum import Enum

SHARE_EMAILS_MAX = 20
SHARE_MESSAGE_MAX_LEN = 2000

class ReportFormat(str, Enum):
    PDF = "pdf"
    DOCX = "docx"

class AISummary(BaseModel):
    intro_summary: Optional[str] = ""
    data_analysis: Optional[str] = ""
    recommendations: Optional[List[str]] = Field(default_factory=list)

class TableRow(BaseModel):
    mapUnitSymbol: str
    mapUnitName: str
    acresInAOI: float
    percentOfAOI: float
    rating: Optional[str] = "N/A"  # For corrosivity
    phValue: Optional[Union[float, str]] = "N/A"  # For pH
    hydricValue: Optional[Union[float, str]] = "N/A"  # For hydric
    kFactor: Optional[Union[float, str]] = "N/A"  # For k-factor
    floodingClass: Optional[str] = "N/A"  # For flooding

    @validator('phValue', 'kFactor', pre=True)
    def validate_numeric_or_na(cls, v):
        if v is None:
            return "N/A"
        return v

class TESpeciesTableRow(BaseModel):
    common_name: str
    scientific_name: Optional[str] = "-"
    species_code: Optional[str] = "-"
    vip_code: Optional[str] = "-"
    distance_miles: Optional[float] = 0.0

class ProtectedSpeciesTableRow(BaseModel):
    """For standalone Protected Species Analysis section - full species data"""
    common_name: str
    scientific_name: Optional[str] = "-"
    color: Optional[str] = "#FF0000"  # Color field for species visualization (matching map colors)
    distance_miles: Optional[float] = 0.0
    survey_phase: Optional[str] = "-"
    preferred_habitat: Optional[str] = "-"
    geographic_range: Optional[str] = "-"
    federal_status: Optional[str] = "-"
    state_status: Optional[str] = "-"
    listing_category: Optional[str] = "-"
    location: Optional[str] = "-"
    image_url: Optional[str] = None

class ArchaeologicalTableRow(BaseModel):
    property_name: str
    address: Optional[str] = "-"
    resource_type: Optional[str] = "-"
    inventory_class: Optional[str] = "-"
    site_number: Optional[str] = "-"
    distance_miles: Optional[float] = 0.0
    status: Optional[str] = "Unknown"
    # Additional fields for comprehensive PDF report
    certification_date: Optional[str] = "-"
    city: Optional[str] = "-"
    county: Optional[str] = "-"
    state: Optional[str] = "-"
    property_id: Optional[str] = "-"
    vicinity: Optional[str] = "-"
    is_nhl: Optional[str] = "-"
    num_of_contri_bldg: Optional[int] = 0
    num_of_contri_obj: Optional[int] = 0
    num_of_contri_sites: Optional[int] = 0
    num_of_contri_struct: Optional[int] = 0
    nara_url: Optional[str] = "-"
    source: Optional[str] = "-"

class ConservationTableRow(BaseModel):
    site_name: str
    esmt_holder_name: Optional[str] = "-"
    esmt_purpose: Optional[str] = "UNK"
    distance_miles: Optional[float] = 0.0
    # Additional comprehensive fields for PDF
    co_esmt_holder1: Optional[str] = "-"
    co_esmt_holder2: Optional[str] = "-"
    constraintType: Optional[str] = "-"
    county: Optional[str] = "-"
    state: Optional[str] = "-"
    data_agg: Optional[str] = "-"
    data_provider: Optional[str] = "-"
    data_source: Optional[str] = "-"
    esmt_acres: Optional[float] = 0.0
    esmt_duration: Optional[str] = "-"
    esmt_holder_type: Optional[str] = "-"
    esmt_term: Optional[str] = "-"
    gap_code: Optional[str] = "-"
    iucn_code: Optional[str] = "-"
    own_type: Optional[str] = "-"
    public_access: Optional[str] = "-"
    year_est: Optional[str] = "-"

class HurricaneTableRow(BaseModel):
    storm_id: str
    name: str
    category: str
    max_wind_speed: Optional[str] = "-"
    min_pressure: Optional[str] = "-"
    date_range: Optional[str] = "-"
    enso: Optional[str] = "-"
    years_in_aoi: Optional[List[int]] = Field(default_factory=list)
    months_in_aoi: Optional[List[int]] = Field(default_factory=list)
    categories_in_aoi: Optional[List[str]] = Field(default_factory=list)
    pressures_in_aoi: Optional[List[str]] = Field(default_factory=list)
    enso_in_aoi: Optional[List[str]] = Field(default_factory=list)
    basin_in_aoi: Optional[List[str]] = Field(default_factory=list)

class ZoningTableRow(BaseModel):
    zone_code: Optional[str] = "-"
    zone_name: Optional[str] = "-"
    zone_type: Optional[str] = "-"
    zone_sub_type: Optional[str] = "-"
    zone_guide: Optional[str] = "-"
    zone_link: Optional[str] = "-"

class EnergyProjectUse(BaseModel):
    use_name: str
    permission_type: str  # "as_of_right", "conditional", "prohibited"
    description: Optional[str] = ""

class EnergyProjectUses(BaseModel):
    as_of_right: List[str] = Field(default_factory=list)
    conditional_uses: List[str] = Field(default_factory=list)
    prohibited: List[str] = Field(default_factory=list)
    has_energy_uses: bool = False
    fallback_message: Optional[str] = None

class AHJInfo(BaseModel):
    name: str
    type: str
    source: str
    coordinates: Dict[str, float]
    distance_miles: Optional[float] = None  # set when no AHJ contains the site (source "nearest_ahj")

class FinancialIncentiveTableRow(BaseModel):
    layer_name: str
    layer_type: str  # "Low-Income Community" or "Energy Community"
    description: Optional[str] = "-"
    eligibility_criteria: Optional[str] = "-"
    incentive_type: Optional[str] = "-"

class FederalWetlandsTableRow(BaseModel):
    wetland_code: Optional[str] = "-"  # from 'attribute' field
    wetland_type: Optional[str] = "-"
    state: Optional[str] = "-"

class StateWetlandsTableRow(BaseModel):
    wetland_code: Optional[str] = "-"  # from 'attribute' field  
    wetland_type: Optional[str] = "-"
    state: Optional[str] = "-"

class FemaFloodTableRow(BaseModel):
    fld_zone: Optional[str] = "-"
    zone_subty: Optional[str] = "-"
    acres: Optional[str] = "-"
    percentage: Optional[str] = "-"

class LandCoverTableRow(BaseModel):
    class_name: Optional[str] = "-"
    acres: Optional[str] = "-"
    percentage: Optional[str] = "-"

class ConstraintAnalysisTableRow(BaseModel):
    constraint_type: str
    area_acres: float
    percentage_of_total: float
    setback_distance: Optional[float] = 0.0
    status: str  # "Included" or "Excluded"

class ConstraintMapData(BaseModel):
    total_area_acres: Optional[float] = 0
    buildable_area_acres: Optional[float] = 0
    buildable_percentage: Optional[float] = 0
    total_constraints_acres: Optional[float] = 0
    constraints_percentage: Optional[float] = 0
    analysis_summary: Optional[str] = ""
    constraint_breakdown: Optional[List[ConstraintAnalysisTableRow]] = None
    generated_at: Optional[str] = ""
    constraint_selections: Optional[Dict[str, bool]] = None
    setback_distances: Optional[Dict[str, float]] = None

class EnvironmentalData(BaseModel):
    total_acres: Optional[float] = 0
    description: Optional[str] = ""
    features_count: Optional[int] = 0
    critical_habitats_count: Optional[int] = 0
    sites_count: Optional[int] = 0
    conservation_easements_count: Optional[int] = 0
    # Hurricane-specific fields
    total_storms: Optional[int] = 0
    buffer_distance: Optional[float] = 0
    buffer_unit: Optional[str] = "miles"
    analysis_summary: Optional[str] = ""

class LandOwnershipTableRow(BaseModel):
    apn_pin: Optional[str] = "-"
    acres: Optional[Union[float, str]] = "-"
    adjacent_acres_same_owner: Optional[Union[float, str]] = "-"
    elevation: Optional[str] = "-"
    flood_zones: Optional[str] = "-"
    flood_zone_subtypes: Optional[str] = "-"
    owner: Optional[str] = "-"
    owner_address: Optional[str] = "-"
    location: Optional[str] = "-"
    county: Optional[str] = "-"
    municipality: Optional[str] = "-"
    county_link: Optional[str] = "-"
    total_market_value: Optional[Union[float, str]] = "-"
    land_market_value: Optional[Union[float, str]] = "-"
    improvements_market_value: Optional[Union[float, str]] = "-"
    sale_price: Optional[Union[float, str]] = "-"
    last_updated: Optional[str] = "-"
    land_cover: Optional[str] = "-"
    crop_cover: Optional[str] = "-"
    geometry_wkt: Optional[str] = None  # WKT geometry for parcel boundaries

class ParcelData(BaseModel):
    total_parcels: Optional[int] = 0
    analysis_summary: Optional[str] = ""
    parcels: Optional[List[LandOwnershipTableRow]] = None

class SolarResourceData(BaseModel):
    location_info: Dict[str, Any]
    solar_data: Dict[str, Any]
    data_source: str
    annual_ghi: float
    monthly_ghi: List[float]

class MeteoWindData(BaseModel):
    monthly_avg_speed: List[float]
    monthly_max_speed: List[float]
    predominant_direction: List[str]
    analysis_summary: str

class MeteoTemperatureData(BaseModel):
    monthly_avg_temp: List[float]
    monthly_max_temp: List[float]
    monthly_min_temp: List[float]
    analysis_summary: str

class MeteoPrecipitationData(BaseModel):
    monthly_rainfall: List[float]
    monthly_rainy_days: List[int]
    analysis_summary: str

class MeteoClearDaysData(BaseModel):
    monthly_clear_days: List[int]
    annual_sunshine_hours: int
    analysis_summary: str

class MeteoSeismicHazardRow(BaseModel):
    metric: str
    value: str

class MeteoSeismicHazardData(BaseModel):
    low_cont: Optional[float] = None
    high_cont: Optional[float] = None
    range_cont: Optional[str] = None
    risk_level: Optional[str] = None
    analysis_summary: str
    table_data: List[MeteoSeismicHazardRow] = []

class MeteoWindZoneData(BaseModel):
    basic_wind_speed_mph: Optional[float] = None
    risk_category: Optional[str] = None  # governing ASCE 7-22 Risk Category (I-IV)
    categories: List[Dict[str, Any]] = []  # per technology: technology, risk_category, mri_years, speed_mph
    analysis_summary: str
    table_data: List[MeteoSeismicHazardRow] = []

class MeteorologicalData(BaseModel):
    wind: MeteoWindData
    temperature: MeteoTemperatureData
    precipitation: MeteoPrecipitationData
    clearDays: MeteoClearDaysData
    seismicHazard: Optional[MeteoSeismicHazardData] = None
    windZone: Optional[MeteoWindZoneData] = None
    # Summary metrics
    avg_wind_speed: Optional[str] = None
    avg_temperature: Optional[str] = None
    annual_precipitation: Optional[str] = None

class FaaObstacleTableRow(BaseModel):
    name: Optional[str] = "-"
    obstacle_type: Optional[str] = "-"
    location: Optional[str] = "-"
    agl_height_ft: Optional[float] = None
    amsl_height_ft: Optional[float] = None
    lighting: Optional[str] = "-"
    marking: Optional[str] = "-"
    distance_miles: Optional[float] = None

class FccTvStationTableRow(BaseModel):
    name: Optional[str] = "-"
    call_sign: Optional[str] = "-"
    channel_number: Optional[int] = None
    power_kw: Optional[float] = None
    city: Optional[str] = "-"
    state: Optional[str] = "-"
    status: Optional[str] = "-"
    distance_miles: Optional[float] = None

class FccFmStationTableRow(BaseModel):
    name: Optional[str] = "-"
    call_sign: Optional[str] = "-"
    frequency_mhz: Optional[float] = None
    power_v_kw: Optional[float] = None
    power_h_kw: Optional[float] = None
    channel_number: Optional[int] = None
    city: Optional[str] = "-"
    state: Optional[str] = "-"
    distance_miles: Optional[float] = None

class FccAmStationTableRow(BaseModel):
    name: Optional[str] = "-"
    call_sign: Optional[str] = "-"
    frequency_khz: Optional[int] = None
    power_kw_day: Optional[float] = None
    power_kw_night: Optional[float] = None
    city: Optional[str] = "-"
    state: Optional[str] = "-"
    status: Optional[str] = "-"
    distance_miles: Optional[float] = None

class FccAsrTowerTableRow(BaseModel):
    asr_id: Optional[str] = "-"
    registration_number: Optional[str] = "-"
    file_number: Optional[str] = "-"
    faa_study: Optional[str] = "-"
    status: Optional[str] = "-"
    structure_type: Optional[str] = "-"
    overall_height_agl_m: Optional[float] = None
    structure_city: Optional[str] = "-"
    structure_county: Optional[str] = "-"
    distance_miles: Optional[float] = None

class FccTvStationsData(BaseModel):
    message: Optional[str] = ""
    total_towers: Optional[int] = 0
    total_tv_stations: Optional[int] = 0
    total_fm_stations: Optional[int] = 0
    total_am_stations: Optional[int] = 0
    total_asr_towers: Optional[int] = 0
    search_radius_miles: Optional[float] = 0
    tv_stations: Optional[List[FccTvStationTableRow]] = None
    fm_stations: Optional[List[FccFmStationTableRow]] = None
    am_stations: Optional[List[FccAmStationTableRow]] = None
    asr_towers: Optional[List[FccAsrTowerTableRow]] = None
    tvTableData: Optional[List[FccTvStationTableRow]] = None
    fmTableData: Optional[List[FccFmStationTableRow]] = None
    amTableData: Optional[List[FccAmStationTableRow]] = None
    asrTableData: Optional[List[FccAsrTowerTableRow]] = None

class FaaObstaclesData(BaseModel):
    message: Optional[str] = ""
    total_obstacles: Optional[int] = 0
    search_radius_miles: Optional[float] = 0
    obstacles: Optional[List[FaaObstacleTableRow]] = None
    tableData: Optional[List[FaaObstacleTableRow]] = None

class Subsection(BaseModel):
    name: str
    title: str
    tableData: Optional[List[TableRow]] = None
    environmentalData: Optional[EnvironmentalData] = None
    # New environmental table data fields
    teSpeciesTableData: Optional[List[TESpeciesTableRow]] = None
    archaeologicalTableData: Optional[List[ArchaeologicalTableRow]] = None
    conservationTableData: Optional[List[ConservationTableRow]] = None
    federalWetlandsTableData: Optional[List[FederalWetlandsTableRow]] = None
    stateWetlandsTableData: Optional[List[StateWetlandsTableRow]] = None
    femaFloodTableData: Optional[List[FemaFloodTableRow]] = None
    landCoverTableData: Optional[List[LandCoverTableRow]] = None
    protectedSpeciesTableData: Optional[List[ProtectedSpeciesTableRow]] = None
    # Land & ownership data
    parcelData: Optional[ParcelData] = None
    hurricaneTableData: Optional[List[HurricaneTableRow]] = None
    zoningTableData: Optional[List[ZoningTableRow]] = None
    aiSummary: Optional[AISummary] = None
    # Aviation and Communication Compliance data
    fccTvStationsData: Optional[FccTvStationsData] = None
    faaObstaclesData: Optional[FaaObstaclesData] = None
    screenshot: Optional[str] = None  # base64 encoded image
    secondaryScreenshot: Optional[str] = None  # e.g. state archaeological map
    # DDR dataset tabs (state T&E, mining, wells): [{title, status, columns, table_data}]
    datasetTables: Optional[List[Dict[str, Any]]] = None
    # FAA 14 CFR 77.9 notice criteria screen (aviation section)
    noticeCriteriaData: Optional[Dict[str, Any]] = None

class ExecutiveSummaryData(BaseModel):
    state_code: str
    overview: str
    quick_facts: List[str]
    energy_indicators: List[List[str]]
    power_mix: Dict[str, float]
    operational_capacity: Dict[str, float]

class CountySentimentData(BaseModel):
    county: str
    state: str
    explanation: str
    sentiment_analysis: str
    module_used: Optional[str] = None  # solar, bess, datacenter (optional; used for PDF ordering/display)
    overall_sentiment: Optional[str] = "Unknown"  # Positive, Negative, Neutral, or Unknown

class MultiCountySentimentData(BaseModel):
    """Wrapper for multiple counties - can be a single CountySentimentData or a list"""
    counties: List[CountySentimentData]

class SiteAccessData(BaseModel):
    nearestRoad: Dict[str, Any]
    nearestAirport: Dict[str, Any]
    nearestPort: Dict[str, Any]

class TopographyData(BaseModel):
    description: Optional[str] = ""
    tableData: Optional[List[Dict[str, Any]]] = None

class ServiceTerritoryTableRow(BaseModel):
    service_territory_name: Optional[str] = "-"
    utility_name: Optional[str] = "-"
    holding_company: Optional[str] = "-"
    service_area_sqmi: Optional[float] = 0.0
    color: Optional[str] = "#FF0000"  # Default red color
    type: Optional[str] = "-"
    regulated: Optional[str] = "-"
    coverage_percent: Optional[float] = 0.0
    customers: Optional[int] = 0
    summer_peak: Optional[float] = 0.0
    winter_peak: Optional[float] = 0.0
    address: Optional[str] = "-"
    website: Optional[str] = "-"

class DistributionLineTableRow(BaseModel):
    # Required fields from new schema
    owner_name: Optional[str] = "-"
    distance_from_edge: Optional[float] = 0.0
    
    # Common fields (with defaults if not present in raw_data)
    feeder_name: Optional[str] = None
    feeder_id: Optional[str] = None
    voltage_kv: Optional[float] = None
    hosting_capacity_kw: Optional[float] = None
    utility_name: Optional[str] = None
    id: Optional[str] = None
    state_code: Optional[str] = None
    substation: Optional[str] = None
    
    class Config:
        extra = "allow"  # Allow additional fields from raw_data to be preserved exactly


class BessDistributionLineTableRow(BaseModel):
    owner_name: Optional[str] = "-"
    category: Optional[str] = None
    sub_category: Optional[str] = None
    distance_from_edge: Optional[float] = 0.0

    class Config:
        extra = "allow"


class TransmissionLineTableRow(BaseModel):
    owner: Optional[str] = "-"
    voltage_kv: Optional[float] = 0.0
    line_type: Optional[str] = "-"
    structure_type: Optional[str] = "-"
    id: Optional[str] = "-"
    voltage_class: Optional[str] = "-"
    status: Optional[str] = "-"
    sub_1: Optional[str] = "-"
    sub_2: Optional[str] = "-"

class SubstationTableRow(BaseModel):
    """Substation data matching actual DB schema"""
    name: Optional[str] = "-"
    substation: Optional[str] = "-"  # Substation type
    operator: Optional[str] = "-"
    frequency: Optional[str] = "-"
    max_volt: Optional[float] = 0.0
    min_volt: Optional[float] = 0.0

class ElectricalInfrastructureData(BaseModel):
    county: Optional[str] = None
    state:  Optional[str] = None
    service_territories: Optional[List[ServiceTerritoryTableRow]] = None
    # Raw payload from geoprocessing.electrical_infra -> electricity_price_data
    # Kept as Dict for backward compatibility with stored report JSON.
    electricity_price_data: Optional[Dict[str, Any]] = None
    interconnection_queue: Optional[List[Dict[str, Any]]] = None
    distribution_lines: Optional[List[DistributionLineTableRow]] = None
    bess_distribution_lines: Optional[List[BessDistributionLineTableRow]] = None
    transmission_lines: Optional[List[TransmissionLineTableRow]] = None
    substations: Optional[List[SubstationTableRow]] = None
    analysis_summary: Optional[str] = ""
    total_service_territories: Optional[int] = 0
    total_distribution_lines: Optional[int] = 0
    total_bess_distribution_lines: Optional[int] = 0
    # Full-set BESS totals from a bounded report payload; None on older reports (count the rows instead).
    bess_distribution_joined: Optional[bool] = None
    bess_distribution_segment_count: Optional[int] = None
    bess_distribution_line_count: Optional[int] = None
    bess_distribution_table_line_count: Optional[int] = None
    bess_distribution_charging_segments: Optional[int] = None
    bess_distribution_discharging_segments: Optional[int] = None
    bess_distribution_other_segments: Optional[int] = None
    bess_distribution_charging_lines: Optional[int] = None
    bess_distribution_discharging_lines: Optional[int] = None
    bess_distribution_other_lines: Optional[int] = None
    bess_distribution_charging_table_lines: Optional[int] = None
    bess_distribution_discharging_table_lines: Optional[int] = None
    bess_distribution_other_table_lines: Optional[int] = None
    total_transmission_lines: Optional[int] = 0
    total_substations: Optional[int] = 0

class PVSystemData(BaseModel):
    dc_capacity_mw: float
    selected_module: Dict[str, Any]  # wattage, count, manufacturer, model
    ac_capacity_mw: float
    inverter_config: Dict[str, Any]  # type, count, individual_capacity_kw, total_capacity_mw
    dc_ac_ratio_achieved: float
    system_summary: Dict[str, Any]  # land_area_acres, land_utilization_ratio, dc_capacity_per_acre, system_efficiency

class EnergyYieldData(BaseModel):
    annual_energy_yield_kwh: float
    annual_energy_yield_mwh: float
    capacity_factor: float
    specific_yield_kwh_kwp: float
    monthly_production: List[Dict[str, Any]]  # month, ac_energy_kwh, poa_irradiance_kwh_m2
    performance_ratio: float
    pvwatts_parameters: Dict[str, Any]
    energy_summary: Dict[str, Any]

class ObservationEntry(BaseModel):
    section_name: str
    section_title: str
    observation: str
    sentiment: str  # "positive", "neutral", "negative"
    color: str  # "green", "yellow", "red"
    priority: int  # 1-3 (1 = highest priority)

class ObservationsData(BaseModel):
    observations: List[ObservationEntry]
    total_observations: int
    positive_count: int
    neutral_count: int
    negative_count: int
    generated_at: str

class Section(BaseModel):
    sectionName: str
    title: Optional[str] = None
    subsections: Optional[List[Subsection]] = None
    isoProcedureTimelineData: Optional[Dict[str, Any]] = None
    batterySizingData: Optional[Dict[str, Any]] = None
    executiveSummaryData: Optional[ExecutiveSummaryData] = None
    countySentimentData: Optional[CountySentimentData] = None  # For County Sentiment Analysis section (single county - legacy)
    multiCountySentimentData: Optional[MultiCountySentimentData] = None  # For County Sentiment Analysis section (multiple counties)
    siteAccessData: Optional[SiteAccessData] = None
    qualityOfLifeData: Optional[Dict[str, Any]] = None  # AreaVibes livability (Quality of Life section)
    feasibilityMatrixData: Optional[Dict[str, Any]] = None  # Land parcel feasibility score matrix
    environmentalData: Optional[EnvironmentalData] = None
    parcelData: Optional[ParcelData] = None  # For Land & Ownership Details section
    # Per-parcel highlighted screenshots (base64), index-aligned to parcelData.parcels
    parcelScreenshots: Optional[List[Optional[str]]] = None
    solarResourceData: Optional[SolarResourceData] = None  # For Solar Resource Assessment section
    meteorologyData: Optional[MeteorologicalData] = None  # For Meteorology Assessment section
    windZoneScreenshot: Optional[str] = None  # ASCE 7-22 basic wind speed map (meteorology)
    windZoneAltScreenshot: Optional[str] = None  # hybrids: the other technology's Risk Category
    femaNriData: Optional[Dict[str, Any]] = None  # FEMA National Risk Index data
    pvSystemData: Optional[PVSystemData] = None  # For PV System Design and Equipment section
    energyYieldData: Optional[EnergyYieldData] = None  # For Energy Yield Analysis section
    electricalInfrastructureData: Optional[ElectricalInfrastructureData] = None  # For Electrical Infrastructure section
    soilSurveyData: Optional[List[TableRow]] = None  # For Soil Survey section
    hurricaneTableData: Optional[List[HurricaneTableRow]] = None
    zoningTableData: Optional[List[ZoningTableRow]] = None
    zoneResourcesData: Optional[List[ZoningTableRow]] = None  # For Zone Resources table (single zone from API)
    energyProjectUses: Optional[EnergyProjectUses] = None  # For energy project filtering
    ahjInfo: Optional[AHJInfo] = None  # Authority Having Jurisdiction info
    financialIncentivesData: Optional[List[FinancialIncentiveTableRow]] = None
    opportunityZonesData: Optional[Dict[str, Any]] = None  # CDFI Opportunity Zones data
    constraintMapData: Optional[ConstraintMapData] = None  # For Constraint Map Analysis section
    screenshot: Optional[Union[str, List[str]]] = None  # base64 encoded image(s) - can be single string or array for multiple AOIs
    # Nearby Power Plants data
    powerPlantsData: Optional[Dict[str, Any]] = None  # normalized power plants payload
    powerPlantsScreenshot: Optional[str] = None
    # Nearby Gas Pipelines data
    gasPipelinesData: Optional[Dict[str, Any]] = None  # normalized gas pipelines payload
    gasPipelinesScreenshot: Optional[str] = None
    # Nearby Water Bodies data
    waterbodiesData: Optional[Dict[str, Any]] = None  # normalized water bodies payload
    waterbodiesScreenshot: Optional[str] = None
    waterWellsData: Optional[Dict[str, Any]] = None  # {"water_wells_analysis": {...}}
    waterWellsScreenshot: Optional[str] = None
    # Fiber Optics data
    fiberOpticsData: Optional[Dict[str, Any]] = None  # normalized fiber optics payload
    fiberOpticsScreenshot: Optional[str] = None
    # Additional screenshots for financial incentives
    lowIncomeScreenshot: Optional[str] = None  # Low-income community analysis screenshot
    energyCommunityScreenshot: Optional[str] = None  # Energy community analysis screenshot
    opportunityZonesScreenshot: Optional[str] = None  # CDFI Opportunity Zones screenshot
    # Existing Datacenters data
    existingDatacentersData: Optional[Dict[str, Any]] = None
    existingDatacentersScreenshot: Optional[str] = None
    # Additional screenshots for electrical infrastructure subsections
    serviceTerritoriesScreenshot: Optional[str] = None  # Service territories screenshot
    distributionLinesScreenshot: Optional[str] = None  # Distribution lines screenshot
    bessDistributionLinesScreenshot: Optional[str] = None  # legacy combined BESS distribution screenshot
    bessDistributionChargingScreenshot: Optional[str] = None
    bessDistributionDischargingScreenshot: Optional[str] = None
    transmissionLinesScreenshot: Optional[str] = None  # Transmission lines screenshot
    substationsScreenshot: Optional[str] = None  # Substations screenshot
    topographyData: Optional[TopographyData] = None
    # BESS static sections (title + long-form text from API)
    technologyOverviewData: Optional[Dict[str, Any]] = None
    observationsData: Optional[ObservationsData] = None  # For Observations section
    # Protected Species Analysis data
    protectedSpeciesTableData: Optional[List[ProtectedSpeciesTableRow]] = None
    protectedSpeciesData: Optional[Dict[str, Any]] = None  # For count and summary
    permittingData: Optional[Dict[str, Any]] = None  # For Permitting section
class ReportRequest(BaseModel):
    projectNo: str
    projectName: str
    location: str
    projectCapacity: Optional[str] = None  # e.g. "650 MWp / 500 MWac Solar"
    projectType: Optional[str] = None  # "solar", "bess", or "datacenter" (primary type)
    projectComponents: Optional[List[str]] = None  # hybrid: the other technologies, e.g. ["solar", "bess"]
    format: ReportFormat
    sections: List[Section]
    # Email sharing fields (optional)
    # Email sharing goes to members of the caller's organization only (enforced in
    # generate_report); these bounds stop it being used as a bulk mailer.
    shareEmails: Optional[List[EmailStr]] = Field(None, max_length=SHARE_EMAILS_MAX)
    shareMessage: Optional[str] = Field(None, max_length=SHARE_MESSAGE_MAX_LEN)
    # Company logo for cover page (optional)
    companyLogo: Optional[str] = None  # Base64 encoded logo image
    companyLogoName: Optional[str] = None  # Original filename of the logo
    # Claude-written text (ai_report_insights): project overview, scope, observations.
    aiInsights: Optional[Dict[str, Any]] = None

    @validator('projectName')
    def validate_project_name_filename_safe(cls, v):
        from app.utils.display_name_validation import (
            PROJECT_NAME_API_MAX_LEN,
            validate_filename_safe_display_name,
        )

        ok, err, s = validate_filename_safe_display_name(
            v,
            max_length=PROJECT_NAME_API_MAX_LEN,
            field_label='Project name',
            allow_empty=False,
        )
        if not ok:
            raise ValueError(err)
        return s
