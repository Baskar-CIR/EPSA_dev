import { SectionData } from '../utils/report';
import { ReportSection } from '../components/Sidebar';

export interface ReportSectionDetailsProps {
  activeSection: string;
  sectionData?: SectionData;
  error?: string | null;
  isLoading?: boolean;
  sections?: ReportSection[];
}

export interface TransformedExecutiveSummaryData {
  sectionName: string;
  title: string;
  executiveSummaryData: {
    state_code: string;
    quick_facts: string[];
    energy_indicators: any[][];
    overview: string;
    power_mix: Record<string, number>;
    operational_capacity: {
      "Installed Power Capacity(Solar & Wind) (in MW)": number;
      "Installed Conventional and Non-Conventional Power Capacity(in MW)": number;
    };
  };
  screenshot?: string;
}

export interface TransformedSiteAccessData {
  sectionName: string;
  title: string;
  siteAccessData: {
    nearestRoad: {
      name: string;
      "distance (miles)": number | string;
      travelTime: string;
    };
    nearestAirport: {
      name: string;
      address: string;
      "distance (miles)": number | string;
      travelTime: string;
    };
    nearestPort: {
      name: string;
      address: string;
      "distance (miles)": number | string;
      travelTime: string;
    };
  }
}

export interface ParcelData {
  apn_pin: string;
  acres: string | number;
  adjacent_acres_same_owner: string;
  elevation: string;
  flood_zones: string;
  flood_zone_subtypes: string;
  owner: string;
  owner_address: string;
  location: string;
  county: string;
  municipality: string;
  county_link: string;
  total_market_value: string;
  land_market_value: string;
  improvements_market_value: string;
  sale_price: string;
  last_updated: string;
  land_cover: string;
  crop_cover: string;
}

export interface LandOwnershipData{
    analysis_summary: string;
    total_parcels: number;
    parcels: ParcelData[];
    screenshot?: string;
}

export interface TransformedLandOwnershipData {
  sectionName: string;
  title: string;
  landOwnershipData: LandOwnershipData;
  screenshot?: string;
}

export interface ConstraintMapApiData {
  analysis_summary: string;
  areasAcres: {
    boundary: number;
    buildable: number;
    federalWetlands: number;
    boundarySetback: number;
    roads: number;
    buildings: number;
    [key: string]: number;
  };
  setbacks: {
    [key: string]: number;
  };
  generatedAt: string;
  screenshot?: string;
}

export interface TransformedConstraintMapData {
  sectionName: string;
  title: string;
  constraintMapData: ConstraintMapApiData;
  screenshot?: string;
}

export interface TransformedSectionData {
  sectionName: string;
  title: string;
  data: Record<string, any>;
}

export type TransformedData = 
  | TransformedExecutiveSummaryData 
  | TransformedSectionData 
  | TransformedSiteAccessData 
  | TransformedLandOwnershipData
  | TransformedSolarResourceData
  | TransformedConstraintMapData
  | TransformedPVSystemData
  | TransformedEnergyYieldData
  | TransformedTopographyData
  | TransformedMeteorologyData
  | TransformedSoilSurveyData
  | TransformedEnvironmentalData
  | TransformedZoningData
  | TransformedHurricaneData;

export interface LandOwnershipApiData {
  analysis_summary: string;
  total_parcels: number;
  parcels: ParcelData[];
  screenshot?: string;
}

export interface SiteAccessApiData {
  nearestRoad: {
    name: string;
    "distance (miles)": number | string;
    travelTime: string;
  };
  nearestAirport: {
    name: string;
    address: string;
    "distance (miles)": number | string;
    travelTime: string;
  };
  nearestPort: {
    name: string;
    address: string;
    "distance (miles)": number | string;
    travelTime: string;
  };
}

export interface SolarResourceApiData {
  annual_ghi: number;
  monthly_ghi: number[];
  data_source: string;
  location_info: {
    latitude: number;
    longitude: number;
    elevation: number;
    timezone: string;
    state?: string;
  };
  solar_data: {
    station_distance_km: number;
  };
}

export interface TransformedSolarResourceData {
  sectionName: string;
  title: string;
  solarResourceData: SolarResourceApiData;
}

export interface PVSystemData {
  dc_capacity_mw: number;
  ac_capacity_mw: number;
  dc_ac_ratio_achieved: number;
  system_summary: {
    land_area_acres: number;
  };
  selected_module: {
    manufacturer: string;
    model: string;
    wattage: number;
    count: number;
  };
  inverter_config: {
    type: string;
    count: number;
    individual_capacity_kw: number;
    total_capacity_mw: number;
  };
}

export interface TransformedPVSystemData {
  sectionName: string;
  title: string;
  pvSystemData: PVSystemData;
}

export interface MonthlyProduction {
  month: string;
  ac_energy_kwh: number;
  poa_irradiance_kwh_m2: number;
}

export interface EnergyYieldData {
  annual_energy_yield_kwh: number;
  annual_energy_yield_mwh: number;
  capacity_factor: number;
  specific_yield_kwh_kwp: number;
  monthly_production: Array<MonthlyProduction>;
  performance_ratio: number;
  pvwatts_parameters: {
    system_capacity: number;
    module_type: number;
    array_type: number;
    tilt: number;
    azimuth: number;
    gcr: number;
    dc_ac_ratio: number;
    inv_eff: number;
    losses: number;
    lat: number;
    lon: number;
  };
  energy_summary: {
    location: {
      latitude: number;
      longitude: number;
      weather_station: string;
    };
    system_configuration: {
      dc_capacity_mw: number;
      ac_capacity_mw: number;
      module_count: number;
      module_model: string;
      inverter_type: string;
      inverter_count: number;
      tracking_type: string;
    };
    annual_metrics: {
      energy_yield_gwh: number;
      capacity_factor_percent: number;
      specific_yield_kwh_kwp: number;
      performance_ratio_percent: number;
      equivalent_hours: number;
    };
    environmental_impact: {
      co2_avoided_tons_year: number;
      homes_powered: number;
    };
  };
}

export interface TransformedEnergyYieldData {
  sectionName: string;
  title: string;
  energyYieldData: EnergyYieldData;
}

// Optional documentation type for Battery Sizing
export interface BatterySizingData {
  layout_geojson: GeoJSON.FeatureCollection;
  layout?: { rows: number; cols: number };
  smart_stack?: string;
  unit_count?: number;
  params?: {
    batteryToRoadEdgeFt?: number;
    roadToFenceFt?: number;
    internalRoadWidthFt?: number;
    mainAccessRoadWidthFt?: number;
  };
  // optional scalar fields, if used elsewhere
  nameplate_mw?: number;
  energy_mwh?: number;
  duration_hours?: number;
  notes?: string;
}

export interface TransformedBatterySizingData {
  sectionName: string;
  title: string;
  batterySizingData: BatterySizingData;
  screenshot?: string;
}

export interface SlopeReportApiData {
    lt10: GeoJSON.FeatureCollection;
    gt10to15: GeoJSON.FeatureCollection;
    gt15: GeoJSON.FeatureCollection;
    screenshot?: string;
  }

  export interface TransformedTopographyData {
    sectionName: string;
    title: string;
    slopeReport: SlopeReportApiData;
    screenshot?: string;
  }

  export interface MeteorologyApiData {
    meteorologyData: {
      wind: {
        monthly_avg_speed: number[];
        monthly_max_speed: number[];
        predominant_direction: string[];
        analysis_summary: string;
      };
      temperature: {
        monthly_avg_temp: number[];
        monthly_max_temp: number[];
        monthly_min_temp: number[];
        analysis_summary: string;
      };
      precipitation: {
        monthly_rainfall: number[];
        monthly_rainy_days: number[];
        analysis_summary: string;
      };
      clearDays: {
        monthly_clear_days: number[];
        annual_sunshine_hours: string;
        analysis_summary: string;
      };
      windZone?: {
        basic_wind_speed_mph: number | null;
        /** Governing ASCE 7-22 Risk Category (I-IV) for the project's technologies. */
        risk_category?: string;
        /** One row per technology; a hybrid can span two Risk Categories. */
        categories?: Array<{ technology: string; risk_category: string; mri_years: number; speed_mph: number | null }>;
        analysis_summary: string;
        table_data: Array<{
          metric: string;
          value: string;
        }>;
      };
      seismicHazard?: {
        low_cont: number | null;
        high_cont: number | null;
        range_cont: string | null;
        risk_level: string | null;
        analysis_summary: string;
        table_data: Array<{
          metric: string;
          value: string;
        }>;
      };
    };
  }
  export interface TransformedMeteorologyData {
    sectionName: string;
    title: string;
    meteorologyData: MeteorologyApiData;
  }

  export interface SoilSurveyApiData {
    geojson: GeoJSON.FeatureCollection;
    summary: {
      "soil-analysis": {
        intro_summary: string;
        data_analysis: string;
        recommendations?: string[];
      };
      corrosivity: {
        intro_summary: string;
        data_analysis: string;
        recommendations?: string[];
      };
      ph: {
        intro_summary: string;
        data_analysis: string;
        recommendations?: string[];
      };
      hydric: {
        intro_summary: string;
        data_analysis: string;
        recommendations?: string[];
      };
      kfactor: {
        intro_summary: string;
        data_analysis: string;
        recommendations?: string[];
      };
      flooding: {
        intro_summary: string;
        data_analysis: string;
        recommendations?: string[];
      };
      hydrologic_group?: {
        intro_summary: string;
        data_analysis: string;
        recommendations?: string[];
      };
      water_table?: {
        intro_summary: string;
        data_analysis: string;
        recommendations?: string[];
      };
      bedrock_depth?: {
        intro_summary: string;
        data_analysis: string;
        recommendations?: string[];
      };
      farmland_classification?: {
        intro_summary: string;
        data_analysis: string;
        recommendations?: string[];
      };
    }
  }

  export interface TransformedSoilSurveyData {
    sectionName: string;
    title: string;
    soilSurveyData: SoilSurveyApiData;
    screenshot?: Record<string, string>;
  }

export interface EnvironmentalAnalysisData {
  wetlands_analysis: {
    total_acres: number;
    features: Array<any>;
    analysis_summary: string;
    error?: string;
  };
  federal_wetlands_analysis: {
    total_acres: number;
    features: Array<any>;
    analysis_summary: string;
    error?: string;
  };
  state_wetlands_analysis: {
    total_acres: number;
    features: Array<any>;
    analysis_summary: string;
    error?: string;
  };
  fema_analysis: {
    total_acres: number;
    features: Array<any>;
    analysis_summary: string;
    error?: string;
  };
  te_species_analysis: {
    critical_habitats: Array<any>;
    analysis_summary: string;
    error?: string;
  };
  archaeological_analysis: {
    site_features: Array<any>;
    analysis_summary: string;
    state_dataset?: string;
    state_code?: string;
    national_count?: number;
    state_count?: number;
    error?: string;
  };
  conservation_analysis: {
    conservation_features: Array<any>;
    analysis_summary: string;
    error?: string;
  };
  land_cover_analysis?: {
    total_acres: number;
    classes: Array<{
      class_code: number;
      class_name: string;
      acres: number;
      percentage: number;
      color: string;
    }>;
    features: Array<any>;
    analysis_summary: string;
    source?: string;
    error?: string;
  };
  state_species_analysis?: DatasetTabAnalysis;
  mining_analysis?: DatasetTabAnalysis;
  oil_gas_wells_analysis?: DatasetTabAnalysis;
  water_wells_analysis?: DatasetTabAnalysis;
}

/** One dataset inside a DDR dataset tab (state T&E, mining, oil & gas wells, water wells). */
export interface DatasetTabDataset {
  key: string;
  title: string;
  status: 'covered' | 'unavailable';
  buffer_miles: number;
  count: number;
  within_site_count: number;
  sources: string[];
  columns: Array<{ key: string; label: string }>;
  table_data: Array<Record<string, any>>;
  features: Array<any>;
}

export interface DatasetTabAnalysis {
  analysis_summary: string;
  state_code?: string | null;
  datasets: DatasetTabDataset[];
  error?: string;
}

/** FAA 14 CFR 77.9 notice criteria pre-screen (official FAA OE/AAA Notice Criteria Tool decision). */
export interface FaaNoticePoint {
  label: string;
  lat: number;
  lon: number;
  height_ft: number;
  site_elev_ft: number;
  amsl_ft: number;
  exceeds: boolean;
}

export interface FaaNoticeStructure {
  project_type: string;
  faa_structure_type: string;
  faa_category: string;
  height_ft: number;
  points_screened: number;
  points_exceeding: number;
  table_points: FaaNoticePoint[];
  highest_point: FaaNoticePoint;
  notice_required: boolean;
  verdict: string;
}

export interface FaaNoticeCriteria {
  verdict: 'required' | 'not_required' | 'unavailable';
  verdict_text?: string;
  run_at: string;
  source: string;
  structures: FaaNoticeStructure[];
  nearby_airports: Array<{
    id: string;
    name: string;
    type: string;
    use: string;
    longest_runway_ft: number | null;
    distance_nm: number;
    distance_mi: number;
    direction: string;
    lat?: number;
    lon?: number;
    /** Runway centrelines (FAA NASR), for the map. */
    runways?: GeoJSON.Geometry | null;
  }>;
  /** Every screened boundary point; exceeds when any technology exceeds there. */
  screened_points?: Array<{ label: string; lat: number; lon: number; site_elev_ft: number; exceeds: boolean }>;
  context_radius_nm?: number;
  energy_note?: string;
  notes: string[];
  analysis_summary: string;
}

export interface TransformedEnvironmentalData {
  sectionName: string;
  title: string;
  environmentalData: EnvironmentalAnalysisData;
  screenshot?: Record<string, string>;
}

export interface ZoningFeature {
  type: 'Feature';
  geometry: any;
  properties: {
    zone_code?: string;
    zone_name?: string;
    zone_type?: string;
    zone_sub_type?: string;
    zone_guide?: string;
    zone_link?: string;
  };
}

export interface ZoningGeojson {
  type: 'FeatureCollection';
  features: ZoningFeature[];
}

export interface ZoningApiData {
  analysis_summary: string;
  geojson?: ZoningGeojson; // Made optional for backward compatibility
  zoning_details?: {
    zoning?: {
      zone_code?: string;
      zone_name?: string;
      zone_type?: string;
      zone_sub_type?: string;
      zone_guide?: string;
      zone_link?: string;
    };
    energy_project_uses?: {
      as_of_right: string[];
      conditional_uses: string[];
      prohibited: string[];
      has_energy_uses: boolean;
      fallback_message?: string;
    };
  };
  ahj_info?: {
    name: string;
    type: string;
    source: string;
    coordinates: {
      latitude: number;
      longitude: number;
    };
  };
  aoi_info?: {
    total_aois: number;
    successful_aois: number;
    failed_aois: number;
    aoi_details: Array<{
      aoi_number: number;
      centroid?: {
        latitude: number;
        longitude: number;
      };
      acres?: number;
      bounds?: {
        min_lon: number;
        min_lat: number;
        max_lon: number;
        max_lat: number;
      };
      zones_found?: number;
      status: 'success' | 'failed' | 'error';
      geometry_count?: number;
      error?: string;
    }>;
  };
  zone_resources?: Array<{
    zone_code: string;
    zone_name: string;
    zone_type: string;
    zone_sub_type: string;
    zone_guide: string;
    zone_link: string;
  }>;
  screenshot?: string;
}

export interface TransformedZoningData {
  sectionName: string;
  title: string;
  zoningData: ZoningApiData;
  screenshot?: string;
}

export interface Storm {
  name: string;
  dateRange: string;
  maxWindSpeed: number;
  minPressure: number;
  category: string;
  reportURL: string | null;
}

export interface HurricaneData {
  analysis_summary: string;
  total_storms: number;
  buffer_distance: number;
  buffer_unit: string;
  storms: Storm[];
  screenshot?: string;
}

export interface TransformedHurricaneData {
  sectionName: string;
  title: string;
  hurricaneData: HurricaneData;
  screenshot?: string;
}

// Define types for electrical infrastructure feature properties
interface ServiceTerritoryProperties {
  service_territory_name: string;
  utility_name?: string;
  holding_company?: string;
  type?: string;
  regulated?: string;
  coverage_percent?: number;
  customers?: number;
  summer_peak?: number;
  winter_peak?: number;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  website?: string;
}

interface DistributionLineProperties {
// Allow any properties from raw_data to be included in the properties object  
  [key: string]: any;
}

interface TransmissionLineProperties {
  id: string;
  type: string;
  voltage: number;
  volt_class: string;
  status: string;
  owner: string;
  sub_1: string;
  sub_2: string;
  structure_type: string;
}

interface SubstationProperties {
  // Actual DB columns only
  name: string;
  substation: string;   // Substation type
  operator: string;
  frequency: string;
  max_volt: number;
  min_volt: number;
}

interface InterconnectionQueueItem {
  application_id: string;
  poi_name: string;
  state: string;
  county: string;
  status: string | null;
  transmission_owner: string;
  fuel: string;
  mw_capacity: string;
  actual_in_service_date: string;
  iso_type: string;
  service_type: string;
  study_cycle?: string | null;
  study_phase?: string | null;
  negotiated_in_service_date?: string | null;
}

interface Feature<T> {
  properties: T | null;
}

export interface ElectricityPriceData {
  period: string | null;
  state_code: string;
  state_description: string | null;
  state_data: Array<{
    sector_id: string;
    sector_name: string;
    price: number | null;
  }>;
  usa_data: Array<{
    sector_id: string;
    sector_name: string;
    price: number | null;
  }>;
}

export interface InterconnectionSource {
  source_document?: string;
  source_page?: number | string | null;
  source_url?: string;
}

export interface InterconnectionStep extends InterconnectionSource {
  order: number;
  step: string;
  actor?: string;
  actor_inferred?: boolean;
}

export interface InterconnectionLevel extends InterconnectionSource {
  level: string;
  size_limit?: string | null;
  review_days?: string | null;
  fee?: string | null;
}

export interface InterconnectionProcedure {
  contacts?: { type: string; detail: string }[];
  /** Service territory name(s) that put this utility on the site. */
  matched_territory?: string;
  operator_id: string;
  operator_name: string;
  state: string;
  summary_of_findings?: string | null;
  process_flow?: InterconnectionStep[];
  timeline?: InterconnectionLevel[];
  small_generator_interconnection_framework?: string | null;
  qualification_for_application?: string | null;
  application_and_fees?: string | null;
  pre_application_report?: string | null;
  online_application_and_documentation?: string | null;
}

export interface ElectricalInfrastructureApiData {
  interconnection_procedures?: InterconnectionProcedure[] | null;
  interconnection_source?: 'service_territory' | 'coverage_map' | 'unidentified' | null;
  project_type: "small" | "large";
  capacity_mw_ac?: number;
  service_territories?: {
    features: Feature<ServiceTerritoryProperties>[];
  };
  distribution_1mi?: {
    features: Feature<DistributionLineProperties>[];
  };
  distribution_2mi?: {
    features: Feature<DistributionLineProperties>[];
  };
  distribution_5mi?: {
    features: Feature<DistributionLineProperties>[];
  };
  transmission_2mi?: {
    features: Feature<TransmissionLineProperties>[];
  };
  transmission_5mi?: {
    features: Feature<TransmissionLineProperties>[];
  };
  transmission_10mi?: {
    features: Feature<TransmissionLineProperties>[];
  };
  substations_5mi: {
    features: Feature<SubstationProperties>[];
  };
  interconnection_queue?: InterconnectionQueueItem[];
  electricity_price_data?: ElectricityPriceData;
}

interface PowerPlantProperties {
  id: string;
  fuel: string;
  name: string;
  owner: string;
  state: string;
  capacity_mw: string;
  company_name: string;
  plprmfl_code: string;
  retired_year: string;
  started_year: string;
  operational_year: string;
  distance_from_edge: number;
}

// Full API payload for the /powerplants-infra endpoint
export interface PowerPlantInfraApiData {
  status: string;
  message: string;
  total_powerplants: number;
  search_radius_miles: number;
  powerplants: {
    features: Feature<PowerPlantProperties>[];
  };
  wind_turbines?: {
    features: Feature<{
      case_id?: number;
      project_name?: string;
      turbine_capacity?: number;
      distance_from_edge?: number;
    }>[];
  };
}

interface GasPipelineProperties {
  fid: number;
  typepipe: string;
  operator: string;
  status: string;
  distance_from_edge: number;
}

// Full API payload for the /gas-pipelines-infra endpoint
export interface GasPipelineInfraApiData {
  status: string;
  message: string;
  total_pipelines: number;
  search_radius_miles: number;
  pipelines: {
    features: Feature<GasPipelineProperties>[];
  };
}

// Water Bodies Properties
export interface WaterBodyProperties {
  id3dhp?: string;
  featuretypelabel?: string;
  distance_from_edge?: number;
  [key: string]: any;
}

// Full API payload for the /waterbodies-infra endpoint
export interface WaterBodiesInfraApiData {
  status: string;
  message: string;
  total_waterbodies: number;
  search_radius_miles: number;
  waterbodies: {
    features: Feature<WaterBodyProperties>[];
  };
}

// Fiber Optics Properties
export interface FiberOpticsProperties {
  provider_id?: string;
  brand_name?: string;
  location_id?: string;
  technology?: string;
  max_advertised_download_speed?: string;
  max_advertised_upload_speed?: string;
  low_latency?: string;
  business_residential_code?: string;
  state?: string;
  distance_from_edge?: number;
  [key: string]: any;
}

// Full API payload for the /fiber-optics-infra endpoint
export interface FiberOpticsInfraApiData {
  status: string;
  message: string;
  total_fiber_locations: number;
  search_radius_miles: number;
  fiber_optics: {
    features: Feature<FiberOpticsProperties>[];
  };
}

// FAA Obstacles Properties
export interface FaaObstacleProperties {
  name?: string;
  study_number?: string;
  obstacle_type?: string;
  location?: string;
  agl_height_ft?: number;
  agl_height_m?: number;
  amsl_height_ft?: number;
  amsl_height_m?: number;
  lighting?: string;
  marking?: string;
  accuracy?: string;
  horizontal_accuracy_class?: string;
  horizontal_accuracy_ft?: number;
  vertical_accuracy_class?: string;
  vertical_accuracy_ft?: number;
  distance_from_edge?: number;
  [key: string]: any;
}

// Full API payload for the /faa-obstacles-infra endpoint
export interface FaaObstaclesInfraApiData {
  status: string;
  message: string;
  total_obstacles: number;
  search_radius_miles: number;
  obstacles: {
    features: Feature<FaaObstacleProperties>[];
  };
  notice_criteria?: FaaNoticeCriteria;
}

// FCC TV Stations Properties
export interface FccTvStationProperties {
  name?: string;
  call_sign?: string;
  channel_number?: number;
  power_kw?: number;
  haat_m?: number;
  haat_ft?: number;
  facility_id?: number;
  licensee?: string;
  city?: string;
  state?: string;
  status?: string;
  service_contour_url?: string;
  lon?: number;
  lat?: number;
  distance_from_edge?: number;
  [key: string]: any;
}

// FCC FM Stations Properties
export interface FccFmStationProperties {
  name?: string;
  call_sign?: string;
  frequency_mhz?: number;
  power_v_kw?: number;
  power_h_kw?: number;
  channel_number?: number;
  channel_class?: string;
  facility_id?: number;
  licensee?: string;
  city?: string;
  state?: string;
  status?: string;
  haat_m?: number;
  haat_ft?: number;
  lon?: number;
  lat?: number;
  distance_from_edge?: number;
  [key: string]: any;
}

// FCC AM Stations Properties
export interface FccAmStationProperties {
  name?: string;
  call_sign?: string;
  frequency_khz?: number;
  power_kw_day?: number;
  power_kw_night?: number;
  power_kw_unlimited?: number;
  towers_day?: number;
  towers_night?: number;
  towers_unlimited?: number;
  facility_id?: number;
  licensee?: string;
  city?: string;
  state?: string;
  status?: string;
  header_hours?: string;
  lon?: number;
  lat?: number;
  distance_from_edge?: number;
  [key: string]: any;
}

// FCC ASR Towers Properties
export interface FccAsrTowerProperties {
  asr_id?: string;
  registration_number?: string;
  file_number?: string;
  faa_study?: string;
  faa_issue_date?: string;
  status?: string;
  structure_type?: string;
  structure_coordinates_raw?: string;
  structure_address?: string;
  structure_city?: string;
  structure_county?: string;
  faa_circular?: string;
  faa_chapters?: string;
  remarks?: string;
  site_elevation_m?: number;
  height_of_structure_m?: number;
  overall_height_agl_m?: number;
  overall_height_amsl_m?: number;
  owner_name?: string;
  owner_address?: string;
  owner_phone?: string;
  owner_email?: string;
  contact_name?: string;
  contact_address?: string;
  contact_phone?: string;
  contact_email?: string;
  page_lat_dd?: number;
  page_lon_dd?: number;
  page_url?: string;
  lon?: number;
  lat?: number;
  distance_from_edge?: number;
  [key: string]: any;
}

// Full API payload for the /fcc-tv-stations-infra endpoint
export interface FccTvStationsInfraApiData {
  status: string;
  message: string;
  total_towers: number;
  total_tv_stations: number;
  total_fm_stations: number;
  total_am_stations: number;
  total_asr_towers: number;
  search_radius_miles: number;
  tv_stations: {
    features: Feature<FccTvStationProperties>[];
  };
  fm_stations: {
    features: Feature<FccFmStationProperties>[];
  };
  am_stations: {
    features: Feature<FccAmStationProperties>[];
  };
  asr_towers: {
    features: Feature<FccAsrTowerProperties>[];
  };
}

export interface FinancialIncentivesApiData {
  features: Array<{
    properties: {
      layer_name: string;
      [key: string]: any;
    };
  }>;
}

export interface FemaNriMetric {
  score: number | null;
  rating: string | null;
  state_percentile: number | null;
}

export interface FemaNriHazardType {
  score?: number | null;
  rating: string | null;
}

export interface FemaNriApiData {
  status: string;
  message: string;
  national_risk_index: FemaNriMetric;
  expected_annual_loss: FemaNriMetric;
  social_vulnerability: FemaNriMetric;
  community_resilience: FemaNriMetric;
  hazard_types: {
    avalanche: FemaNriHazardType;
    coastal_flooding: FemaNriHazardType;
    tsunami: FemaNriHazardType;
    volcanic_activity: FemaNriHazardType;
    cold_wave: FemaNriHazardType;
    drought: FemaNriHazardType;
    earthquake: FemaNriHazardType;
    hail: FemaNriHazardType;
    heat_wave: FemaNriHazardType;
    hurricane: FemaNriHazardType;
    ice_storm: FemaNriHazardType;
    landslide: FemaNriHazardType;
    lightning: FemaNriHazardType;
    riverine_flooding: FemaNriHazardType;
    strong_wind: FemaNriHazardType;
    tornado: FemaNriHazardType;
    wildfire: FemaNriHazardType;
    winter_weather: FemaNriHazardType;
  };
}


export const sectionTitles: Record<string, string> = {
  'executive-summary': 'Executive Summary',
  'county-sentiment-analysis': 'County Sentiment Analysis',
  'site-access': 'Site Access',
  'land-ownership-details': 'Land Ownership Details',
  'solar-resource': 'Solar Resource',
  'meteorology-assessment': 'Meteorological Assessment',
  'constraint-map-analysis': 'Constraint Map Analysis',
  'battery-sizing': 'Battery Sizing',
  'system-design-equipment': 'System Design & Equipment',
  'energy-yield-analysis': 'Energy Yield Analysis',
  'electrical': 'Electrical Infrastructure',
  'existing-datacenters': 'Existing Datacenters',
  'power-plants': 'Nearby Power Plants',
  'fcc': 'FCC',
  'aviation-communication-compliance': 'Aviation and Communication Compliance',
  'environmental-due-diligence': 'Environmental Due Diligence',
  'topography': 'Topography Analysis',
  'soil-survey': 'Soil Survey',
  'permitting': 'Permitting',
  'zoning': 'Zoning',
  'financial-incentives': 'Financial Incentives',
  'hurricanes': 'Hurricane Analysis',
  'technology-overview': 'Technology Overview',
  'communication-aviation-compliance': 'Communication and Aviation Compliance',
  'iso-procedure-timeline': 'ISO Procedure and Timeline'
}; 