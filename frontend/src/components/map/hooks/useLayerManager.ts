import { useState, useRef, useEffect, useCallback } from 'react';
import { Map as MapboxMap, AnyLayer } from 'mapbox-gl';
import { LayerState} from '../types';
import { LAYER_CONFIGS } from '../config/layerConfig';
import { useNavigate } from 'react-router-dom';

import { useLayerAccess } from '@/hooks/useLayerAccess';
import type { LayerPackCatalogEntry } from '@/lib/layerPacks';
import { ParcelPopup, processParcelProperties, addParcelToProject } from '../popup/ParcelPopup';
import { NCEDPopup, processNCEDProperties } from '../popup/NCEDPopup';
import {ISOOperatorsPopup, processISOOperatorsProperties} from '../popup/ISOOperatorsPopup';
import { ArchaeologicalPlacesPopup, processArchaeologicalProperties } from '../popup/ArchaeologicalPlacesPopup';
import { TransmissionLinesPopup, processTransmissionProperties } from '../popup/TransmissionLinesPopup';
import { OpenInfraMapPopup, processOpenInfraMapProperties } from '../popup/OpenInfraMapPopup';
import { RetailTerritoriesPopup, processRetailTerritoriesProperties } from '../popup/RetailTerritoriesPopup';
import { processDistributionNetworkCoverageProperties } from '../popup/DistributionNetworkCoveragePopup';
import { StatesPopup, processStatesProperties } from '../popup/StatesPopup';
import { CountiesPopup, processCountiesProperties } from '../popup/CountiesPopup';
import { NaturalGasPipelinesPopup, processNaturalGasProperties } from '../popup/NaturalGasPipelinesPopup';
import { StateWetlandPopup, processStateWetlandProperties } from '../popup/StateWetlandPopup';
import { WaterBodiesPopup, processWaterBodiesProperties } from '../popup/WaterBodiesPopup';
import { DistributionLinesPopup, processDistributionProperties } from '../popup/DistributionLinesPopup';
import { SeiaDataPopup } from '../popup/SeiaDataPopup';
import { PowerPlantPopup, processPowerPlantProperties } from '../popup/PowerPlantPopup';
import { WindTurbinePopup, processWindTurbineProperties } from '../popup/WindTurbinePopup';
import { OilWellPopup, processOilWellProperties } from '../popup/OilWellPopup';
import { BroadbandPopup, processBroadbandProperties } from '../popup/BroadbandPopup';
import { processNationalRiskIndexProperties } from '../popup/NationalRiskIndexPopup';
import { processEarthquakeHazardProperties } from '../popup/EarthquakeHazardPopup';
import { processHailRiskProperties } from '../popup/HailRiskPopup';
import { getLandCoverClassName, processLandCoverProperties } from '../popup/LandCoverPopup';
import { ZoningPopup, processZoningProperties } from '../popup/ZoningPopup';
import { loadMapIcons, loadFccFaaIcons } from '../config/mapIcons';
import { notifyLayerLoadError } from '../utils/layerLoadErrors';
import { fetchGeoserver, GEOSERVER_BASE_URL } from '@/lib/geoserver';
import { FederalWetlandPopup, processFederalWetlandProperties } from '../popup/FederalWetlandsPopup';
import { FloodlandPopup, processFloodlandProperties } from '../popup/FloodlandPopup';
import { SubstationsPopup, processSubstationsProperties } from '../popup/SubstationsPopup';
import { CriticalHabitatPopup, processCriticalHabitatProperties } from '../popup/CriticalHabitatPopup';
import { processEndangeredSpeciesRangeProperties } from '../popup/EndangeredSpeciesRangePopup';
import { getSpeciesImageUrl } from '../utils/speciesImageFetcher';
import { EnergyCommunityPopup, processEnergyCommunityProperties } from '../popup/EnergyCommunityPopup';
import { PersistentPovertyCountyPopup, processPersistentPovertyProperties } from '../popup/PersistentPovertyCountyPopup';
import { CEJSTEnergyPopup, processCEJSTEnergyProperties } from '../popup/CEJSTEnergyPopup';
import { Category1EligibilityPopup, processCategory1Properties } from '../popup/Category1EligibilityPopup';
import { SchoolDistrictPopup, processSchoolDistrictProperties } from '../popup/SchoolDistrictPopup';
import mapboxgl from 'mapbox-gl';
import { AuthorityHavingJurisdictionPopup, processAHJProperties } from '../popup/AuthorityHavingJurisdictionPopup';
import { CombinedPopup } from '../popup/CombinedPopup';
import { BrownfieldsPopup, processBrownfieldsProperties } from '../popup/BrownfieldsPopup';
import { DataCentrePopup, processDataCentreProperties } from '../popup/DataCentrePopup';
import { processOpportunityZonesProperties } from '../popup/OpportunityZonesPopup';
import { areInteractionsSuppressed } from '@/components/map/utils/interactionSuppression';
import { processFccAmStationsProperties } from '../popup/FccAmStationsPopup';
import { processFccFmStationsProperties } from '../popup/FccFmStationsPopup';
import { processFccTvStationsProperties } from '../popup/FccTvStationsPopup';
import { processFaaAsrTowersProperties } from '../popup/FaaAsrTowersPopup';
import { processFaaObstaclesProperties } from '../popup/FaaObstaclesPopup';
import { analyticsService } from '@/services/analytics';
import {
  INCENTIVES_LAYER_KEY,
  INCENTIVES_FILL_LAYER_ID,
  INCENTIVES_SOURCE_ID,
  fetchIncentivesGeojson,
} from '../stateIncentives';
import type { StateIncentivesPopupTarget } from '../popup/StateIncentivesLargePopup';
import { auth } from '@/lib/firebase';
import { FiberOpticCablePopup, processFiberOpticCableProperties } from '../popup/FiberOpticCablePopup';
import * as turf from '@turf/turf';
import { toast } from 'sonner';
import { processDatasetProperties, processWindSpeedProperties } from '../popup/DatasetPopup';
import { ensureHighlightLayer, showHighlight } from '../mapHighlight';

export { showHighlight };


// WMS layers from the dataset library (and the ASCE wind raster), identified on click
// with GetFeatureInfo through one shared handler.
const DATASET_WMS_LAYERS: Record<string, { layerId: string; geoserverLayer: string; title: string; style?: string }> = {
  stateEndangeredSpecies: { layerId: 'state-endangered-species-layer', geoserverLayer: 'epsa:us_s_critical_hab_threatened_species', title: 'State Endangered Species' },
  mines: { layerId: 'us-mines-layer', geoserverLayer: 'epsa:us_s_mining', title: 'Mine' },
  mineralResources: { layerId: 'mineral-resources-layer', geoserverLayer: 'epsa:us_f_mineral_resource', title: 'Mineral Resource' },
  waterWells: { layerId: 'water-wells-layer', geoserverLayer: 'epsa:us_f_waterwells', title: 'Water Well' },
  windSpeed: { layerId: 'asce-wind-speed-layer', geoserverLayer: 'epsa:ASCE722_Wind_RC_I_IV_Vmph', title: 'Wind Speed', style: 'asce722_wind_rc_ii' },
};


// WFS Layer Zoom Level Configuration
// Maps layer names to their minimum zoom levels
const WFS_LAYER_MINZOOM: Record<string, number> = {
  distributionLines: 10,
  transmissionLines: 10,
  archaeologicalPlaces: 10,
  oilAndGasWells: 5,
  substations: 5, 
  naturalGasPipelines: 6,
  brownfields: 5,
  dataCentre: 4,
  fccAmStations: 10,
  fccFmStations: 10,
  fccTvStations: 10,
  faaAsrTowers: 10,
  faaObstacles: 10,
  fiberOpticCable: 3,
};

type CsaLayerKind = 'csa_bess' | 'csa_dc' | 'csa_solar';

const normalizeCSAProperties = (
  raw: Record<string, any>,
  kind: CsaLayerKind
): Record<string, any> => {
  const base = {
    ...raw,
    county_name: raw.county_name ?? '',
    state_name: raw.state_name ?? '',
  };

  if (kind === 'csa_solar') {
    return {
      ...base,
      sentiment: raw.solar_overall_sentiment ?? raw.sentiment ?? 'Neutral',
      summ_3m: raw.solar_summary_3m ?? raw.summ_3m ?? null,
      summ_6m: raw.solar_summary_6m ?? raw.summ_6m ?? null,
      summ_3y: raw.solar_summary_3y ?? raw.summ_3y ?? null,
      url_3m: raw.solar_articles_3m ?? raw.url_3m ?? null,
      url_6m: raw.solar_articles_6m ?? raw.url_6m ?? null,
      url_3y: raw.solar_articles_3y ?? raw.url_3y ?? null,
      content: raw.noticee_solar ?? raw.content ?? null,
    };
  }

  if (kind === 'csa_bess') {
    return {
      ...base,
      sentiment: raw.bess_overall_sentiment ?? raw.sentiment ?? 'Neutral',
      summ_3m: raw.bess_summary_3m ?? raw.summ_3m ?? null,
      summ_6m: raw.bess_summary_6m ?? raw.summ_6m ?? null,
      summ_3y: raw.bess_summary_3y ?? raw.summ_3y ?? null,
      url_3m: raw.bess_articles_3m ?? raw.url_3m ?? null,
      url_6m: raw.bess_articles_6m ?? raw.url_6m ?? null,
      url_3y: raw.bess_articles_3y ?? raw.url_3y ?? null,
      content: raw.noticee_bess ?? raw.content ?? null,
    };
  }

  return {
    ...base,
    sentiment: raw.dc_overall_sentiment ?? raw.sentiment ?? 'Neutral',
    summ_3m: raw.dc_summary_3m ?? raw.summ_3m ?? null,
    summ_6m: raw.dc_summary_6m ?? raw.summ_6m ?? null,
    summ_3y: raw.dc_summary_3y ?? raw.summ_3y ?? null,
    url_3m: raw.datcenter_articles_3m ?? raw.url_3m ?? null,
    url_6m: raw.datcenter_articles_6m ?? raw.url_6m ?? null,
    url_3y: raw.datcenter_articles_3y ?? raw.url_3y ?? null,
    content: raw.noticee_dc ?? raw.content ?? null,
  };
};

/**
 * Gets the minimum zoom level for a layer (WFS, WMS, Vector, or GeoJSON)
 */
const getLayerMinZoom = (layerName: keyof LayerState): number | undefined => {
  // First check WFS layers (existing behavior)
  if (WFS_LAYER_MINZOOM[layerName] !== undefined) {
    return WFS_LAYER_MINZOOM[layerName];
  }
  
  // Then check layer config for source minzoom (all source types: raster, vector, geojson)
  const config = LAYER_CONFIGS[layerName];
  if (config && config.source) {
    // Check for minzoom in source config (works for raster, vector, and geojson)
    const sourceMinzoom = (config.source as { minzoom?: number }).minzoom;
    if (sourceMinzoom !== undefined && sourceMinzoom > 0) {
      return sourceMinzoom;
    }
    
    // If source doesn't have minzoom, check the first layer's minzoom
    // This handles power plants and other layers where minzoom is on the layer, not source
    if (config.layers && config.layers.length > 0) {
      const firstLayer = config.layers[0];
      const layerMinzoom = (firstLayer as { minzoom?: number }).minzoom;
      if (layerMinzoom !== undefined && layerMinzoom > 0) {
        return layerMinzoom;
      }
    }
  }
  
  // No zoom restriction for this layer
  return undefined;
};

/**
 * Checks if the current zoom level meets the minimum requirement for a layer
 */
const checkZoomLevel = (map: MapboxMap | null, layerName: keyof LayerState): { isValid: boolean; minZoom?: number; currentZoom?: number } => {
  if (!map) {
    return { isValid: false };
  }
  
  const minZoom = getLayerMinZoom(layerName);
  if (minZoom === undefined) {
    // No zoom restriction for this layer
    return { isValid: true };
  }
  
  const currentZoom = map.getZoom();
  return {
    isValid: currentZoom >= minZoom,
    minZoom,
    currentZoom
  };
};

/**
 * Shows a warning toast when zoom level is too low for a layer
 */
const showZoomWarning = (layerName: keyof LayerState, minZoom: number, currentZoom: number) => {
  const layerDisplayName = layerName
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, str => str.toUpperCase())
    .trim();
  
  toast.warning(
    `Zoom level too low for ${layerDisplayName}`,
    {
      description: `Please zoom in to level ${minZoom} or higher. Current zoom: ${currentZoom.toFixed(1)}`,
      duration: 5000,
    }
  );
};

function getBufferedBboxFromPoint(lat:number, lng:number, delta:number): string {
  return `${lng - delta},${lat - delta},${lng + delta},${lat + delta}`;
}

function getZoomBufferDegrees(zoomLevel: number): number {
  return zoomLevel < 10 ? 0.01 :
    zoomLevel < 15 ? 0.001 :
    zoomLevel < 18 ? 0.0001 :
    0.00001;
}

function getBufferedBboxFromBounds(bounds: mapboxgl.LngLatBounds, delta: number): string {
  const west = bounds.getWest();
  const south = bounds.getSouth();
  const east = bounds.getEast();
  const north = bounds.getNorth();
  return `${west - delta},${south - delta},${east + delta},${north + delta}`;
}

function buildBufferedWfsGetFeatureParams(
  opts: { typeName: string; bbox: string; outputFormat?: string; srsName?: string }
): URLSearchParams {
  return new URLSearchParams({
    service: 'WFS',
    version: '1.0.0',
    request: 'GetFeature',
    typeName: opts.typeName,
    outputFormat: opts.outputFormat || 'application/json',
    srsName: opts.srsName || 'EPSG:4326',
    bbox: opts.bbox,
  });
}

function buildBufferedWmsGetFeatureInfoParams(
  map: mapboxgl.Map,
  e: mapboxgl.MapMouseEvent,
  opts: {
    queryLayers: string;
    layers: string;
    featureCount?: number;
  }
): URLSearchParams {
  const buffer = getZoomBufferDegrees(map.getZoom());
  const bufferedBbox = getBufferedBboxFromPoint(e.lngLat.lat, e.lngLat.lng, buffer);

  return new URLSearchParams({
    SERVICE: 'WMS',
    VERSION: '1.1.1',
    REQUEST: 'GetFeatureInfo',
    SRS: 'EPSG:4326',
    TRANSPARENT: 'true',
    QUERY_LAYERS: opts.queryLayers,
    LAYERS: opts.layers,
    INFO_FORMAT: 'application/json',
    // Use a tiny synthetic image around the click coordinate.
    // This avoids any DPR/CSS-pixel mismatch and stays stable across zoom levels.
    WIDTH: '3',
    HEIGHT: '3',
    BBOX: bufferedBbox,
    X: '1',
    Y: '1',
    ...(opts.featureCount ? { FEATURE_COUNT: String(opts.featureCount) } : {}),
  });
}

export const useLayerManager = (
  map: MapboxMap | null,
  options?: { disableInteractions?: boolean }
) => {
  // Basic plans only see the layers in the packs they hold. Gating lives here rather
  // than in the layer panel so every caller is covered — the panel checkboxes, the
  // parcel finder's context layers, and anything added later.
  const { checkLayerLock, parcelDetailLocked } = useLayerAccess();
  const navigate = useNavigate();
  const [lockedLayer, setLockedLayer] = useState<
    { layerKey: string; pack: LayerPackCatalogEntry | null } | null
  >(null);
  const dismissLockedLayer = useCallback(() => setLockedLayer(null), []);

  const [layerStates, setLayerStates] = useState<LayerState>({
    parcels: false,
    wetland: false,
    stateWetland: false,
    flood: false,
    nced: false,
    archaeologicalPlaces: false,
    criticalHabitat: false,
    hillshade: false,
    contours: false,
    slopeMap: false,
    usgsTopo: false,
    treeCanopyCover: false,
    landCover: false,
    openInfraMap: false,
    transmissionLines: false,
    distributionLines: false,
    distributionNetworkCoverage: false,
    seiaData: false,
    substations: false,
    retailServiceTerritories: false,
    soilData: false,
    states: false,
    counties: false,
    naturalGasPipelines: false,
    zoning: false,
    biomass: false,
    naturalGas: false,
    hydroelectric: false,
    solar: false,
    batteryStorage: false,
    petroleum: false,
    nuclear: false,
    coal: false,
    wind: false,
    windTurbine: false,
    otherPower: false,
    energyCommunity: false,
    persistentPovertyCounty: false,
    cejstEnergy: false,
    category1Eligibility: false,
    schoolDistrict: false,
    isoOperator: false,
    oilAndGasWells: false,
    broadband: false,
    authorityHavingJurisdiction: false,
    brownfields: false,
    dataCentre: false,
    nationalRiskIndex: false,
    opportunityZones: false,
    sentimentAnalysis: false,
    csaBess: false,
    csaDc: false,
    csaSolar: false,
    incentives: false,
    earthquakeHazard: false,
    stateWetlandCoverage: false,
    waterBodies: false,
    // === Add these new layers ===
    fccAmStations: false,
    fccFmStations: false,
    fccTvStations: false,
    faaAsrTowers: false,
    faaObstacles: false,
    // Network & Connectivity Layers
    fiberOpticCable: false,
    ipac: false,
    hailRisk: false,
    stateEndangeredSpecies: false,
    mines: false,
    mineralResources: false,
    waterWells: false,
    windSpeed: false
  });


  const selectedFeaturesRef = useRef<mapboxgl.MapboxGeoJSONFeature[]>([]);
  const popupRef = useRef<mapboxgl.Popup | null>(null);
  const isMounted = useRef(true);

  // Combined popup click-session tracking
  const currentClickIdRef = useRef<number | null>(null);
  const currentClickLngLatRef = useRef<mapboxgl.LngLat | null>(null);
  const combinedPopupRef = useRef<CombinedPopup | null>(null);

  // Large sentiment analysis popup state
  const [sentimentPopupData, setSentimentPopupData] = useState<{
    isOpen: boolean;
    feature: any;
  }>({
    isOpen: false,
    feature: null,
  });
  // Large State Energy Incentives popup: the clicked state, or null when closed
  const [incentivesPopupTarget, setIncentivesPopupTarget] = useState<StateIncentivesPopupTarget | null>(null);
  const clickResultsRef = useRef<Record<number, Array<{ key: string; title: string; feature: any; grouped: any }>>>({});
  const pendingRequestsRef = useRef<number>(0);

  // Add a ref that always holds the latest layerStates (prevents stale closures in handlers)
  const layerStatesRef = useRef(layerStates);
  useEffect(() => {
    layerStatesRef.current = layerStates;
  }, [layerStates]);

// Track whether feature click interactions/popups should be disabled (e.g., while drawing/measuring)
const interactionsDisabledRef = useRef<boolean>(!!options?.disableInteractions || areInteractionsSuppressed());
useEffect(() => {
  interactionsDisabledRef.current = !!options?.disableInteractions || areInteractionsSuppressed();
}, [options?.disableInteractions]);

// Sync with global suppression events
useEffect(() => {
  const onSuppressed = () => {
    interactionsDisabledRef.current = !!options?.disableInteractions || areInteractionsSuppressed();
  };
  try { window.addEventListener('epsa:interaction-suppressed', onSuppressed as EventListener); } catch {}
  return () => { try { window.removeEventListener('epsa:interaction-suppressed', onSuppressed as EventListener); } catch {} };
}, [options?.disableInteractions]);
  // Add a ref to track if transmission lines are enabled
  const transmissionLinesEnabled = useRef(false);
  const substationsEnabled = useRef(false);
  const lastSubstationsBbox = useRef<string | null>(null);
  const lastArchaeologicalBbox = useRef<string | null>(null);
  const lastTransmissionLinesBbox = useRef<string | null>(null);
  const mapMoveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wfsAbortByLayerRef = useRef<Map<string, AbortController>>(new Map());
  const wfsGenerationByLayerRef = useRef<Record<string, number>>({});
  const distributionLinesEnabled = useRef(false);
  const lastDistributionLinesBbox = useRef<{xmin: number, ymin: number, xmax: number, ymax: number} | null>(null);
  const distributionLinesCurrentFeatures = useRef<mapboxgl.MapboxGeoJSONFeature[]>([]);
  const seiaDataEnabled = useRef(false);
  const lastSeiaDataBbox = useRef<{xmin: number, ymin: number, xmax: number, ymax: number} | null>(null);
  const seiaDataCurrentFeatures = useRef<mapboxgl.MapboxGeoJSONFeature[]>([]);
  const archaeologicalPlacesEnabled = useRef(false);
  const oilAndGasWellsEnabled = useRef(false);
  const lastOilAndGasWellsBbox = useRef<{xmin: number, ymin: number, xmax: number, ymax: number} | null>(null);
  const oilAndGasWellsCurrentFeatures = useRef<mapboxgl.MapboxGeoJSONFeature[]>([]);
  const brownfieldsEnabled = useRef(false);
  const lastBrownfieldsBbox = useRef<{xmin: number, ymin: number, xmax: number, ymax: number} | null>(null);
  const brownfieldsCurrentFeatures = useRef<mapboxgl.MapboxGeoJSONFeature[]>([]);
  const dataCentreEnabled = useRef(false);
  const lastDataCentreBbox = useRef<{xmin: number, ymin: number, xmax: number, ymax: number} | null>(null);
  const dataCentreCurrentFeatures = useRef<mapboxgl.MapboxGeoJSONFeature[]>([]);
  const asrTowersEnabled = useRef(false);
  const lastAsrTowersBbox = useRef<string | null>(null);
  const faaObstaclesEnabled = useRef(false);
  const lastFaaObstaclesBbox = useRef<string | null>(null);
  const powerPlantsEnabled = useRef(false);
  const lastPowerPlantsBbox = useRef<string | null>(null);
  const windTurbinesEnabled = useRef(false);
  const lastWindTurbinesBbox = useRef<string | null>(null);

  // Add a ref to track if natural‐gas pipelines are enabled
  const pipelinesEnabled = useRef(false);
  const lastPipelinesBbox = useRef<{xmin: number, ymin: number, xmax: number, ymax: number} | null>(null);
  const pipelinesCurrentFeatures = useRef<mapboxgl.MapboxGeoJSONFeature[]>([]);

  // Helper function to check if a point is within bbox
  const isPointInBbox = useCallback((lng: number, lat: number, bbox: {xmin: number, ymin: number, xmax: number, ymax: number}): boolean => {
    return lng >= bbox.xmin && lng <= bbox.xmax && lat >= bbox.ymin && lat <= bbox.ymax;
  }, []);

  // Helper function to calculate bbox difference (areas to fetch)
  const calculateBboxDifference = useCallback((
    oldBbox: {xmin: number, ymin: number, xmax: number, ymax: number} | null,
    newBbox: {xmin: number, ymin: number, xmax: number, ymax: number}
  ): {xmin: number, ymin: number, xmax: number, ymax: number}[] => {
    // If old bbox is null, fetch entire new bbox
    if (!oldBbox) {
      return [newBbox];
    }

    // If new bbox completely contains old bbox (zooming out), fetch entire new bbox
    if (newBbox.xmin <= oldBbox.xmin && newBbox.xmax >= oldBbox.xmax &&
        newBbox.ymin <= oldBbox.ymin && newBbox.ymax >= oldBbox.ymax) {
      return [newBbox];
    }

    // Calculate intersection
    const intersection = {
      xmin: Math.max(oldBbox.xmin, newBbox.xmin),
      ymin: Math.max(oldBbox.ymin, newBbox.ymin),
      xmax: Math.min(oldBbox.xmax, newBbox.xmax),
      ymax: Math.min(oldBbox.ymax, newBbox.ymax)
    };

    // If no intersection, fetch entire new bbox
    if (intersection.xmin >= intersection.xmax || intersection.ymin >= intersection.ymax) {
      return [newBbox];
    }

    // Calculate difference areas (new areas to fetch)
    const diffBoxes: {xmin: number, ymin: number, xmax: number, ymax: number}[] = [];

    // Left strip
    if (newBbox.xmin < oldBbox.xmin) {
      diffBoxes.push({
        xmin: newBbox.xmin,
        ymin: newBbox.ymin,
        xmax: oldBbox.xmin,
        ymax: newBbox.ymax
      });
    }

    // Right strip
    if (newBbox.xmax > oldBbox.xmax) {
      diffBoxes.push({
        xmin: oldBbox.xmax,
        ymin: newBbox.ymin,
        xmax: newBbox.xmax,
        ymax: newBbox.ymax
      });
    }

    // Top strip (excluding already covered corners)
    if (newBbox.ymax > oldBbox.ymax) {
      diffBoxes.push({
        xmin: Math.max(newBbox.xmin, oldBbox.xmin),
        ymin: oldBbox.ymax,
        xmax: Math.min(newBbox.xmax, oldBbox.xmax),
        ymax: newBbox.ymax
      });
    }

    // Bottom strip (excluding already covered corners)
    if (newBbox.ymin < oldBbox.ymin) {
      diffBoxes.push({
        xmin: Math.max(newBbox.xmin, oldBbox.xmin),
        ymin: newBbox.ymin,
        xmax: Math.min(newBbox.xmax, oldBbox.xmax),
        ymax: oldBbox.ymin
      });
    }

    return diffBoxes.length > 0 ? diffBoxes : [newBbox];
  }, []);

  // Helper function to simplify geometries based on zoom level
  const simplifyFeatureByZoom = useCallback((
    feature: GeoJSON.Feature,
    zoom: number
  ): GeoJSON.Feature => {
    if (!feature.geometry || feature.geometry.type === 'Point' || feature.geometry.type === 'MultiPoint') {
      return feature; // Don't simplify points
    }

    // Calculate tolerance based on zoom level
    // Lower zoom = higher tolerance = more simplification
    let tolerance = 0.0001; // Default for zoom < 8
    
    if (zoom >= 12) {
      tolerance = 0.00001; // ~1.1m for high zoom
    } else if (zoom >= 10) {
      tolerance = 0.00005; // ~5.5m for medium zoom
    } else if (zoom >= 8) {
      tolerance = 0.0001; // ~11m for low zoom
    } else {
      tolerance = 0.0002; // ~22m for very low zoom
    }

    try {
      const simplified = turf.simplify(feature as any, {
        tolerance: tolerance,
        highQuality: false,
        mutate: false
      });
      
      return simplified as GeoJSON.Feature;
    } catch (error) {
      console.warn('Simplification failed, using original:', error);
      return feature;
    }
  }, []);

  const beginWfsFetch = useCallback((layerKey: string) => {
    wfsAbortByLayerRef.current.get(layerKey)?.abort();
    const controller = new AbortController();
    wfsAbortByLayerRef.current.set(layerKey, controller);
    const generation = (wfsGenerationByLayerRef.current[layerKey] ?? 0) + 1;
    wfsGenerationByLayerRef.current[layerKey] = generation;
    return { signal: controller.signal, generation };
  }, []);

  const isStaleWfs = useCallback((layerKey: string, generation: number) => {
    return !isMounted.current || wfsGenerationByLayerRef.current[layerKey] !== generation;
  }, []);

  const applyWfsSourceData = useCallback((
    layerKey: string,
    generation: number,
    sourceId: string,
    data: GeoJSON.GeoJSON
  ) => {
    if (isStaleWfs(layerKey, generation) || !map) return;
    const source = map.getSource(sourceId) as mapboxgl.GeoJSONSource;
    if (source) {
      source.setData(data);
    }
  }, [map, isStaleWfs]);

  // Generic incremental bbox fetching function for WFS layers (only for layers with minzoom < 7)
  const fetchWfsLayerIncremental = useCallback(async (
    map: MapboxMap,
    sourceId: string,
    typeName: string,
    newBbox: {xmin: number, ymin: number, xmax: number, ymax: number},
    lastBboxRef: React.MutableRefObject<{xmin: number, ymin: number, xmax: number, ymax: number} | null>,
    currentFeaturesRef: React.MutableRefObject<mapboxgl.MapboxGeoJSONFeature[]>,
    enableSimplification: boolean = false
  ): Promise<void> => {
    const { signal, generation } = beginWfsFetch(sourceId);
    const GEOSERVER_URL = GEOSERVER_BASE_URL;
    const source = map.getSource(sourceId) as mapboxgl.GeoJSONSource;
    
    if (!source) {
      console.warn(`${sourceId} source not found`);
      return;
    }

    // Get current features from source
    const currentData = source._data as GeoJSON.FeatureCollection;
    const existingFeatures = currentData?.features || currentFeaturesRef.current;

    // Filter existing features to keep only those still in view
    const featuresInView = existingFeatures.filter((feature: any) => {
      if (feature.geometry?.type === 'Point' && feature.geometry.coordinates) {
        const [lng, lat] = feature.geometry.coordinates;
        return isPointInBbox(lng, lat, newBbox);
      }
      // For non-point geometries, use turf to check intersection
      try {
        const bboxPolygon = turf.bboxPolygon([newBbox.xmin, newBbox.ymin, newBbox.xmax, newBbox.ymax]);
        return turf.booleanIntersects(feature as any, bboxPolygon);
      } catch {
        return false;
      }
    });

    // Calculate which areas need to be fetched
    const bboxesToFetch = calculateBboxDifference(lastBboxRef.current, newBbox);

    // Get current zoom level for simplification
    const zoom = map.getZoom();

    // Fetch data for new areas only
    let newFeatures: GeoJSON.Feature[] = [];
    
    for (const bbox of bboxesToFetch) {
      if (isStaleWfs(sourceId, generation)) return;

      const params = new URLSearchParams({
        service: 'WFS',
        version: '1.0.0',
        request: 'GetFeature',
        typeName: typeName,
        outputFormat: 'application/json',
        srsName: 'EPSG:4326',
        bbox: `${bbox.xmin},${bbox.ymin},${bbox.xmax},${bbox.ymax}`,
      });
      
      const url = `${GEOSERVER_URL}/wfs?${params.toString()}`;
      const response = await fetchGeoserver(url.toString(), { signal });
      const data = await response.json();
      
      if (isStaleWfs(sourceId, generation)) return;

      if (data?.features) {
        newFeatures.push(...data.features);
      }
    }

    // Apply simplification to new features if enabled
    if (enableSimplification && newFeatures.length > 0) {
      newFeatures = newFeatures.map(feature => simplifyFeatureByZoom(feature, zoom));
    }

    // Apply simplification to existing features in view if enabled
    let processedFeaturesInView = featuresInView;
    if (enableSimplification && featuresInView.length > 0) {
      processedFeaturesInView = featuresInView.map(feature => simplifyFeatureByZoom(feature, zoom));
    }

    // Merge features: combine existing (filtered) with new, removing duplicates.
    // IMPORTANT: prefer a STABLE business key from properties before feature.id.
    // GeoServer generates non-stable feature ids for SQL views / tables without a
    // primary key, so the same feature fetched across two bbox sub-requests can get
    // different feature.id values. That inflates cluster counts (e.g. 2 features
    // showing "3"). Deriving the key from a stable property (unique_id) avoids this.
    const getDedupKey = (feature: any): string => {
      const props = feature?.properties ?? {};
      const stable =
        props.unique_id ??
        props.uniqueId ??
        props.id ??
        props.gid ??
        props.objectid ??
        props.OBJECTID;
      if (stable !== undefined && stable !== null && `${stable}`.trim() !== '') {
        return `p:${stable}`;
      }
      if (feature.geometry?.type === 'Point' && feature.geometry.coordinates) {
        return `c:${Number(feature.geometry.coordinates[0]).toFixed(6)},${Number(feature.geometry.coordinates[1]).toFixed(6)}`;
      }
      if (feature.id !== undefined && feature.id !== null) {
        return `f:${feature.id}`;
      }
      return `g:${JSON.stringify(feature.geometry)}`;
    };

    const featureMap = new Map<string, GeoJSON.Feature>();

    // Add existing features
    processedFeaturesInView.forEach((feature: any) => {
      featureMap.set(getDedupKey(feature), feature);
    });

    // Add new features (will overwrite duplicates)
    newFeatures.forEach((feature: any) => {
      featureMap.set(getDedupKey(feature), feature);
    });

    // Create merged feature collection
    const mergedData: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: Array.from(featureMap.values())
    };

    applyWfsSourceData(sourceId, generation, sourceId, mergedData);
    
    // Store current state
    if (!isStaleWfs(sourceId, generation)) {
      lastBboxRef.current = newBbox;
      currentFeaturesRef.current = mergedData.features as mapboxgl.MapboxGeoJSONFeature[];
    }
  }, [isPointInBbox, calculateBboxDifference, simplifyFeatureByZoom, beginWfsFetch, isStaleWfs, applyWfsSourceData]);

  // Function to safely access map instance
  const safeMapOperation = useCallback((operation: (map: MapboxMap) => void) => {
    if (map && isMounted.current) {
      try {
        // When the Mapbox map is removed, its internal style becomes undefined.
        // Guard against running operations during teardown.
        const anyMap: any = map as any;
        if (!anyMap || !anyMap.style) return;
        operation(map);
      } catch (error) {
        console.error('Map operation failed:', error);
      }
    }
  }, [map]);



  // Update component mounted status
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      if (mapMoveDebounceRef.current) {
        clearTimeout(mapMoveDebounceRef.current);
      }
      wfsAbortByLayerRef.current.forEach((controller) => controller.abort());
      wfsAbortByLayerRef.current.clear();
    };
  }, []);

  // intialize highlight layer
  useEffect(() => {
    if (!map) return;

    const initializeHighlightLayer = () => {
      try{
        ensureHighlightLayer(map);
        if (!popupRef.current) { // Only create if it doesn't exist
         popupRef.current = new mapboxgl.Popup({ closeButton: true, closeOnClick: true });
       }
      } catch (error) {
        console.error("Error initializing highlight layer or popup:", error);
      }
    };

    // If style is already loaded, initialize immediately
    if (map.isStyleLoaded()) {
      initializeHighlightLayer();
    } else {
      // Otherwise wait for style to load
      map.once('style.load', initializeHighlightLayer);
    }

    return () => {
      map.off('style.load', initializeHighlightLayer);
    };
  }, [map]);

  // Function to update Substations territories data based on viewport
  const updateSubstation = useCallback(async () => {
    if (!map || !substationsEnabled.current) return;

    // Check zoom level before making request
    const zoomCheck = checkZoomLevel(map, 'substations');
    if (!zoomCheck.isValid && zoomCheck.minZoom !== undefined && zoomCheck.currentZoom !== undefined) {
      showZoomWarning('substations', zoomCheck.minZoom, zoomCheck.currentZoom);
      return;
    }

    const bounds = map.getBounds();
    if (!bounds) return;

    const bboxString = getBufferedBboxFromBounds(bounds, getZoomBufferDegrees(map.getZoom()));
    if (lastSubstationsBbox.current === bboxString) return;
    lastSubstationsBbox.current = bboxString;

    const layerKey = 'substations';
    const { signal, generation } = beginWfsFetch(layerKey);

    try {
      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const params = buildBufferedWfsGetFeatureParams({ typeName: 'epsa:us_substations', bbox: bboxString });
      const url = `${GEOSERVER_URL}/wfs?${params.toString()}`;
      console.log('Fetching Substations data...');
      const response = await fetchGeoserver(url.toString(), { signal });
      const data = await response.json();
      applyWfsSourceData(layerKey, generation, layerKey, data);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Error fetching Substations:', error);
      notifyLayerLoadError('substations', error);
    }
  }, [map, beginWfsFetch, applyWfsSourceData]);

  // Function to update archaeological places data based on viewport
  const updateArchaeologicalPlaces = useCallback(async () => {
    if (!map || !archaeologicalPlacesEnabled.current) return;

    // Check zoom level before making request
    const zoomCheck = checkZoomLevel(map, 'archaeologicalPlaces');
    if (!zoomCheck.isValid && zoomCheck.minZoom !== undefined && zoomCheck.currentZoom !== undefined) {
      showZoomWarning('archaeologicalPlaces', zoomCheck.minZoom, zoomCheck.currentZoom);
      return;
    }

    const bounds = map.getBounds();
    if (!bounds) return;

    const bboxString = getBufferedBboxFromBounds(bounds, getZoomBufferDegrees(map.getZoom()));
    if (lastArchaeologicalBbox.current === bboxString) return;
    lastArchaeologicalBbox.current = bboxString;

    const layerKey = 'archaeological-places';
    const { signal, generation } = beginWfsFetch(layerKey);

    try {
      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const params = buildBufferedWfsGetFeatureParams({ typeName: 'epsa:nrhp', bbox: bboxString });

      const url = `${GEOSERVER_URL}/wfs?${params.toString()}`;
      console.log('Fetching Archaeological Places data...');
      const response = await fetchGeoserver(url.toString(), { signal });
      const data = await response.json();
      applyWfsSourceData(layerKey, generation, layerKey, data);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Error fetching Archaeological Places:', error);
      notifyLayerLoadError('archaeological sites', error);
    }
  }, [map, beginWfsFetch, applyWfsSourceData]);

  // Function to update wind turbines data based on viewport
  const updateWindTurbines = useCallback(async () => {
    if (!map || !windTurbinesEnabled.current) return;

    const bounds = map.getBounds();
    if (!bounds) return;

    const bbox = getBufferedBboxFromBounds(bounds, getZoomBufferDegrees(map.getZoom()));
    
    // Skip if bbox hasn't changed significantly (debounce)
    if (lastWindTurbinesBbox.current === bbox) return;
    lastWindTurbinesBbox.current = bbox;

    const layerKey = 'wind-turbine-plants';
    const { signal, generation } = beginWfsFetch(layerKey);

    try {
      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const params = buildBufferedWfsGetFeatureParams({ typeName: 'epsa:us_wind_turbines', bbox });

      const url = `${GEOSERVER_URL}/wfs?${params.toString()}`;
      console.log('Fetching Wind Turbines data...');
      const response = await fetchGeoserver(url, { signal });
      
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();
      applyWfsSourceData(layerKey, generation, layerKey, data);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Error fetching Wind Turbines:', error);
      notifyLayerLoadError('wind turbines', error);
    }
  }, [map, beginWfsFetch, applyWfsSourceData]);

  // Function to update power plants data based on viewport
  const updatePowerPlants = useCallback(async () => {
    if (!map || !powerPlantsEnabled.current) return;

    const bounds = map.getBounds();
    if (!bounds) return;

    const bbox = getBufferedBboxFromBounds(bounds, getZoomBufferDegrees(map.getZoom()));
    
    // Skip if bbox hasn't changed significantly (debounce)
    if (lastPowerPlantsBbox.current === bbox) return;
    lastPowerPlantsBbox.current = bbox;

    const layerKey = 'power-plants-shared';
    const { signal, generation } = beginWfsFetch(layerKey);

    try {
      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const params = buildBufferedWfsGetFeatureParams({ typeName: 'epsa:us_powerplant', bbox });

      const url = `${GEOSERVER_URL}/wfs?${params.toString()}`;
      console.log('Fetching Power Plants data...');
      const response = await fetchGeoserver(url, { signal });
      
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();
      applyWfsSourceData(layerKey, generation, layerKey, data);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Error fetching Power Plants:', error);
      notifyLayerLoadError('power plants', error);
    }
  }, [map, beginWfsFetch, applyWfsSourceData]);

  // Function to update transmission lines data based on viewport
  const updateDistributionLines = useCallback(async () => {
    if (!map || !distributionLinesEnabled.current) return;

    const bounds = map.getBounds();
    if (!bounds) return;

    const d = getZoomBufferDegrees(map.getZoom());
    const bbox = {
      xmin: bounds.getWest() - d,
      ymin: bounds.getSouth() - d,
      xmax: bounds.getEast() + d,
      ymax: bounds.getNorth() + d,
      spatialReference: { wkid: 4326 }
    };

    try {
      await fetchWfsLayerIncremental(
        map,
        'distribution-lines',
        'epsa:us_distribution_lines',
        { xmin: bbox.xmin, ymin: bbox.ymin, xmax: bbox.xmax, ymax: bbox.ymax },
        lastDistributionLinesBbox,
        distributionLinesCurrentFeatures,
        true // Enable simplification for distribution lines
      );
    } catch (error) {
      console.error('Error fetching distribution lines:', error);
      notifyLayerLoadError('distribution lines', error);
    }
  }, [map, fetchWfsLayerIncremental]);

  // Function to update SEIA data based on viewport
  const updateSeiaData = useCallback(async () => {
    if (!map || !seiaDataEnabled.current) return;

    const bounds = map.getBounds();
    if (!bounds) return;

    const bbox = {
      xmin: bounds.getWest(),
      ymin: bounds.getSouth(),
      xmax: bounds.getEast(),
      ymax: bounds.getNorth(),
      spatialReference: { wkid: 4326 }
    };

    try {
      await fetchWfsLayerIncremental(
        map,
        'seia-data',
        'epsa:us_seia_data',
        { xmin: bbox.xmin, ymin: bbox.ymin, xmax: bbox.xmax, ymax: bbox.ymax },
        lastSeiaDataBbox,
        seiaDataCurrentFeatures,
        true // Enable simplification for SEIA data
      );
    } catch (error) {
      console.error('Error fetching SEIA data:', error);
    }
  }, [map, fetchWfsLayerIncremental]);

  // Function to update transmission territories data based on viewport
  const updateTransmissionLines = useCallback(async () => {
    if (!map || !transmissionLinesEnabled.current) return;

    // Check zoom level before making request
    const zoomCheck = checkZoomLevel(map, 'transmissionLines');
    if (!zoomCheck.isValid && zoomCheck.minZoom !== undefined && zoomCheck.currentZoom !== undefined) {
      showZoomWarning('transmissionLines', zoomCheck.minZoom, zoomCheck.currentZoom);
      return;
    }

    const bounds = map.getBounds();
    if (!bounds) return;

    const bboxString = getBufferedBboxFromBounds(bounds, getZoomBufferDegrees(map.getZoom()));
    if (lastTransmissionLinesBbox.current === bboxString) return;
    lastTransmissionLinesBbox.current = bboxString;

    const layerKey = 'transmission-lines';
    const { signal, generation } = beginWfsFetch(layerKey);

    try {
      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const params = buildBufferedWfsGetFeatureParams({ typeName: 'epsa:transmission_lines', bbox: bboxString });

      const url = `${GEOSERVER_URL}/wfs?${params.toString()}`;
      console.log('Fetching transmission lines data...');
      const response = await fetchGeoserver(url.toString(), { signal });
      const data = await response.json();
      applyWfsSourceData(layerKey, generation, layerKey, data);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Error fetching transmission lines:', error);
      notifyLayerLoadError('transmission lines', error);
    }
  }, [map, beginWfsFetch, applyWfsSourceData]);

  // Function to update oil and gas wells data based on viewport
  const updateOilAndGasWells = useCallback(async () => {
    if (!map || !oilAndGasWellsEnabled.current) return;

    // Check zoom level before making request
    const zoomCheck = checkZoomLevel(map, 'oilAndGasWells');
    if (!zoomCheck.isValid && zoomCheck.minZoom !== undefined && zoomCheck.currentZoom !== undefined) {
      showZoomWarning('oilAndGasWells', zoomCheck.minZoom, zoomCheck.currentZoom);
      return;
    }

    const bounds = map.getBounds();
    if (!bounds) return;

    const d = getZoomBufferDegrees(map.getZoom());
    const newBbox = {
      xmin: bounds.getWest() - d,
      ymin: bounds.getSouth() - d,
      xmax: bounds.getEast() + d,
      ymax: bounds.getNorth() + d,
    };

    // Skip if bbox hasn't changed
    if (lastOilAndGasWellsBbox.current && 
        lastOilAndGasWellsBbox.current.xmin === newBbox.xmin &&
        lastOilAndGasWellsBbox.current.ymin === newBbox.ymin &&
        lastOilAndGasWellsBbox.current.xmax === newBbox.xmax &&
        lastOilAndGasWellsBbox.current.ymax === newBbox.ymax) {
      return;
    }

    try {
      await fetchWfsLayerIncremental(
        map,
        'oil-and-gas-wells',
        'epsa:oil_and_gas_wells',
        newBbox,
        lastOilAndGasWellsBbox,
        oilAndGasWellsCurrentFeatures
      );
    } catch (error) {
      console.error('Error fetching Oil & Gas Wells:', error);
      // Fallback: fetch entire bbox on error
      try {
        const GEOSERVER_URL = GEOSERVER_BASE_URL;
        const params = buildBufferedWfsGetFeatureParams({
          typeName: 'epsa:oil_and_gas_wells',
          bbox: `${newBbox.xmin},${newBbox.ymin},${newBbox.xmax},${newBbox.ymax}`,
        });
        const url = `${GEOSERVER_URL}/wfs?${params.toString()}`;
        const response = await fetchGeoserver(url.toString());
        const data = await response.json();
        const source = map.getSource('oil-and-gas-wells') as mapboxgl.GeoJSONSource;
        if (source) {
          source.setData(data);
          lastOilAndGasWellsBbox.current = newBbox;
          oilAndGasWellsCurrentFeatures.current = data.features || [];
        }
      } catch (fallbackError) {
        console.error('Fallback fetch also failed:', fallbackError);
      }
    }
  }, [map, fetchWfsLayerIncremental]);

  const updateBrownfields = useCallback(async () => {
    if (!map || !brownfieldsEnabled.current) return;

    // Check zoom level before making request
    const zoomCheck = checkZoomLevel(map, 'brownfields');
    if (!zoomCheck.isValid && zoomCheck.minZoom !== undefined && zoomCheck.currentZoom !== undefined) {
      showZoomWarning('brownfields', zoomCheck.minZoom, zoomCheck.currentZoom);
      return;
    }

    const bounds = map.getBounds();
    if (!bounds) return;

    const d = getZoomBufferDegrees(map.getZoom());
    const newBbox = {
      xmin: bounds.getWest() - d,
      ymin: bounds.getSouth() - d,
      xmax: bounds.getEast() + d,
      ymax: bounds.getNorth() + d,
    };

    // Skip if bbox hasn't changed
    if (lastBrownfieldsBbox.current && 
        lastBrownfieldsBbox.current.xmin === newBbox.xmin &&
        lastBrownfieldsBbox.current.ymin === newBbox.ymin &&
        lastBrownfieldsBbox.current.xmax === newBbox.xmax &&
        lastBrownfieldsBbox.current.ymax === newBbox.ymax) {
      return;
    }

    try {
      await fetchWfsLayerIncremental(
        map,
        'brownfields',
        'epsa:brownfields',
        newBbox,
        lastBrownfieldsBbox,
        brownfieldsCurrentFeatures
      );
    } catch (error) {
      console.error('Error fetching Brownfields:', error);
      // Fallback: fetch entire bbox on error
      try {
        const GEOSERVER_URL = GEOSERVER_BASE_URL;
        const params = buildBufferedWfsGetFeatureParams({
          typeName: 'epsa:brownfields',
          bbox: `${newBbox.xmin},${newBbox.ymin},${newBbox.xmax},${newBbox.ymax}`,
        });
        const url = `${GEOSERVER_URL}/wfs?${params.toString()}`;
        const response = await fetchGeoserver(url.toString());
        const data = await response.json();
        const source = map.getSource('brownfields') as mapboxgl.GeoJSONSource;
        if (source) {
          source.setData(data);
          lastBrownfieldsBbox.current = newBbox;
          brownfieldsCurrentFeatures.current = data.features || [];
        }
      } catch (fallbackError) {
        console.error('Fallback fetch also failed:', fallbackError);
      }
    }
  }, [map, fetchWfsLayerIncremental]);

  const updateDataCentre = useCallback(async () => {
    if (!map || !dataCentreEnabled.current) return;

    // Check zoom level before making request
    const zoomCheck = checkZoomLevel(map, 'dataCentre');
    if (!zoomCheck.isValid && zoomCheck.minZoom !== undefined && zoomCheck.currentZoom !== undefined) {
      showZoomWarning('dataCentre', zoomCheck.minZoom, zoomCheck.currentZoom);
      return;
    }

    const bounds = map.getBounds();
    if (!bounds) return;

    const d = getZoomBufferDegrees(map.getZoom());
    const newBbox = {
      xmin: bounds.getWest() - d,
      ymin: bounds.getSouth() - d,
      xmax: bounds.getEast() + d,
      ymax: bounds.getNorth() + d,
    };

    // Skip if bbox hasn't changed
    if (lastDataCentreBbox.current && 
        lastDataCentreBbox.current.xmin === newBbox.xmin &&
        lastDataCentreBbox.current.ymin === newBbox.ymin &&
        lastDataCentreBbox.current.xmax === newBbox.xmax &&
        lastDataCentreBbox.current.ymax === newBbox.ymax) {
      return;
    }

    try {
      await fetchWfsLayerIncremental(
        map,
        'data-centre',
        'epsa:us_datacenters',
        newBbox,
        lastDataCentreBbox,
        dataCentreCurrentFeatures
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Error fetching Data Centre:', error);
      // Fallback: fetch entire bbox on error
      try {
        const GEOSERVER_URL = GEOSERVER_BASE_URL;
        const params = buildBufferedWfsGetFeatureParams({
          typeName: 'epsa:us_datacenters',
          bbox: `${newBbox.xmin},${newBbox.ymin},${newBbox.xmax},${newBbox.ymax}`,
        });
        const url = `${GEOSERVER_URL}/wfs?${params.toString()}`;
        const response = await fetchGeoserver(url.toString());
        const data = await response.json();
        const source = map.getSource('data-centre') as mapboxgl.GeoJSONSource;
        if (source) {
          source.setData(data);
          lastDataCentreBbox.current = newBbox;
          dataCentreCurrentFeatures.current = data.features || [];
        }
      } catch (fallbackError) {
        if (fallbackError instanceof DOMException && fallbackError.name === 'AbortError') return;
        console.error('Fallback fetch also failed:', fallbackError);
      }
    }
  }, [map, fetchWfsLayerIncremental]);

  const updateAsrTowers = useCallback(async () => {
    if (!map || !asrTowersEnabled.current) return;

    // Check zoom level before making request
    const zoomCheck = checkZoomLevel(map, 'faaAsrTowers');
    if (!zoomCheck.isValid && zoomCheck.minZoom !== undefined && zoomCheck.currentZoom !== undefined) {
      // showZoomWarning('faaAsrTowers', zoomCheck.minZoom, zoomCheck.currentZoom);
      return;
    }

    const bounds = map.getBounds();
    if (!bounds) return;

    const bbox = {
      xmin: bounds.getWest(),
      ymin: bounds.getSouth(),
      xmax: bounds.getEast(),
      ymax: bounds.getNorth(),
      spatialReference: { wkid: 4326 }
    };

    const bboxString = `${bbox.xmin},${bbox.ymin},${bbox.xmax},${bbox.ymax}`;
    // Skip update if bbox hasn't changed significantly
    if (lastAsrTowersBbox.current === bboxString) return;
    lastAsrTowersBbox.current = bboxString;

    const layerKey = 'faa-asr-towers';
    const { signal, generation } = beginWfsFetch(layerKey);

    try {
      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const params = buildBufferedWfsGetFeatureParams({ typeName: 'epsa:us_asr_towers', bbox: bboxString });
      const url = `${GEOSERVER_URL}/wfs?${params.toString()}`;
      console.log('Fetching ASR Towers data...');
      const response = await fetchGeoserver(url.toString(), { signal });
      const data = await response.json();
      applyWfsSourceData(layerKey, generation, layerKey, data);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Error fetching ASR Towers:', error);
      notifyLayerLoadError('ASR towers', error);
    }
  }, [map, beginWfsFetch, applyWfsSourceData]);

  const updateFaaObstacles = useCallback(async () => {
    if (!map || !faaObstaclesEnabled.current) return;

    // Check zoom level before making request
    const zoomCheck = checkZoomLevel(map, 'faaObstacles');
    if (!zoomCheck.isValid && zoomCheck.minZoom !== undefined && zoomCheck.currentZoom !== undefined) {
      showZoomWarning('faaObstacles', zoomCheck.minZoom, zoomCheck.currentZoom);
      return;
    }

    const bounds = map.getBounds();
    if (!bounds) return;

    const d = getZoomBufferDegrees(map.getZoom());
    const bbox = {
      xmin: bounds.getWest() - d,
      ymin: bounds.getSouth() - d,
      xmax: bounds.getEast() + d,
      ymax: bounds.getNorth() + d,
      spatialReference: { wkid: 4326 }
    };

    const bboxString = `${bbox.xmin},${bbox.ymin},${bbox.xmax},${bbox.ymax}`;
    // Skip update if bbox hasn't changed significantly
    if (lastFaaObstaclesBbox.current === bboxString) return;
    lastFaaObstaclesBbox.current = bboxString;

    const layerKey = 'faa-obstacles';
    const { signal, generation } = beginWfsFetch(layerKey);

    try {
      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const params = buildBufferedWfsGetFeatureParams({ typeName: 'epsa:us_faa_obstacles', bbox: bboxString });
      const url = `${GEOSERVER_URL}/wfs?${params.toString()}`;
      console.log('Fetching FAA Obstacles data...');
      const response = await fetchGeoserver(url.toString(), { signal });
      const data = await response.json();
      applyWfsSourceData(layerKey, generation, layerKey, data);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Error fetching FAA Obstacles:', error);
      notifyLayerLoadError('FAA obstacles', error);
    }
  }, [map, beginWfsFetch, applyWfsSourceData]);

  // Add event listeners for map movement
  useEffect(() => {
    if (!map) return;

    const runViewportLayerUpdates = () => {
      updateDistributionLines();
      updateSeiaData();
      updateTransmissionLines();
      updateNaturalGasPipelines();
      updateSubstation();
      updateArchaeologicalPlaces();
      updateOilAndGasWells();
      updateBrownfields();
      updateDataCentre();
      updateAsrTowers();
      updateFaaObstacles();
      updatePowerPlants();
      updateWindTurbines();
    };

    const handleMapMove = () => {
      if (mapMoveDebounceRef.current) {
        clearTimeout(mapMoveDebounceRef.current);
      }
      mapMoveDebounceRef.current = setTimeout(runViewportLayerUpdates, 250);
    };

    map.on('moveend', handleMapMove);
    map.on('zoomend', handleMapMove);

    return () => {
      if (mapMoveDebounceRef.current) {
        clearTimeout(mapMoveDebounceRef.current);
      }
      map.off('moveend', handleMapMove);
      map.off('zoomend', handleMapMove);
    };
  }, [map, updateArchaeologicalPlaces, updateBrownfields, updateDataCentre, updateDistributionLines, updateSeiaData, updateTransmissionLines, updateSubstation, updateOilAndGasWells, updateAsrTowers, updateFaaObstacles, updatePowerPlants, updateWindTurbines]);

  const handleParcelClick = useCallback(async (e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features) return;


    // Un-highlight all previously selected features
    selectedFeaturesRef.current.forEach(feature => {
      if (feature.id) {
        map.setFeatureState(
          { source: 'parcels', sourceLayer: 'parcels', id: feature.id },
          { selected: false }
        );
      }
    });

    // Only use the first feature under the click
    const feature = e.features[0];

    // Highlight the new selection
    if (feature.id) {
      map.setFeatureState(
        { source: 'parcels', sourceLayer: 'parcels', id: feature.id },
        { selected: true }
      );
    }

    // Set the new selection
    selectedFeaturesRef.current = [feature];
    
    // Use only tile data - no API call to save parcel credits
    // Full parcel details are available when generating a report
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'parcel',
        // The title carries the APN, so it is withheld along with the fields.
        title: parcelDetailLocked
          ? 'Parcel'
          : `Parcel ${feature.properties?.parcel_id ?? ''}`.trim(),
        feature: feature as any,
        grouped: processParcelProperties(feature.properties || {}, parcelDetailLocked)
      });
    }
    return;
    
    // No unconditional fallback here to avoid overriding other handlers
  }, [map, parcelDetailLocked]);

const handleNCEDClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:nced',
        layers: 'epsa:nced',
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        console.log('NCED feature data:', feature);
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || feature.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'nced',
            title: 'NCED',
            feature: gisFeature,
            grouped: processNCEDProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching NCED data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleSentimentAnalysisClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:sentiment_analysis',
        layers: 'epsa:sentiment_analysis',
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        console.log('Sentiment Analysis feature data:', feature);
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || feature.id?.toString() || '',
          properties: feature.properties
        };
        
        // Show large popup instead of regular popup
        setSentimentPopupData({
          isOpen: true,
          feature: gisFeature,
        });
      }
    } catch (error) {
      console.error('Error fetching Sentiment Analysis data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleCSALayerClick = useCallback(async (
    e: mapboxgl.MapMouseEvent,
    wmsLayerName: 'epsa:csa_bess' | 'epsa:csa_dc' | 'epsa:csa_solar',
    layerLabel: 'CSA BESS' | 'CSA DC' | 'CSA Solar'
  ) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: wmsLayerName,
        layers: wmsLayerName,
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        console.log(`${layerLabel} feature data:`, feature);
        const kindByLayer: Record<typeof wmsLayerName, CsaLayerKind> = {
          'epsa:csa_bess': 'csa_bess',
          'epsa:csa_dc': 'csa_dc',
          'epsa:csa_solar': 'csa_solar',
        };
        const normalizedProps = normalizeCSAProperties(
          feature.properties || {},
          kindByLayer[wmsLayerName]
        );
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || feature.id?.toString() || '',
          properties: normalizedProps
        };

        // Reuse existing sentiment large popup experience for CSA layers.
        setSentimentPopupData({
          isOpen: true,
          feature: gisFeature,
        });
      }
    } catch (error) {
      console.error(`Error fetching ${layerLabel} data:`, error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleCsaBessClick = useCallback((e: mapboxgl.MapMouseEvent) => {
    return handleCSALayerClick(e, 'epsa:csa_bess', 'CSA BESS');
  }, [handleCSALayerClick]);

  const handleCsaDcClick = useCallback((e: mapboxgl.MapMouseEvent) => {
    return handleCSALayerClick(e, 'epsa:csa_dc', 'CSA DC');
  }, [handleCSALayerClick]);

  const handleCsaSolarClick = useCallback((e: mapboxgl.MapMouseEvent) => {
    return handleCSALayerClick(e, 'epsa:csa_solar', 'CSA Solar');
  }, [handleCSALayerClick]);

  // Opportunity Zones info via WMS GetFeatureInfo
  const handleOpportunityZonesClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:opportunity_zones',
        layers: 'epsa:opportunity_zones',
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        console.log('Opportunity Zones feature data:', feature);
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || feature.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'opportunityZones',
            title: 'Opportunity Zones',
            feature: gisFeature,
            grouped: processOpportunityZonesProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching Opportunity Zones data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  // New: AHJ/US Places info via WMS GetFeatureInfo
  const handleAHJPlacesClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:us_places',
        layers: 'epsa:us_places',
        featureCount: 10,
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();

      if (data.features && data.features.length > 0 && currentClickIdRef.current) {
        data.features.forEach((feature: any, idx: number) => {
          const gisFeature: GeoJSON.Feature = {
            type: 'Feature',
            geometry: feature.geometry,
            id: feature.properties.geoid?.toString() || `${idx}`,
            properties: feature.properties
          };
          submitClickResult(currentClickIdRef.current as number, {
            key: `ahj-${gisFeature.id}`,
            title: feature.properties.name || feature.properties.namelsad || `Place #${idx + 1}`,
            feature: gisFeature,
            grouped: processAHJProperties(feature.properties || {})
          });
        });
      }
    } catch (error) {
      console.error('Error fetching US Places (AHJ) data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleISOoperatorsClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:independent_system_operators',
        layers: 'epsa:independent_system_operators',
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.name?.toString() || feature.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'isoOperator',
            title: feature.properties.name?.toString() || 'ISO Operator',
            feature: gisFeature,
            grouped: processISOOperatorsProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching Independent System Operators data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);
  
  const handleSchoolDistrictsClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:school_district_boundary',
        layers: 'epsa:school_district_boundary',
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || feature.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'schoolDistrict',
            title: feature.properties.name?.toString() || 'School District',
            feature: gisFeature,
            grouped: processSchoolDistrictProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching School District data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleCriticalHabitatClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:critical_habitat',
        layers: 'epsa:critical_habitat',
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);
      console.log('WMS GetFeatureInfo response:', response); // Debugging line
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || feature.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'criticalHabitat',
            title: 'Critical Habitat',
            feature: gisFeature,
            grouped: processCriticalHabitatProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching Critical Habitat data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleEndangeredSpeciesRangeClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:endangered_species_range',
        layers: 'epsa:endangered_species_range',
        featureCount: 50,
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();

      // Handle multiple overlapping features
      if (data.features && data.features.length > 0 && currentClickIdRef.current) {
        // Fetch images for all features in parallel
        const featuresWithImages = await Promise.all(
          data.features.map(async (feature: any, idx: number) => {
            const scientificName = feature.properties?.scientific_name;
            let imageUrl: string | null = null;
            
            // Fetch image URL from Firebase Storage
            if (scientificName) {
              try {
                imageUrl = await getSpeciesImageUrl(scientificName);
              } catch (error) {
                console.warn(`Failed to fetch image for ${scientificName}:`, error);
              }
            }
            
            // Add image_url to feature properties
            const enrichedProperties = {
              ...feature.properties,
              image_url: imageUrl
            };
            
            const gisFeature: GeoJSON.Feature = {
              type: 'Feature',
              geometry: feature.geometry,
              id: feature.properties.id?.toString() || feature.id?.toString() || `${idx}`,
              properties: enrichedProperties
            };
            
            return {
              gisFeature,
              idx,
              imageUrl
            };
          })
        );
        
        // Submit all features with their images
        featuresWithImages.forEach(({ gisFeature, idx }) => {
          const key = `endangeredSpeciesRange-${gisFeature.id}`;
          const title = gisFeature.properties.comman_name || 
                       gisFeature.properties.scientific_name || 
                       `Endangered Species Range #${idx + 1}`;

          submitClickResult(currentClickIdRef.current as number, {
            key,
            title,
            feature: gisFeature,
            grouped: processEndangeredSpeciesRangeProperties(gisFeature.properties || {})
          });
        });
      }
    } catch (error) {
      console.error('Error fetching Endangered Species Range data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);


  const updateNaturalGasPipelines = useCallback(async () => {
    if (!map || !pipelinesEnabled.current) return;

    // Check zoom level before making request
    const zoomCheck = checkZoomLevel(map, 'naturalGasPipelines');
    if (!zoomCheck.isValid && zoomCheck.minZoom !== undefined && zoomCheck.currentZoom !== undefined) {
      showZoomWarning('naturalGasPipelines', zoomCheck.minZoom, zoomCheck.currentZoom);
      return;
    }

    const bounds = map.getBounds();
    if (!bounds) return;
    const d = getZoomBufferDegrees(map.getZoom());
    const bbox = {
      xmin: bounds.getWest() - d,
      ymin: bounds.getSouth() - d,
      xmax: bounds.getEast() + d,
      ymax: bounds.getNorth() + d
    };
    
    try {
      await fetchWfsLayerIncremental(
        map,
        'natural-gas-pipelines',
        'epsa:us_pipelines',
        bbox,
        lastPipelinesBbox,
        pipelinesCurrentFeatures,
        false // Disable simplification for pipelines
      );
    } catch (error) {
      console.error('Error fetching pipelines:', error);
    }
  }, [map, fetchWfsLayerIncremental]);

  const handleStateWetlandClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:state_wetlands',
        layers: 'epsa:state_wetlands',
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const identifyUrl = `${GEOSERVER_URL}/wms?${params.toString()}`;

      const response = await fetchGeoserver(identifyUrl);
      
      // Check if response is ok
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      // Get response as text first to check format
      const responseText = await response.text();
      
      // Try to parse as JSON
      let data;
      try {
        data = JSON.parse(responseText);
      } catch (parseError) {
        console.error('Failed to parse JSON response:', parseError);
        return;
      }

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'stateWetland',
            title: 'State Wetland',
            feature: gisFeature,
            grouped: processStateWetlandProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching State Wetland data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleWaterBodiesClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:waterbodies',
        layers: 'epsa:waterbodies',
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const identifyUrl = `${GEOSERVER_URL}/wms?${params.toString()}`;

      const response = await fetchGeoserver(identifyUrl);
      
      // Check if response is ok
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      // Get response as text first to check format
      const responseText = await response.text();
      
      // Try to parse as JSON
      let data;
      try {
        data = JSON.parse(responseText);
      } catch (parseError) {
        console.error('Failed to parse JSON response:', parseError);
        return;
      }

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'waterBodies',
            title: 'Water Body',
            feature: gisFeature,
            grouped: processWaterBodiesProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching Water Bodies data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleFederalWetlandClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:wetland',
        layers: 'epsa:wetland',
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const url = `${GEOSERVER_URL}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);
      
      // Check if response is ok
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      // Get response as text first to check format
      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];

        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.wetland_type?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'federalWetland',
            title: 'Federal Wetland',
            feature: gisFeature,
            grouped: processFederalWetlandProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching Federal Wetland data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleRetailTerritoriesClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
     
      const bounds = map.getBounds();
      if (!bounds) return;

      const zoomLevel = map.getZoom();
      const buffer = zoomLevel < 10 ? 0.01 : zoomLevel < 15 ? 0.001 : zoomLevel < 18 ? 0.0001 : 0.00001;
      const bufferedBbox = getBufferedBboxFromPoint(e.lngLat.lat, e.lngLat.lng, buffer as number);

      // Build parameters object matching the Leaflet implementation
      const params = new URLSearchParams({
        SERVICE: 'WMS',
        VERSION: '1.1.1',
        REQUEST: 'GetFeatureInfo',
        SRS: 'EPSG:4326',
        TRANSPARENT: 'true',
        QUERY_LAYERS: 'epsa:electric_retail_service_territory',
        LAYERS: 'epsa:electric_retail_service_territory',
        INFO_FORMAT: 'application/json',
        WIDTH: '3',
        HEIGHT: '3',
        BBOX: bufferedBbox,
        X: '1',
        Y: '1',
        FEATURE_COUNT: '10' // allow multiple
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const url = `${GEOSERVER_URL}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);
      
      // Check if response is ok
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      // Get response as text first to check format
      const data = await response.json();

      if (data.features && data.features.length > 0 && currentClickIdRef.current) {
        data.features.forEach((feature: any, idx: number) => {
          const gisFeature: GeoJSON.Feature = {
            type: 'Feature',
            geometry: feature.geometry,
            id: feature.properties.id?.toString() || `${idx}`,
            properties: feature.properties
          };
          const key = `retailServiceTerritories-${gisFeature.id}`;
          const title = feature.properties.utility_name
            ? `Retail Territory - ${feature.properties.utility_name}`
            : `Retail Territory #${idx + 1}`;

          submitClickResult(currentClickIdRef.current as number, {
            key,
            title,
            feature: gisFeature,
            grouped: processRetailTerritoriesProperties(feature.properties || {})
          });
        });
      }
    } catch (error) {
      console.error('Error fetching Reatil Service data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleDistributionNetworkCoverageClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:utility_coverage',
        layers: 'epsa:utility_coverage',
        featureCount: 5,
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const url = `${GEOSERVER_URL}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      if (data.features && data.features.length > 0 && currentClickIdRef.current) {
        data.features.forEach((feature: GeoJSON.Feature, idx: number) => {
          const props = (feature.properties || {}) as Record<string, unknown>;
          const label =
            props.utility_name ??
            props.owner_name ??
            props.name ??
            `Coverage #${idx + 1}`;
          const gisFeature: GeoJSON.Feature = {
            type: 'Feature',
            geometry: feature.geometry,
            id: String(props.id ?? idx),
            properties: props,
          };
          submitClickResult(currentClickIdRef.current as number, {
            key: `distributionNetworkCoverage-${gisFeature.id}`,
            title: String(label),
            feature: gisFeature,
            grouped: processDistributionNetworkCoverageProperties(props as Record<string, any>),
          });
        });
      }
    } catch (error) {
      console.error('Error fetching distribution network coverage:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleFloodlandsClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:floodland',
        layers: 'epsa:floodland',
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const url = `${GEOSERVER_URL}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'flood',
            title: feature.properties.fld_zone ? `Flood ${feature.properties.fld_zone}` : 'Floodland',
            feature: gisFeature,
            grouped: processFloodlandProperties(feature.properties || {})
          });
        }
        return;
      }
    } catch (error) {
      console.error('Error fetching Floodland data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleBroadbandClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:fiber_optics_data',
        layers: 'epsa:fiber_optics_data',
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const url = `${GEOSERVER_URL}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();

      const features = data?.features || [];
      if (!features.length) return;

      const f = features[0];
      if (currentClickIdRef.current) {
        submitClickResult(currentClickIdRef.current, {
          key: 'broadband',
          title: 'Fiber Broadband',
          feature: f as any,
          grouped: processBroadbandProperties((f as any).properties || {})
        });
      }
    } catch (err) {
      console.error('Error fetching Broadband info:', err);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleFiberOpticCableClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    const f = e.features[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'fiberOpticCable',
        title: 'Fiber Optic Cable',
        feature: f as any,
        grouped: processFiberOpticCableProperties((f as any).properties || {})
      });
    }
  }, [map]);

  const handleNationalRiskIndexClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:us_national_risk_index',
        layers: 'epsa:us_national_risk_index',
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const url = `${GEOSERVER_URL}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();

      const features = data?.features || [];
      if (!features.length) return;

      const f = features[0];
      if (currentClickIdRef.current) {
        submitClickResult(currentClickIdRef.current, {
          key: 'nationalRiskIndex',
          title: f?.properties?.national_risk_index_rating_composite
            ? `NRI: ${String(f.properties.national_risk_index_rating_composite).replace(/_/g,' ').replace(/^(.)/, (m) => m.toUpperCase())}`
            : 'National Risk Index',
          feature: f as any,
          grouped: processNationalRiskIndexProperties((f as any).properties || {})
        });
      }
    } catch (err) {
      console.error('Error fetching National Risk Index info:', err);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleEarthquakeHazardClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:us_earthquake_hazard',
        layers: 'epsa:us_earthquake_hazard',
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const url = `${GEOSERVER_URL}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();

      const features = data?.features || [];
      if (!features.length) return;

      const f = features[0];
      if (currentClickIdRef.current) {
        submitClickResult(currentClickIdRef.current, {
          key: 'earthquakeHazard',
          title: (processEarthquakeHazardProperties((f as any).properties || {})['Earthquake Hazard']?.['Category']) || 'Earthquake Hazard',
          feature: f as any,
          grouped: processEarthquakeHazardProperties((f as any).properties || {})
        });
      }
    } catch (err) {
      console.error('Error fetching Earthquake Hazard info:', err);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleHailRiskClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:us_hail_risk',
        layers: 'epsa:us_hail_risk',
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const url = `${GEOSERVER_URL}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();

      const features = data?.features || [];
      if (!features.length) return;

      const f = features[0];
      if (currentClickIdRef.current) {
        const props = (f?.properties || {}) as Record<string, any>;
        const title = props.hail_rating || (props.county ? `Hail Risk – ${props.county}` : 'Hail Risk');
        submitClickResult(currentClickIdRef.current, {
          key: 'hailRisk',
          title,
          feature: f as any,
          grouped: processHailRiskProperties(props)
        });
      }
    } catch (err) {
      console.error('Error fetching Hail Risk info:', err);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleLandCoverClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:Annual_NLCD_LndCov_2025_CU_C1V2',
        layers: 'epsa:Annual_NLCD_LndCov_2025_CU_C1V2',
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const url = `${GEOSERVER_URL}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();

      const features = data?.features || [];
      if (!features.length) return;

      const f = features[0];
      if (currentClickIdRef.current) {
        const props = (f?.properties || {}) as Record<string, any>;
        submitClickResult(currentClickIdRef.current, {
          key: 'landCover',
          title: getLandCoverClassName(props) || 'Land Cover',
          feature: f as any,
          grouped: processLandCoverProperties(props)
        });
      }
    } catch (err) {
      console.error('Error fetching Land Cover info:', err);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleDatasetWmsClick = useCallback(async (e: mapboxgl.MapMouseEvent, key: string) => {
    if (interactionsDisabledRef.current) return;
    const cfg = DATASET_WMS_LAYERS[key];
    if (!map || !cfg) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      // Query the map as drawn (real viewport, pixel and style) so point symbols and the
      // scale-dependent rules hit the same way they render; BUFFER widens the click target.
      const canvas = map.getCanvas();
      const b = map.getBounds();
      if (!b) return;
      const params = new URLSearchParams({
        SERVICE: 'WMS',
        VERSION: '1.1.1',
        REQUEST: 'GetFeatureInfo',
        SRS: 'EPSG:4326',
        LAYERS: cfg.geoserverLayer,
        QUERY_LAYERS: cfg.geoserverLayer,
        STYLES: cfg.style ?? '',
        INFO_FORMAT: 'application/json',
        BBOX: `${b.getWest()},${b.getSouth()},${b.getEast()},${b.getNorth()}`,
        WIDTH: String(canvas.clientWidth),
        HEIGHT: String(canvas.clientHeight),
        X: String(Math.round(e.point.x)),
        Y: String(Math.round(e.point.y)),
        BUFFER: '10',
        FEATURE_COUNT: '5',
      });
      const response = await fetchGeoserver(`${GEOSERVER_BASE_URL}/wms?${params.toString()}`);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();

      const f = (data?.features || [])[0];
      if (!f || !currentClickIdRef.current) return;
      const props = (f.properties || {}) as Record<string, any>;
      const grouped = key === 'windSpeed' ? processWindSpeedProperties(props) : processDatasetProperties(cfg.title, props);
      if (!Object.keys(grouped).length) return;
      submitClickResult(currentClickIdRef.current, {
        key,
        title: (key !== 'windSpeed' && (props.name || props.site_name || props.well_name)) || cfg.title,
        feature: f as any,
        grouped,
      });
    } catch (err) {
      console.error(`Error fetching ${cfg.title} info:`, err);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleOpenInfraMapClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    const f = e.features[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'openinfra',
        title: 'OpenInfraMap',
        feature: f as any,
        grouped: processOpenInfraMapProperties((f as any).properties || {})
      });
    }
  }, [map]);

  const handleStatesClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:state_boundary',
        layers: 'epsa:state_boundary',
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const identifyUrl = `${GEOSERVER_URL}/wms?${params.toString()}`;

      const response = await fetchGeoserver(identifyUrl);
      
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const responseText = await response.text();
      
      let data;
      try {
        data = JSON.parse(responseText);
      } catch (parseError) {
        console.error('Failed to parse JSON response:', parseError);
        return;
      }

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];

        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'states',
            title: feature.properties.name?.toString() || 'State',
            feature: gisFeature,
            grouped: processStatesProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching States data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleCountiesClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:county_boundary',
        layers: 'epsa:county_boundary',
      });

      const GEOSERVER_URL = GEOSERVER_BASE_URL;
      const identifyUrl = `${GEOSERVER_URL}/wms?${params.toString()}`;

      const response = await fetchGeoserver(identifyUrl);
      
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const responseText = await response.text();
      
      let data;
      try {
        data = JSON.parse(responseText);
      } catch (parseError) {
        console.error('Failed to parse JSON response:', parseError);
        return;
      }

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];

        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'counties',
            title: feature.properties.name?.toString() || 'County',
            feature: gisFeature,
            grouped: processCountiesProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching counties Lines data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  const handleEnergyCommunity = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:energy_community',
        layers: 'epsa:energy_community',
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || feature.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'energyCommunity',
            title: 'Energy Community',
            feature: gisFeature,
            grouped: processEnergyCommunityProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching Energy Community data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);
  
  // Removed old EC-specific handlers (FFE Threshold and Coal Closure) now that EC is a single layer
  
  const handlePersistentPovertyCounty = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:ec_lic_AdditionalSelectionCriteriaGeographicOption2',
        layers: 'epsa:ec_lic_AdditionalSelectionCriteriaGeographicOption2',
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || feature.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'persistentPovertyCounty',
            title: 'Persistent Poverty County',
            feature: gisFeature,
            grouped: processPersistentPovertyProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching Persistent Poverty County | Option 2 data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);
  
  const handleCejstEnergy = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:ec_lic_AdditionalSelectionCriteriaGeographicOption1',
        layers: 'epsa:ec_lic_AdditionalSelectionCriteriaGeographicOption1',
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        console.log('Cejst Energy feature data:', feature);
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || feature.id?.toString() || '',
          properties: feature.properties
        };
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'cejstEnergy',
            title: 'CEJST Energy',
            feature: gisFeature,
            grouped: processCEJSTEnergyProperties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching CEJST Energy | Option 1 data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);
  
  const handleCategory1Eligibility = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;

    map.getCanvas().style.cursor = 'wait';

    try {
      const geoserver = GEOSERVER_BASE_URL;
      const params = buildBufferedWmsGetFeatureInfoParams(map, e, {
        queryLayers: 'epsa:ec_lic_Category_1_Eligibility_from_20240901_through',
        layers: 'epsa:ec_lic_Category_1_Eligibility_from_20240901_through',
      });

      const url = `${geoserver}/wms?${params.toString()}`;
      const response = await fetchGeoserver(url);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();

      if (data.features && data.features.length > 0) {
        const feature = data.features[0];
        console.log('Category 1 feature data:', feature);
        const gisFeature: GeoJSON.Feature = {
          type: 'Feature',
          geometry: feature.geometry,
          id: feature.properties.id?.toString() || feature.id?.toString() || '',
          properties: feature.properties
        };
        console.log('Category 1 GIS Feature:', gisFeature);
        if (currentClickIdRef.current) {
          submitClickResult(currentClickIdRef.current, {
            key: 'category1Eligibility',
            title: 'Category 1 Eligibility',
            feature: gisFeature,
            grouped: processCategory1Properties(feature.properties || {})
          });
        }
      }
    } catch (error) {
      console.error('Error fetching Category 1 data:', error);
    } finally {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

const handlePopupDisplay = useCallback((feature: any, lngLat: mapboxgl.LngLat, type: 'parcel' | 'schoolDistrict' | 'nced' | 'waterBody' | 'sentimentAnalysis' | 'archaeological' | 'criticalHabitat' | 'transmission' | 'flood' | 'distributionLines' | 'openinfra' | 'retailServiceTerritories' | 'states' | 'substations' | 'counties' | 'naturalGasPipelines' | 'wetland' | 'stateWetland' | 'powerPlant' | 'windTurbine' | 'oilWell' | 'broadband' | 'zoning' | 'energyCommunity' | 'persistentPovertyCounty' | 'cejstEnergy' | 'category1Eligibility' | 'isoOperator' | 'authorityHavingJurisdiction' | 'brownfields' | 'dataCentre' | 'fiberOpticCable' | 'seiaData' ) => {
  if (!map || !isMounted.current) return;

  // Remove existing popup if any
  if (popupRef.current) {
    popupRef.current.remove();
  }

  safeMapOperation(map => {
    let newPopup: mapboxgl.Popup | null = null; // Use a local variable first
    switch (type) {
      case 'parcel':
        newPopup = new ParcelPopup({
          feature,
          lngLat,
          map,
          locked: parcelDetailLocked,
          onUnlock: () => navigate('/layer-packs'),
        });
        break;
      case 'nced':
        newPopup = new NCEDPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'isoOperator':
        newPopup = new ISOOperatorsPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'schoolDistrict':
        newPopup = new SchoolDistrictPopup({
          feature,
          lngLat,
          map,
        });
      break;
      case 'archaeological':
        newPopup = new ArchaeologicalPlacesPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'criticalHabitat':
        newPopup = new CriticalHabitatPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'transmission':
        newPopup = new TransmissionLinesPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'brownfields':
        newPopup = new BrownfieldsPopup({
          feature,
          lngLat,
          map
        });
        break;
      case 'dataCentre':
        newPopup = new DataCentrePopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'distributionLines':
        newPopup = new DistributionLinesPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'seiaData':
        newPopup = new SeiaDataPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'openinfra':
        newPopup = new OpenInfraMapPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'retailServiceTerritories':
        newPopup = new RetailTerritoriesPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'states':
        newPopup = new StatesPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'substations':
        newPopup = new SubstationsPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'counties':
        newPopup = new CountiesPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'naturalGasPipelines':
        newPopup = new NaturalGasPipelinesPopup({ feature, lngLat, map });
        break;
      case 'wetland':
        newPopup = new FederalWetlandPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'waterBody':
        newPopup = new WaterBodiesPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'flood':
        newPopup = new FloodlandPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'stateWetland':
        newPopup = new StateWetlandPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'powerPlant':
        newPopup = new PowerPlantPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'windTurbine':
        newPopup = new WindTurbinePopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'oilWell':
        newPopup = new OilWellPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'broadband':
        newPopup = new BroadbandPopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'fiberOpticCable':
        newPopup = new FiberOpticCablePopup({
          feature,
          lngLat,
          map,
        });
        break;
      case 'zoning':
        newPopup = new ZoningPopup({
          feature,
          lngLat,
          map,
        });
        break;
        case 'energyCommunity':
        newPopup = new EnergyCommunityPopup({
          feature,
          lngLat,
          map,
        });
        break;
        case 'authorityHavingJurisdiction':
        newPopup = new AuthorityHavingJurisdictionPopup({
          feature,
          lngLat,
          map,
        });
        break;
        case 'persistentPovertyCounty':
        newPopup = new PersistentPovertyCountyPopup({
          feature,
          lngLat,
          map,
        });
        break;
        case 'cejstEnergy':
        newPopup = new CEJSTEnergyPopup({
          feature,
          lngLat,
          map,
        });
        break;
        case 'category1Eligibility':
        newPopup = new Category1EligibilityPopup({
          feature,
          lngLat,
          map,
        });
        break;
    }
    if(newPopup) {
      popupRef.current = newPopup; // Assign to the ref after creation
      popupRef.current.on('close', () => {
        // Clear highlight when popup is closed
        safeMapOperation(m => showHighlight(m));
      });
      popupRef.current.setLngLat(lngLat).addTo(map);
    }
    });
}, [map, safeMapOperation, parcelDetailLocked, navigate]);

  const handlePipelinesClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    const f = e.features[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'naturalGasPipelines',
        title: 'Natural Gas Pipeline',
        feature: f as any,
        grouped: processNaturalGasProperties((f as any).properties || {})
      });
    }
  }, [map, handlePopupDisplay]);

  const handleArchaeologicalPlacesClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    const f = e.features[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'archaeological',
        title: 'Archaeological Place',
        feature: f as any,
        grouped: processArchaeologicalProperties((f as any).properties || {})
      });
    }
  }, [map, handlePopupDisplay]);

   const handleTransmissionLineClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    const f = e.features[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'transmission',
        title: 'Transmission Line',
        feature: f as any,
        grouped: processTransmissionProperties((f as any).properties || {})
      });
    }
  }, [map]);
  
  const handlePowerPlantClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    const f = e.features[0];
    if (currentClickIdRef.current) {
      const props = (f as any).properties || {};
      submitClickResult(currentClickIdRef.current, {
        key: 'powerPlant',
        title: props.name?.toString() || 'Power Plant',
        feature: f as any,
        grouped: processPowerPlantProperties(props)
      });
    }
  }, [map, handlePopupDisplay]);

  const handleWindTurbineClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    const f = e.features[0];
    if (currentClickIdRef.current) {
      const props = (f as any).properties || {};
      const title = props.p_name || props.project_name || props.Project_Name || props.name || 'Wind Turbine';
      submitClickResult(currentClickIdRef.current, {
        key: 'windTurbine',
        title: title.toString(),
        feature: f as any,
        grouped: processWindTurbineProperties(props)
      });
    }
  }, [map, handlePopupDisplay]);

  // Handler for individual oil well features (shows popup)
  const handleOilWellClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    // Only process individual features, not clusters
    const individualFeatures = e.features.filter(feature => 
      !feature.properties || !feature.properties.point_count
    );
    
    if (individualFeatures.length === 0) return;
    
    const f = individualFeatures[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'oilWell',
        title: 'Oil & Gas Well',
        feature: f as any,
        grouped: processOilWellProperties((f as any).properties || {})
      });
    }
  }, [map, handlePopupDisplay]);

  // Handler for oil well clusters (zooms in)
  const handleOilWellClusterClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    // Only process cluster features
    const clusterFeatures = e.features.filter(feature => 
      feature.properties && feature.properties.point_count
    );
    
    if (clusterFeatures.length === 0) return;
    
    const clusterFeature = clusterFeatures[0];
    const source = map.getSource('oil-and-gas-wells') as mapboxgl.GeoJSONSource;
    
    if (source && clusterFeature.geometry.type === 'Point') {
      const coordinates = clusterFeature.geometry.coordinates as [number, number];
      
      // Zoom in to the cluster
      map.easeTo({
        center: coordinates,
        zoom: map.getZoom() + 2,
        duration: 1000
      });
    }
  }, [map]);

  // Handler for individual data centre features (shows popup)
  const handleDataCentreClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    // Only process individual features, not clusters
    const individualFeatures = e.features.filter(feature => 
      !feature.properties || !feature.properties.point_count
    );
    
    if (individualFeatures.length === 0) return;
    
    const f = individualFeatures[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'dataCentre',
        title: 'Data Centre',
        feature: f as any,
        grouped: processDataCentreProperties((f as any).properties || {})
      });
    }
  }, [map]);

  // Shared helper: expand a Mapbox GeoJSON cluster to its calculated expansion zoom
  // (Leaflet.markercluster-like behavior). Reused by all GeoJSON clustered layers.
  const zoomToGeoJsonCluster = useCallback((
    sourceId: string,
    clusterFeature: mapboxgl.MapboxGeoJSONFeature
  ) => {
    if (!map || clusterFeature.geometry.type !== 'Point') return;

    const source = map.getSource(sourceId) as mapboxgl.GeoJSONSource;
    if (!source) return;

    const coordinates = clusterFeature.geometry.coordinates as [number, number];
    const clusterId = clusterFeature.properties?.cluster_id;

    if (clusterId != null && source.getClusterExpansionZoom) {
      source.getClusterExpansionZoom(clusterId, (err, zoom) => {
        if (err || typeof zoom !== 'number') {
          map.easeTo({ center: coordinates, zoom: map.getZoom() + 2, duration: 500 });
          return;
        }
        map.easeTo({ center: coordinates, zoom, duration: 500 });
      });
      return;
    }

    map.easeTo({ center: coordinates, zoom: map.getZoom() + 2, duration: 500 });
  }, [map]);

  // Handler for data centre clusters (zooms in)
  const handleDataCentreClusterClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;

    const clusterFeatures = e.features.filter(feature =>
      feature.properties && feature.properties.point_count
    );
    if (clusterFeatures.length === 0) return;

    zoomToGeoJsonCluster('data-centre', clusterFeatures[0]);
  }, [map, zoomToGeoJsonCluster]);

  const handleZoningClick = useCallback(async (e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    const f = e.features[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'zoning',
        title: (f as any).properties?.zoning?.toString() || 'Zoning',
        feature: f as any,
        grouped: processZoningProperties((f as any).properties || {})
      });
    }
  }, [map, handlePopupDisplay]);

  const handleMouseEnter = useCallback(() => {
    if (map) {
      map.getCanvas().style.cursor = 'pointer';
    }
  }, [map]);
  
  const handleMouseEnterCluster = useCallback(() => {
    if (map) {
      map.getCanvas().style.cursor = 'pointer';
    }
  }, [map]);

  const handleMouseLeaveCluster = useCallback(() => {
    if (map) {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

    const handleSubstationsClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    const f = e.features[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'substations',
        title: (f as any).properties?.name?.toString() || 'Substation',
        feature: f as any,
        grouped: processSubstationsProperties((f as any).properties || {})
      });
    }
  }, [map]);

  // State Energy Incentives. Like Sentiment Analysis, the details are too large for the
  // map popup, so a click opens StateIncentivesLargePopup (rendered by MapPage) instead;
  // the Solar/BESS switch lives in that popup.
  const handleStateIncentivesClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    const properties = e.features[0].properties || {};
    setIncentivesPopupTarget({
      stateCode: String(properties.state_code ?? ''),
      stateName: String(properties.name ?? ''),
    });
  }, [map]);

  const handleDistributionLinesClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    const f = e.features[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'distributionLines',
        title: 'Distribution Line',
        feature: f as any,
        grouped: processDistributionProperties((f as any).properties || {})
      });
    }
  }, [map, handlePopupDisplay]);

  // Handler for SEIA data features (shows popup)
  const handleSeiaDataClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    const f = e.features[0];
    if (popupRef.current) {
      popupRef.current.remove();
    }
    handlePopupDisplay(f as any, e.lngLat, 'seiaData');
  }, [map, handlePopupDisplay]);

  // Handler for individual brownfield features (shows popup)
  const handleBrownfieldClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    // Only process individual features, not clusters
    const individualFeatures = e.features.filter(feature => 
      !feature.properties || !feature.properties.point_count
    );
    
    if (individualFeatures.length === 0) return;
    
    const f = individualFeatures[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'brownfields',
        title: 'Brownfield',
        feature: f as any,
        grouped: processBrownfieldsProperties((f as any).properties || {})
      });
    }
  }, [map]);

  // Handler for brownfield clusters (zooms in)
  const handleBrownfieldClusterClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    // Only process cluster features
    const clusterFeatures = e.features.filter(feature => 
      feature.properties && feature.properties.point_count
    );
    
    if (clusterFeatures.length === 0) return;
    
    const clusterFeature = clusterFeatures[0];
    const source = map.getSource('brownfields') as mapboxgl.GeoJSONSource;
    
    if (source && clusterFeature.geometry.type === 'Point') {
      const coordinates = clusterFeature.geometry.coordinates as [number, number];
      
      // Zoom in to the cluster
      map.easeTo({
        center: coordinates,
        zoom: map.getZoom() + 3,
        duration: 500
      });
    }
  }, [map]);

  // Handler for FCC AM Stations individual features
  const handleFccAmStationsClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    const individualFeatures = e.features.filter(feature => 
      !feature.properties || !feature.properties.point_count
    );
    
    if (individualFeatures.length === 0) return;
    
    const f = individualFeatures[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'fccAmStations',
        title: 'AM Station',
        feature: f as any,
        grouped: processFccAmStationsProperties((f as any).properties || {})
      });
    }
  }, [map]);

  // Handler for FCC FM Stations individual features
  const handleFccFmStationsClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    const individualFeatures = e.features.filter(feature => 
      !feature.properties || !feature.properties.point_count
    );
    
    if (individualFeatures.length === 0) return;
    
    const f = individualFeatures[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'fccFmStations',
        title: 'FM Station',
        feature: f as any,
        grouped: processFccFmStationsProperties((f as any).properties || {})
      });
    }
  }, [map]);

  // Handler for FCC TV Stations individual features
  const handleFccTvStationsClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    const individualFeatures = e.features.filter(feature => 
      !feature.properties || !feature.properties.point_count
    );
    
    if (individualFeatures.length === 0) return;
    
    const f = individualFeatures[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'fccTvStations',
        title: 'TV Station',
        feature: f as any,
        grouped: processFccTvStationsProperties((f as any).properties || {})
      });
    }
  }, [map]);

  // Handler for FAA ASR Towers individual features
  const handleFaaAsrTowersClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    const individualFeatures = e.features.filter(feature => 
      !feature.properties || !feature.properties.point_count
    );
    
    if (individualFeatures.length === 0) return;
    
    const f = individualFeatures[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'faaAsrTowers',
        title: 'ASR Tower',
        feature: f as any,
        grouped: processFaaAsrTowersProperties((f as any).properties || {})
      });
    }
  }, [map]);

  // Handler for FAA Obstacles individual features
  const handleFaaObstaclesClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    const individualFeatures = e.features.filter(feature => 
      !feature.properties || !feature.properties.point_count
    );
    
    if (individualFeatures.length === 0) return;
    
    const f = individualFeatures[0];
    if (currentClickIdRef.current) {
      submitClickResult(currentClickIdRef.current, {
        key: 'faaObstacles',
        title: 'FAA Obstacle',
        feature: f as any,
        grouped: processFaaObstaclesProperties((f as any).properties || {})
      });
    }
  }, [map]);

  // Cluster click handlers for FCC/FAA layers
  const handleFccAmStationsClusterClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    const clusterFeatures = e.features.filter(feature => 
      feature.properties && feature.properties.point_count
    );
    
    if (clusterFeatures.length === 0) return;
    
    const clusterFeature = clusterFeatures[0];
    const source = map.getSource('fcc-am-stations') as mapboxgl.GeoJSONSource;
    
    if (source && clusterFeature.geometry.type === 'Point') {
      const coordinates = clusterFeature.geometry.coordinates as [number, number];
      
      map.easeTo({
        center: coordinates,
        zoom: map.getZoom() + 3,
        duration: 500
      });
    }
  }, [map]);

  const handleFccFmStationsClusterClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    const clusterFeatures = e.features.filter(feature => 
      feature.properties && feature.properties.point_count
    );
    
    if (clusterFeatures.length === 0) return;
    
    const clusterFeature = clusterFeatures[0];
    const source = map.getSource('fcc-fm-stations') as mapboxgl.GeoJSONSource;
    
    if (source && clusterFeature.geometry.type === 'Point') {
      const coordinates = clusterFeature.geometry.coordinates as [number, number];
      
      map.easeTo({
        center: coordinates,
        zoom: map.getZoom() + 3,
        duration: 500
      });
    }
  }, [map]);

  const handleFccTvStationsClusterClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    const clusterFeatures = e.features.filter(feature => 
      feature.properties && feature.properties.point_count
    );
    
    if (clusterFeatures.length === 0) return;
    
    const clusterFeature = clusterFeatures[0];
    const source = map.getSource('fcc-tv-stations') as mapboxgl.GeoJSONSource;
    
    if (source && clusterFeature.geometry.type === 'Point') {
      const coordinates = clusterFeature.geometry.coordinates as [number, number];
      
      map.easeTo({
        center: coordinates,
        zoom: map.getZoom() + 3,
        duration: 500
      });
    }
  }, [map]);

  const handleFaaAsrTowersClusterClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    const clusterFeatures = e.features.filter(feature => 
      feature.properties && feature.properties.point_count
    );
    
    if (clusterFeatures.length === 0) return;
    
    const clusterFeature = clusterFeatures[0];
    const source = map.getSource('faa-asr-towers') as mapboxgl.GeoJSONSource;
    
    if (source && clusterFeature.geometry.type === 'Point') {
      const coordinates = clusterFeature.geometry.coordinates as [number, number];
      
      map.easeTo({
        center: coordinates,
        zoom: map.getZoom() + 3,
        duration: 500
      });
    }
  }, [map]);

  const handleFaaObstaclesClusterClick = useCallback((e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
    if (interactionsDisabledRef.current) return;
    if (!map || !e.features?.length) return;
    
    const clusterFeatures = e.features.filter(feature => 
      feature.properties && feature.properties.point_count
    );
    
    if (clusterFeatures.length === 0) return;
    
    const clusterFeature = clusterFeatures[0];
    const source = map.getSource('faa-obstacles') as mapboxgl.GeoJSONSource;
    
    if (source && clusterFeature.geometry.type === 'Point') {
      const coordinates = clusterFeature.geometry.coordinates as [number, number];
      
      map.easeTo({
        center: coordinates,
        zoom: map.getZoom() + 3,
        duration: 500
      });
    }
  }, [map]);

  const handleMouseLeave = useCallback(() => {
    if (map) {
      map.getCanvas().style.cursor = '';
    }
  }, [map]);

  // State Energy Incentives: fill the empty GeoJSON source from the API and wire the
  // click / hover handlers. Used when the layer is turned on and again after a basemap
  // switch, because setStyle drops the source's data and restoreVisibleLayers re-adds
  // the source from its config, which is empty.
  const wireIncentivesLayer = useCallback((m: mapboxgl.Map) => {
    fetchIncentivesGeojson() // cached after the first load, so a re-wire does not refetch
      .then((data) => {
        const source = m.getSource(INCENTIVES_SOURCE_ID) as mapboxgl.GeoJSONSource | undefined;
        source?.setData(data); // source is gone if the layer was turned off meanwhile
      })
      .catch((error) => notifyLayerLoadError('Incentives', error));
    // off first so a re-wire never stacks a second handler
    m.off('click', INCENTIVES_FILL_LAYER_ID, handleStateIncentivesClick);
    m.on('click', INCENTIVES_FILL_LAYER_ID, handleStateIncentivesClick);
    m.off('mouseenter', INCENTIVES_FILL_LAYER_ID, handleMouseEnter);
    m.off('mouseleave', INCENTIVES_FILL_LAYER_ID, handleMouseLeave);
    m.on('mouseenter', INCENTIVES_FILL_LAYER_ID, handleMouseEnter);
    m.on('mouseleave', INCENTIVES_FILL_LAYER_ID, handleMouseLeave);
  }, [handleStateIncentivesClick, handleMouseEnter, handleMouseLeave]);

  // Consolidated click handler for raster layers (NCED, State Wetland, Federal Wetland, Floodlands, Critical Habitat, Coal Closure Communities, MSAs Non-Energy Communities, MSAs Non-Only FFE Threshold, Persistent Poverty County, CEJST Energy, Category 1 Eligibility, broadband)
  const handleRasterLayerClick = useCallback(async (e: mapboxgl.MapMouseEvent) => {
    if (interactionsDisabledRef.current) return;
    if (!map) return;
    
    // Check which raster layers are actually visible on the map
    const federalWetlandVisible = map.getLayer('wetland-layer') && map.getLayoutProperty('wetland-layer', 'visibility') !== 'none';
    const stateWetlandVisible = map.getLayer('stateWetland-layer') && map.getLayoutProperty('stateWetland-layer', 'visibility') !== 'none';
    const waterBodiesVisible = map.getLayer('water-bodies-layer') && map.getLayoutProperty('water-bodies-layer', 'visibility') !== 'none';
    const ncedVisible = map.getLayer('nced-layer') && map.getLayoutProperty('nced-layer', 'visibility') !== 'none';
    const sentimentAnalysisVisible = map.getLayer('sentiment-analysis-layer') && map.getLayoutProperty('sentiment-analysis-layer', 'visibility') !== 'none';
    const csaBessVisible = map.getLayer('csa-bess-layer') && map.getLayoutProperty('csa-bess-layer', 'visibility') !== 'none';
    const csaDcVisible = map.getLayer('csa-dc-layer') && map.getLayoutProperty('csa-dc-layer', 'visibility') !== 'none';
    const csaSolarVisible = map.getLayer('csa-solar-layer') && map.getLayoutProperty('csa-solar-layer', 'visibility') !== 'none';
    const floodVisible = map.getLayer('flood-layer') && map.getLayoutProperty('flood-layer', 'visibility') !== 'none';
    const criticalHabitatVisible = map.getLayer('critical-habitat-layer') && map.getLayoutProperty('critical-habitat-layer', 'visibility') !== 'none';
    const energyCommunityVisible = map.getLayer('Energy_Community-data-layer') && map.getLayoutProperty('Energy_Community-data-layer', 'visibility') !== 'none';
    const persistentPovertyCountyVisible = map.getLayer('AdditionalSelectionCriteriaGeographicOption2-data-layer') && map.getLayoutProperty('AdditionalSelectionCriteriaGeographicOption2-data-layer', 'visibility') !== 'none';
    const cejstEnergyVisible = map.getLayer('AdditionalSelectionCriteriaGeographicOption1-data-layer') && map.getLayoutProperty('AdditionalSelectionCriteriaGeographicOption1-data-layer', 'visibility') !== 'none';
    const category1EligibilityVisible = map.getLayer('Category_1_Eligibility_from_20240901_through-data-layer') && map.getLayoutProperty('Category_1_Eligibility_from_20240901_through-data-layer', 'visibility') !== 'none';
    const retailTerritoriesVisible = map.getLayer('retail-territories-layer') && map.getLayoutProperty('retail-territories-layer', 'visibility') !== 'none';
    const distributionNetworkCoverageVisible =
      map.getLayer('distribution-network-coverage-layer') &&
      map.getLayoutProperty('distribution-network-coverage-layer', 'visibility') !== 'none';
    const schoolDistrictsVisible = map.getLayer('school-district-layer') && map.getLayoutProperty('school-district-layer', 'visibility') !== 'none';
    const countiesVisible = map.getLayer('counties-layer') && map.getLayoutProperty('counties-layer', 'visibility') !== 'none';
    const statesVisible = map.getLayer('states-layer') && map.getLayoutProperty('states-layer', 'visibility') !== 'none';
    const isoOperatorsVisible = map.getLayer('iso-operators-layer') && map.getLayoutProperty('iso-operators-layer', 'visibility') !== 'none';
    const ahjVisible = map.getLayer('authority-having-jurisdiction-layer') && map.getLayoutProperty('authority-having-jurisdiction-layer', 'visibility') !== 'none';
    const broadbandVisible = map.getLayer('broadband-layer') && map.getLayoutProperty('broadband-layer', 'visibility') !== 'none';
    const opportunityZonesVisible = map.getLayer('opportunity-zones-data-layer') && map.getLayoutProperty('opportunity-zones-data-layer', 'visibility') !== 'none';
    const nationalRiskIndexVisible = map.getLayer('national-risk-index-layer') && map.getLayoutProperty('national-risk-index-layer', 'visibility') !== 'none';
    const earthquakeHazardVisible = map.getLayer('us-earthquake-hazard-layer') && map.getLayoutProperty('us-earthquake-hazard-layer', 'visibility') !== 'none';
    const hailRiskVisible = map.getLayer('hail-risk-layer') && map.getLayoutProperty('hail-risk-layer', 'visibility') !== 'none';
    const landCoverVisible = map.getLayer('land-cover-layer') && map.getLayoutProperty('land-cover-layer', 'visibility') !== 'none';
    const endangeredSpeciesRangeVisible = map.getLayer('ipac-layer') && map.getLayoutProperty('ipac-layer', 'visibility') !== 'none';
    
    // For layers that should combine (e.g., Wetland + Flood, State + County + AHJ + Protective Species + ISO Operators + School Districts + Retail Territories), collect all visible handlers
    const tasks: Promise<any>[] = [];
    const push = (p?: Promise<any>) => {
      if (!p) return;
      pendingRequestsRef.current += 1;
      combinedPopupRef.current?.setLoading(true);
      tasks.push(
        p.finally(() => {
          pendingRequestsRef.current = Math.max(0, pendingRequestsRef.current - 1);
          combinedPopupRef.current?.setLoading(pendingRequestsRef.current > 0);
        })
      );
    };
    if (federalWetlandVisible) push(handleFederalWetlandClick(e));
    if (stateWetlandVisible) push(handleStateWetlandClick(e));
    if (waterBodiesVisible) push(handleWaterBodiesClick(e));
    if (ncedVisible) push(handleNCEDClick(e));
    if (sentimentAnalysisVisible) push(handleSentimentAnalysisClick(e));
    if (csaBessVisible) push(handleCsaBessClick(e));
    if (csaDcVisible) push(handleCsaDcClick(e));
    if (csaSolarVisible) push(handleCsaSolarClick(e));
    if (floodVisible) push(handleFloodlandsClick(e));
    if (criticalHabitatVisible) push(handleCriticalHabitatClick(e));
    if (energyCommunityVisible) push(handleEnergyCommunity(e));
    if (ahjVisible) push(handleAHJPlacesClick(e));
    if (statesVisible) push(handleStatesClick(e));
    if (countiesVisible) push(handleCountiesClick(e));
    if (endangeredSpeciesRangeVisible) push(handleEndangeredSpeciesRangeClick(e));
    if (isoOperatorsVisible) push(handleISOoperatorsClick(e));
    if (schoolDistrictsVisible) push(handleSchoolDistrictsClick(e));
    if (retailTerritoriesVisible) push(handleRetailTerritoriesClick(e));
    if (distributionNetworkCoverageVisible) push(handleDistributionNetworkCoverageClick(e));
    if (broadbandVisible) push(handleBroadbandClick(e));
    if (opportunityZonesVisible) push(handleOpportunityZonesClick(e));
    if (category1EligibilityVisible) push(handleCategory1Eligibility(e));
    if (persistentPovertyCountyVisible) push(handlePersistentPovertyCounty(e));
    if (cejstEnergyVisible) push(handleCejstEnergy(e));

    if (nationalRiskIndexVisible) push(handleNationalRiskIndexClick(e));
    if (earthquakeHazardVisible) push(handleEarthquakeHazardClick(e));
    if (hailRiskVisible) push(handleHailRiskClick(e));
    if (landCoverVisible) push(handleLandCoverClick(e));
    Object.entries(DATASET_WMS_LAYERS).forEach(([key, cfg]) => {
      if (map.getLayer(cfg.layerId) && map.getLayoutProperty(cfg.layerId, 'visibility') !== 'none') {
        push(handleDatasetWmsClick(e, key));
      }
    });

    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }, [map, handleBroadbandClick, handleISOoperatorsClick, handleStatesClick, handleCountiesClick, handleSchoolDistrictsClick, handleRetailTerritoriesClick, handleDistributionNetworkCoverageClick, handleEndangeredSpeciesRangeClick, handleFloodlandsClick, handleFederalWetlandClick, handleStateWetlandClick, handleWaterBodiesClick, handleNCEDClick, handleSentimentAnalysisClick, handleCsaBessClick, handleCsaDcClick, handleCsaSolarClick, handleCriticalHabitatClick, handleEnergyCommunity, handlePersistentPovertyCounty, handleCejstEnergy, handleCategory1Eligibility, handleOpportunityZonesClick, handleHailRiskClick, handleLandCoverClick, handleDatasetWmsClick]);

  const handleLayerToggle = useCallback(async (layerName: keyof LayerState) => {
    if (!map || !isMounted.current) return;

    // Check if we're enabling (need to check current state first)
    const currentState = layerStates[layerName];
    const isEnabling = !currentState;
    
    // If enabling a layer this plan has not paid for, prompt instead of toggling.
    // Awaited so a click that lands before entitlements load is still checked.
    if (isEnabling) {
      const { locked, pack } = await checkLayerLock(String(layerName));
      if (!isMounted.current) return;
      if (locked) {
        setLockedLayer({ layerKey: String(layerName), pack });
        return;
      }
    }

    // If enabling, check zoom BEFORE calling setState
    if (isEnabling) {
      const zoomCheck = checkZoomLevel(map, layerName);
      if (zoomCheck.minZoom !== undefined && !zoomCheck.isValid) {
        const currentZoom = zoomCheck.currentZoom ?? map?.getZoom() ?? 0;
        showZoomWarning(layerName, zoomCheck.minZoom, currentZoom);
        // Don't call setState at all - prevent update entirely
        return;
      }
    }

    // Zoom check passed or disabling - proceed with state update
    setLayerStates(prev => {

      // Only create newState if we passed the zoom check (or if disabling)
      const newState = { ...prev, [layerName]: !prev[layerName] };

      const config = LAYER_CONFIGS[layerName];
      if (!config) return newState;

      // List of power plant layers that use shared source
      const powerPlantLayers = [
        'biomass', 'naturalGas', 'hydroelectric', 'solar', 
        'batteryStorage', 'petroleum', 'nuclear', 
        'coal', 'wind', 'otherPower'
      ];
      
      const isPowerPlantLayer = powerPlantLayers.includes(layerName);

      safeMapOperation(map => {
        if (newState[layerName]) {
          // Special handling for power plant layers with shared source
          if (isPowerPlantLayer) {
            // Ensure shared source exists
            if (!map.getSource('power-plants-shared')) {
              map.addSource('power-plants-shared', {
                type: 'geojson',
                data: {
                  type: 'FeatureCollection',
                  features: []
                }
              });
              powerPlantsEnabled.current = true;
              // Fetch data on first power plant layer enabled
              updatePowerPlants();
            }
            
            // Add layers using shared source
            config.layers.forEach((layer: AnyLayer) => {
              if (!map.getLayer(layer.id)) {
                const layerConfig = {
                  ...layer,
                  source: 'power-plants-shared', // Override to use shared source
                };
                
                try {
                  map.addLayer(layerConfig);
                  
                  // After adding a new layer, move AOI layers to the top
                  if (map.getLayer('aoi-fill')) map.moveLayer('aoi-fill');
                  if (map.getLayer('aoi-stroke')) map.moveLayer('aoi-stroke');
                  
                  // Add click handler for power plants
                  map.off('click', layer.id, handlePowerPlantClick);
                  map.on('click', layer.id, handlePowerPlantClick);
                  map.on('mouseenter', layer.id, handleMouseEnter);
                  map.on('mouseleave', layer.id, handleMouseLeave);
                } catch (error) {
                  console.error(`Error adding ${layerName} layer:`, error);
                }
              }
            });
          } else {
            // Standard handling for non-power-plant layers
            // Add source if it doesn't exist
            if (!map.getSource(config.id)) {
              map.addSource(config.id, config.source);
              
              // Add error handling for raster sources
              if (config.source.type === 'raster') {
                map.on('sourcedataloading', (e) => {
                  if (e.sourceId === config.id) {
                    console.log(`Loading ${layerName} layer data...`);
                  }
                });
                
                map.on('error', (e) => {
                  console.error(`Map error:`, e.error);
                  
                  // Provide user-friendly error message for wetlands
                  if (layerName === 'wetland') {
                    console.warn('Wetlands service may be temporarily unavailable. Please try again later or contact support if the issue persists.');
                  }
                });
                
                map.on('sourcedata', (e) => {
                  if (e.sourceId === config.id && e.isSourceLoaded) {
                    console.log(`${layerName} layer loaded successfully`);
                  }
                });
              }
            }

            // Add layers
            config.layers.forEach((layer: AnyLayer) => {
              if (!map.getLayer(layer.id)) {
                const layerConfig = {
                  ...layer,
                  source: config.id,
                };
                
                // Only add source-layer for vector tile sources
                if (config.source.type === 'vector' && layer['source-layer']) {
                  layerConfig['source-layer'] = layer['source-layer'];
                }
                
                try {
                  // Add layer before the AOI layers
                  map.addLayer(layerConfig);

                  // After adding a new layer, move AOI layers to the top
                  if (map.getLayer('aoi-fill')) map.moveLayer('aoi-fill');
                  if (map.getLayer('aoi-stroke')) map.moveLayer('aoi-stroke');
                } catch (error) {
                  console.error(`Error adding ${layerName} layer:`, error);
                  // Remove the source if layer addition fails
                  if (map.getSource(config.id)) {
                    try {
                      map.removeSource(config.id);
                    } catch (removeError) {
                      console.error(`Error removing failed source ${config.id}:`, removeError);
                    }
                  }
                }
              }
            });
          }

          // Special handling for transmission lines
          if (layerName === 'transmissionLines') {
            // updateTransmissionLines();
            // Add click handler for transmission line
            //s
            transmissionLinesEnabled.current = true;
            updateTransmissionLines();
            // Add click handler for transmission lines
            map.off('click', 'transmission-lines-layer', handleTransmissionLineClick);
            map.on('click', 'transmission-lines-layer', handleTransmissionLineClick);
            
            // Change cursor to pointer when hovering over transmission lines
            map.off('mouseenter', 'transmission-lines-layer', handleMouseEnter); // Remove first to be safe
            map.off('mouseleave', 'transmission-lines-layer', handleMouseLeave); // Remove first to be safe
            map.on('mouseenter', 'transmission-lines-layer', handleMouseEnter);
            map.on('mouseleave', 'transmission-lines-layer', handleMouseLeave);
          }

          // Special handling for Fiber Optic Cable
          if (layerName === 'fiberOpticCable') {
            // Add click handler for fiber optic cable
            if (map.getLayer('fiber-optic-cable-layer')) {
              map.off('click', 'fiber-optic-cable-layer', handleFiberOpticCableClick);
              map.on('click', 'fiber-optic-cable-layer', handleFiberOpticCableClick);
              
              // Change cursor to pointer when hovering over fiber optic cable
              map.off('mouseenter', 'fiber-optic-cable-layer', handleMouseEnter);
              map.off('mouseleave', 'fiber-optic-cable-layer', handleMouseLeave);
              map.on('mouseenter', 'fiber-optic-cable-layer', handleMouseEnter);
              map.on('mouseleave', 'fiber-optic-cable-layer', handleMouseLeave);
            }
          }

          // Special handling for substations
          if (layerName === 'substations') {
            substationsEnabled.current = true;
            updateSubstation();

            // Add click handler for substations
            map.off('click', 'substations-layer', handleSubstationsClick);
            map.on('click', 'substations-layer', handleSubstationsClick);
            
            // Change cursor to pointer when hovering over substations territories
            map.on('mouseenter', 'substations-layer', handleMouseEnter);
            map.on('mouseleave', 'substations-layer', handleMouseLeave);
          }

          // State Energy Incentives: fill the empty GeoJSON source from the API.
          if (layerName === INCENTIVES_LAYER_KEY) {
            wireIncentivesLayer(map);
          }

          // Special handling for distributionLines wfs
          if (layerName === 'distributionLines') {
            distributionLinesEnabled.current = true;
            updateDistributionLines(); // Fetch data after source is added
            const distributionLinesLayerIds = [
              'distributionLines-lines',
              'distributionLines-points',
              'distributionLines-polygons'
            ];  
           distributionLinesLayerIds.forEach(layerId => {
            if(map.getLayer(layerId)) {
              map.off('click', layerId, handleDistributionLinesClick);
              map.on('click', layerId, handleDistributionLinesClick);
              // Change cursor to pointer when hovering
              map.off('mouseenter', layerId, handleMouseEnter); // Remove first to be safe
              map.off('mouseleave', layerId, handleMouseLeave); // Remove first to be safe
              map.on('mouseenter', layerId, handleMouseEnter);
              map.on('mouseleave', layerId, handleMouseLeave);
            }
           });
          }

          // Special handling for SEIA data wfs
          if (layerName === 'seiaData') {
            seiaDataEnabled.current = true;
            updateSeiaData(); // Fetch data after source is added
            const seiaDataLayerIds = [
              'seiaData-lines',
              'seiaData-points',
              'seiaData-polygons'
            ];  
            seiaDataLayerIds.forEach(layerId => {
              if(map.getLayer(layerId)) {
                map.off('click', layerId, handleSeiaDataClick);
                map.on('click', layerId, handleSeiaDataClick);
                // Change cursor to pointer when hovering
                map.off('mouseenter', layerId, handleMouseEnter); // Remove first to be safe
                map.off('mouseleave', layerId, handleMouseLeave); // Remove first to be safe
                map.on('mouseenter', layerId, handleMouseEnter);
                map.on('mouseleave', layerId, handleMouseLeave);
              }
            });
          }
          
          // Special handling for Brownfields
          if (layerName === 'brownfields') {
            brownfieldsEnabled.current = true;
            // Ensure brownfield icon is available
            const brownfieldIcon = 'power_brownfield';
            if (!map.hasImage(brownfieldIcon)) {
              loadMapIcons(map).catch((error) => {
                console.error('Error loading brownfield icon', error);
              });
            }
            updateBrownfields();
            // Attach click events to individual brownfield icons (shows popup)
            if (map.getLayer('brownfields-layer')) {
              map.off('click', 'brownfields-layer', handleBrownfieldClick);
              map.on('click', 'brownfields-layer', handleBrownfieldClick);
              map.on('mouseenter', 'brownfields-layer', handleMouseEnter);
              map.on('mouseleave', 'brownfields-layer', handleMouseLeave);
            }
            if (map.getLayer('brownfields-clusters')) {
              map.off('click', 'brownfields-clusters', handleBrownfieldClusterClick);
              map.on('click', 'brownfields-clusters', handleBrownfieldClusterClick);
              map.off('mouseenter', 'brownfields-clusters', handleMouseEnterCluster);
              map.on('mouseenter', 'brownfields-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'brownfields-clusters', handleMouseLeaveCluster);
              map.on('mouseleave', 'brownfields-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('brownfields-cluster-count')) {
              map.off('click', 'brownfields-cluster-count', handleBrownfieldClusterClick);
              map.on('click', 'brownfields-cluster-count', handleBrownfieldClusterClick);
              map.off('mouseenter', 'brownfields-cluster-count', handleMouseEnterCluster);
              map.on('mouseenter', 'brownfields-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'brownfields-cluster-count', handleMouseLeaveCluster);
              map.on('mouseleave', 'brownfields-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Special handling for Data Centre
          if (layerName === 'dataCentre') {
            dataCentreEnabled.current = true;
            // Ensure datacentre icon is available
            const datacentreIcon = 'power_datacentre';
            if (!map.hasImage(datacentreIcon)) {
              loadMapIcons(map).catch((error) => {
                console.error('Error loading datacentre icon', error);
              });
            }
            updateDataCentre();
            // Attach click events to individual data centre icons (shows popup)
            if (map.getLayer('data-centre-layer')) {
              map.off('click', 'data-centre-layer', handleDataCentreClick);
              map.on('click', 'data-centre-layer', handleDataCentreClick);
              map.on('mouseenter', 'data-centre-layer', handleMouseEnter);
              map.on('mouseleave', 'data-centre-layer', handleMouseLeave);
            }
            if (map.getLayer('data-centre-clusters')) {
              map.off('click', 'data-centre-clusters', handleDataCentreClusterClick);
              map.on('click', 'data-centre-clusters', handleDataCentreClusterClick);
              map.off('mouseenter', 'data-centre-clusters', handleMouseEnterCluster);
              map.on('mouseenter', 'data-centre-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'data-centre-clusters', handleMouseLeaveCluster);
              map.on('mouseleave', 'data-centre-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('data-centre-cluster-count')) {
              map.off('click', 'data-centre-cluster-count', handleDataCentreClusterClick);
              map.on('click', 'data-centre-cluster-count', handleDataCentreClusterClick);
              map.off('mouseenter', 'data-centre-cluster-count', handleMouseEnterCluster);
              map.on('mouseenter', 'data-centre-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'data-centre-cluster-count', handleMouseLeaveCluster);
              map.on('mouseleave', 'data-centre-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Special handling for FCC AM Stations
          if (layerName === 'fccAmStations') {
            // Attach click events to individual AM station icons (shows popup)
            if (map.getLayer('fcc-am-stations-points')) {
              map.off('click', 'fcc-am-stations-points', handleFccAmStationsClick);
              map.on('click', 'fcc-am-stations-points', handleFccAmStationsClick);
              map.on('mouseenter', 'fcc-am-stations-points', handleMouseEnter);
              map.on('mouseleave', 'fcc-am-stations-points', handleMouseLeave);
            }
            // Attach click events to clusters (zooms in)
            if (map.getLayer('fcc-am-stations-clusters')) {
              map.off('click', 'fcc-am-stations-clusters', handleFccAmStationsClusterClick);
              map.on('click', 'fcc-am-stations-clusters', handleFccAmStationsClusterClick);
              map.off('mouseenter', 'fcc-am-stations-clusters', handleMouseEnterCluster);
              map.on('mouseenter', 'fcc-am-stations-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'fcc-am-stations-clusters', handleMouseLeaveCluster);
              map.on('mouseleave', 'fcc-am-stations-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('fcc-am-stations-cluster-count')) {
              map.off('click', 'fcc-am-stations-cluster-count', handleFccAmStationsClusterClick);
              map.on('click', 'fcc-am-stations-cluster-count', handleFccAmStationsClusterClick);
              map.off('mouseenter', 'fcc-am-stations-cluster-count', handleMouseEnterCluster);
              map.on('mouseenter', 'fcc-am-stations-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'fcc-am-stations-cluster-count', handleMouseLeaveCluster);
              map.on('mouseleave', 'fcc-am-stations-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Special handling for FCC FM Stations
          if (layerName === 'fccFmStations') {
            // Attach click events to individual FM station icons (shows popup)
            if (map.getLayer('fcc-fm-stations-points')) {
              map.off('click', 'fcc-fm-stations-points', handleFccFmStationsClick);
              map.on('click', 'fcc-fm-stations-points', handleFccFmStationsClick);
              map.on('mouseenter', 'fcc-fm-stations-points', handleMouseEnter);
              map.on('mouseleave', 'fcc-fm-stations-points', handleMouseLeave);
            }
            // Attach click events to clusters (zooms in)
            if (map.getLayer('fcc-fm-stations-clusters')) {
              map.off('click', 'fcc-fm-stations-clusters', handleFccFmStationsClusterClick);
              map.on('click', 'fcc-fm-stations-clusters', handleFccFmStationsClusterClick);
              map.off('mouseenter', 'fcc-fm-stations-clusters', handleMouseEnterCluster);
              map.on('mouseenter', 'fcc-fm-stations-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'fcc-fm-stations-clusters', handleMouseLeaveCluster);
              map.on('mouseleave', 'fcc-fm-stations-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('fcc-fm-stations-cluster-count')) {
              map.off('click', 'fcc-fm-stations-cluster-count', handleFccFmStationsClusterClick);
              map.on('click', 'fcc-fm-stations-cluster-count', handleFccFmStationsClusterClick);
              map.off('mouseenter', 'fcc-fm-stations-cluster-count', handleMouseEnterCluster);
              map.on('mouseenter', 'fcc-fm-stations-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'fcc-fm-stations-cluster-count', handleMouseLeaveCluster);
              map.on('mouseleave', 'fcc-fm-stations-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Special handling for FCC TV Stations
          if (layerName === 'fccTvStations') {
            // Load triangle icons if not already loaded
            loadFccFaaIcons(map).catch((error) => {
              console.error('Error loading FCC/FAA triangle icons', error);
            });
            // Attach click events to individual TV station icons (shows popup)
            if (map.getLayer('fcc-tv-stations-points')) {
              map.off('click', 'fcc-tv-stations-points', handleFccTvStationsClick);
              map.on('click', 'fcc-tv-stations-points', handleFccTvStationsClick);
              map.on('mouseenter', 'fcc-tv-stations-points', handleMouseEnter);
              map.on('mouseleave', 'fcc-tv-stations-points', handleMouseLeave);
            }
            // Attach click events to clusters (zooms in)
            if (map.getLayer('fcc-tv-stations-clusters')) {
              map.off('click', 'fcc-tv-stations-clusters', handleFccTvStationsClusterClick);
              map.on('click', 'fcc-tv-stations-clusters', handleFccTvStationsClusterClick);
              map.off('mouseenter', 'fcc-tv-stations-clusters', handleMouseEnterCluster);
              map.on('mouseenter', 'fcc-tv-stations-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'fcc-tv-stations-clusters', handleMouseLeaveCluster);
              map.on('mouseleave', 'fcc-tv-stations-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('fcc-tv-stations-cluster-count')) {
              map.off('click', 'fcc-tv-stations-cluster-count', handleFccTvStationsClusterClick);
              map.on('click', 'fcc-tv-stations-cluster-count', handleFccTvStationsClusterClick);
              map.off('mouseenter', 'fcc-tv-stations-cluster-count', handleMouseEnterCluster);
              map.on('mouseenter', 'fcc-tv-stations-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'fcc-tv-stations-cluster-count', handleMouseLeaveCluster);
              map.on('mouseleave', 'fcc-tv-stations-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Special handling for FAA ASR Towers
          if (layerName === 'faaAsrTowers') {
            asrTowersEnabled.current = true;
            // Load triangle icons if not already loaded
            loadFccFaaIcons(map).catch((error) => {
              console.error('Error loading FCC/FAA triangle icons', error);
            });
            updateAsrTowers();
            // Attach click events to individual ASR tower icons (shows popup)
            if (map.getLayer('faa-asr-towers-points')) {
              map.off('click', 'faa-asr-towers-points', handleFaaAsrTowersClick);
              map.on('click', 'faa-asr-towers-points', handleFaaAsrTowersClick);
              map.on('mouseenter', 'faa-asr-towers-points', handleMouseEnter);
              map.on('mouseleave', 'faa-asr-towers-points', handleMouseLeave);
            }
            // Attach click events to clusters (zooms in)
            if (map.getLayer('faa-asr-towers-clusters')) {
              map.off('click', 'faa-asr-towers-clusters', handleFaaAsrTowersClusterClick);
              map.on('click', 'faa-asr-towers-clusters', handleFaaAsrTowersClusterClick);
              map.off('mouseenter', 'faa-asr-towers-clusters', handleMouseEnterCluster);
              map.on('mouseenter', 'faa-asr-towers-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'faa-asr-towers-clusters', handleMouseLeaveCluster);
              map.on('mouseleave', 'faa-asr-towers-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('faa-asr-towers-cluster-count')) {
              map.off('click', 'faa-asr-towers-cluster-count', handleFaaAsrTowersClusterClick);
              map.on('click', 'faa-asr-towers-cluster-count', handleFaaAsrTowersClusterClick);
              map.off('mouseenter', 'faa-asr-towers-cluster-count', handleMouseEnterCluster);
              map.on('mouseenter', 'faa-asr-towers-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'faa-asr-towers-cluster-count', handleMouseLeaveCluster);
              map.on('mouseleave', 'faa-asr-towers-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Special handling for FAA Obstacles
          if (layerName === 'faaObstacles') {
            faaObstaclesEnabled.current = true;
            // Load triangle icons if not already loaded
            loadFccFaaIcons(map).catch((error) => {
              console.error('Error loading FCC/FAA triangle icons', error);
            });
            updateFaaObstacles();
            // Attach click events to individual obstacle icons (shows popup)
            if (map.getLayer('faa-obstacles-points')) {
              map.off('click', 'faa-obstacles-points', handleFaaObstaclesClick);
              map.on('click', 'faa-obstacles-points', handleFaaObstaclesClick);
              map.on('mouseenter', 'faa-obstacles-points', handleMouseEnter);
              map.on('mouseleave', 'faa-obstacles-points', handleMouseLeave);
            }
            // Attach click events to clusters (zooms in)
            if (map.getLayer('faa-obstacles-clusters')) {
              map.off('click', 'faa-obstacles-clusters', handleFaaObstaclesClusterClick);
              map.on('click', 'faa-obstacles-clusters', handleFaaObstaclesClusterClick);
              map.off('mouseenter', 'faa-obstacles-clusters', handleMouseEnterCluster);
              map.on('mouseenter', 'faa-obstacles-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'faa-obstacles-clusters', handleMouseLeaveCluster);
              map.on('mouseleave', 'faa-obstacles-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('faa-obstacles-cluster-count')) {
              map.off('click', 'faa-obstacles-cluster-count', handleFaaObstaclesClusterClick);
              map.on('click', 'faa-obstacles-cluster-count', handleFaaObstaclesClusterClick);
              map.off('mouseenter', 'faa-obstacles-cluster-count', handleMouseEnterCluster);
              map.on('mouseenter', 'faa-obstacles-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'faa-obstacles-cluster-count', handleMouseLeaveCluster);
              map.on('mouseleave', 'faa-obstacles-cluster-count', handleMouseLeaveCluster);
            }
          }

          if (layerName === 'naturalGasPipelines') {
           pipelinesEnabled.current = true;
           updateNaturalGasPipelines();
           map.off('click',   'natural-gas-pipelines-layer', handlePipelinesClick);
           map.on('click',    'natural-gas-pipelines-layer', handlePipelinesClick);
           map.on('mouseenter','natural-gas-pipelines-layer', handleMouseEnter);
           map.on('mouseleave','natural-gas-pipelines-layer', handleMouseLeave);
         }

          // Special handling for zoning
          if (layerName === 'zoning') {
            // Add click handlers for zoning layers
            ['zoning-fill', 'zoning-outline'].forEach(layerId => {
              map.off('click', layerId, handleZoningClick);
              map.on('click', layerId, handleZoningClick);
              map.on('mouseenter', layerId, handleMouseEnter);
              map.on('mouseleave', layerId, handleMouseLeave);
            });
          }

          // Special handling for OpenInfraMap
          if (layerName === 'openInfraMap') {
            // Add click handlers for each layer type
            ['power-substation', 'power-plant', 'power-generator', 'power-line'].forEach(layerId => {
              map.off('click', layerId, handleOpenInfraMapClick);
              map.on('click', layerId, handleOpenInfraMapClick);

              // Change cursor to pointer when hovering
              map.on('mouseenter', layerId, handleMouseEnter);
              map.on('mouseleave', layerId, handleMouseLeave);
            });
          }

          // Special handling for oil & gas wells
          if (layerName === 'oilAndGasWells') {
            oilAndGasWellsEnabled.current = true;
            const iconImage = 'power_oilwell';
            if (!map.hasImage(iconImage)) {
              loadMapIcons(map).catch((error) => {
                console.error('Error loading oilwell icon', error);
              });
            }
            updateOilAndGasWells();
            // Attach click events to individual oil well icons (shows popup)
            if (map.getLayer('oil-and-gas-wells-layer')) {
              map.off('click', 'oil-and-gas-wells-layer', handleOilWellClick);
              map.on('click', 'oil-and-gas-wells-layer', handleOilWellClick);
              map.on('mouseenter', 'oil-and-gas-wells-layer', handleMouseEnter);
              map.on('mouseleave', 'oil-and-gas-wells-layer', handleMouseLeave);
            }
            // Attach click events to oil well clusters (zooms in)
            if (map.getLayer('oil-and-gas-wells-clusters')) {
              map.off('click', 'oil-and-gas-wells-clusters', handleOilWellClusterClick);
              map.on('click', 'oil-and-gas-wells-clusters', handleOilWellClusterClick);
            }
          }

          // Add other click handlers if needed
          if (layerName === 'parcels') {
            if (map.getLayer('parcels-fill')) {
              map.off('click', 'parcels-fill', handleParcelClick);
              map.on('click', 'parcels-fill', handleParcelClick);
            }
          } else if (layerName === 'archaeologicalPlaces') {
            archaeologicalPlacesEnabled.current = true;
            updateArchaeologicalPlaces(); // Fetch data after source is added
            
            const archaeologicalPlacesLayerIds = [
              'archaeological-places-nhl-point',
              'archaeological-places-listed-point',
              'archaeological-places-removed-point',
              'archaeological-places-nhl-polygon-fill', // Use fill layer for polygon click detection
              'archaeological-places-listed-polygon-fill',
              'archaeological-places-removed-polygon-fill'
            ];

            archaeologicalPlacesLayerIds.forEach(layerId => {
              if (map.getLayer(layerId)) {
                map.off('click', layerId, handleArchaeologicalPlacesClick); // Remove any existing
                map.on('click', layerId, handleArchaeologicalPlacesClick);  // Add the handler
                // Optional: Add hover effects
                  map.off('mouseenter', layerId, handleMouseEnter); // Remove first to be safe
                  map.off('mouseleave', layerId, handleMouseLeave); // Remove first to be safe
                  map.on('mouseenter', layerId, handleMouseEnter);
                  map.on('mouseleave', layerId, handleMouseLeave);
              }
            });
          } else if (layerName === 'nced' || layerName === 'sentimentAnalysis' || layerName === 'csaBess' || layerName === 'csaDc' || layerName === 'csaSolar' || layerName === 'stateWetland' || layerName === 'wetland' || layerName === 'waterBodies' || layerName === 'flood' || layerName === 'criticalHabitat' || layerName === 'schoolDistrict' || layerName === 'retailServiceTerritories' || layerName === 'distributionNetworkCoverage' || layerName === 'energyCommunity' || layerName === 'persistentPovertyCounty' || layerName === 'cejstEnergy' || layerName === 'category1Eligibility' || layerName === 'states' || layerName === 'counties' || layerName === 'isoOperator' || layerName === 'authorityHavingJurisdiction' || layerName==='broadband' || layerName==='opportunityZones' || layerName==='nationalRiskIndex' || layerName==='earthquakeHazard' || layerName==='hailRisk' || layerName==='landCover' || layerName === 'ipac' || layerName in DATASET_WMS_LAYERS) {
            // For raster layers, use consolidated handler
            map.off('click', handleRasterLayerClick);
            map.on('click', handleRasterLayerClick);
         } else if (layerName === 'substations') {
            if (map.getLayer('substations-layer')) {
              map.off('click', 'substations-layer', handleSubstationsClick);
              map.on('click', 'substations-layer', handleSubstationsClick);
              map.on('mouseenter', 'substations-layer', handleMouseEnter);
              map.on('mouseleave', 'substations-layer', handleMouseLeave);
            }
          } else if (layerName === 'windTurbine') {
            // Special handling for wind turbines (separate table, uses WFS with BBOX)
            windTurbinesEnabled.current = true;
            updateWindTurbines(); // Fetch data after source is added
            
            // Ensure icons are loaded before adding event handlers
            const checkAndAddEvents = async () => {
              const layerId = config.layers[0].id;
              const layer = config.layers[0] as any;
              const iconImage = layer.layout?.['icon-image'] as string;
              
              if (iconImage && !map.hasImage(iconImage)) {
                console.log(`Icon ${iconImage} not found, loading icons...`);
                try {
                  await loadMapIcons(map);
                } catch (error) {
                  console.error('Error loading icons:', error);
                }
              }
              
              map.off('click', layerId, handleWindTurbineClick);
              map.on('click', layerId, handleWindTurbineClick);
              map.on('mouseenter', layerId, handleMouseEnter);
              map.on('mouseleave', layerId, handleMouseLeave);
            };
            
            checkAndAddEvents();
          } else if (['biomass', 'naturalGas', 'hydroelectric', 'solar', 'batteryStorage', 'petroleum', 'nuclear', 'coal', 'wind', 'otherPower', 'oilAndGasWells'].includes(layerName)) {
            // Ensure icons are loaded before adding event handlers
            const checkAndAddEvents = async () => {
              const layerId = config.layers[0].id;
              const layer = config.layers[0] as any;
              const iconImage = layer.layout?.['icon-image'] as string;
              
              if (iconImage && !map.hasImage(iconImage)) {
                console.log(`Icon ${iconImage} not found, loading icons...`);
                try {
                  await loadMapIcons(map);
                } catch (error) {
                  console.error('Error loading icons:', error);
                }
              }
              
              if (layerName !== 'oilAndGasWells') {
                map.off('click', layerId, handlePowerPlantClick);
                map.on('click', layerId, handlePowerPlantClick);
              }
              map.on('mouseenter', layerId, handleMouseEnter);
              map.on('mouseleave', layerId, handleMouseLeave);
            };
            
            checkAndAddEvents();
            ensureLayerOn(layerName);
          }
        } else {
          // Remove layers when toggled off
          config.layers.forEach((layer: AnyLayer) => {
            if (map.getLayer(layer.id)) {
              map.removeLayer(layer.id);
            }
          });

          // Remove source if it exists
          if (map.getSource(config.id)) {
            map.removeSource(config.id);
          }

          // Special handling for substation territories
          if (layerName === 'substations') {
            substationsEnabled.current = false;
            lastSubstationsBbox.current = null;
            map.off('click', 'substations-layer', handleSubstationsClick);
            map.off('mouseenter', 'substations-layer', handleMouseEnter);
            map.off('mouseleave', 'substations-layer', handleMouseLeave);
          }

          if (layerName === INCENTIVES_LAYER_KEY) {
            map.off('click', INCENTIVES_FILL_LAYER_ID, handleStateIncentivesClick);
            map.off('mouseenter', INCENTIVES_FILL_LAYER_ID, handleMouseEnter);
            map.off('mouseleave', INCENTIVES_FILL_LAYER_ID, handleMouseLeave);
          }

          // Remove event listeners for OpenInfraMap
          if (layerName === 'openInfraMap') {
            ['power-substation', 'power-plant', 'power-generator', 'power-line'].forEach(layerId => {
              map.off('click', layerId, handleOpenInfraMapClick);
              map.off('mouseenter', layerId, handleMouseEnter);
              map.off('mouseleave', layerId, handleMouseLeave);
            });
          }

          // Remove event listeners for transmission lines
          if (layerName === 'transmissionLines') {
            transmissionLinesEnabled.current = false;
            map.off('click', 'transmission-lines-layer', handleTransmissionLineClick);
            map.off('mouseenter', 'transmission-lines-layer', handleMouseEnter);
            map.off('mouseleave', 'transmission-lines-layer', handleMouseLeave);
          }

          // Remove event listeners for Fiber Optic Cable
          if (layerName === 'fiberOpticCable') {
            if (map.getLayer('fiber-optic-cable-layer')) {
              map.off('click', 'fiber-optic-cable-layer', handleFiberOpticCableClick);
              map.off('mouseenter', 'fiber-optic-cable-layer', handleMouseEnter);
              map.off('mouseleave', 'fiber-optic-cable-layer', handleMouseLeave);
            }
          }

          // Remove event listeners for Brownfields
          if (layerName === 'brownfields') {
            brownfieldsEnabled.current = false;
            lastBrownfieldsBbox.current = null; // Reset bbox tracking
            brownfieldsCurrentFeatures.current = []; // Reset features cache
            if (map.getLayer('brownfields-layer')) {
              map.off('click', 'brownfields-layer', handleBrownfieldClick);
              map.off('mouseenter', 'brownfields-layer', handleMouseEnter);
              map.off('mouseleave', 'brownfields-layer', handleMouseLeave);
            }
            if (map.getLayer('brownfields-clusters')) {
              map.off('click', 'brownfields-clusters', handleBrownfieldClusterClick);
              map.off('mouseenter', 'brownfields-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'brownfields-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('brownfields-cluster-count')) {
              map.off('click', 'brownfields-cluster-count', handleBrownfieldClusterClick);
              map.off('mouseenter', 'brownfields-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'brownfields-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Remove event listeners for Data Centre
          if (layerName === 'dataCentre') {
            dataCentreEnabled.current = false;
            lastDataCentreBbox.current = null; // Reset bbox tracking
            dataCentreCurrentFeatures.current = []; // Reset features cache
            if (map.getLayer('data-centre-layer')) {
              map.off('click', 'data-centre-layer', handleDataCentreClick);
              map.off('mouseenter', 'data-centre-layer', handleMouseEnter);
              map.off('mouseleave', 'data-centre-layer', handleMouseLeave);
            }
            if (map.getLayer('data-centre-clusters')) {
              map.off('click', 'data-centre-clusters', handleDataCentreClusterClick);
              map.off('mouseenter', 'data-centre-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'data-centre-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('data-centre-cluster-count')) {
              map.off('click', 'data-centre-cluster-count', handleDataCentreClusterClick);
              map.off('mouseenter', 'data-centre-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'data-centre-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Remove event listeners for FCC AM Stations
          if (layerName === 'fccAmStations') {
            if (map.getLayer('fcc-am-stations-points')) {
              map.off('click', 'fcc-am-stations-points', handleFccAmStationsClick);
              map.off('mouseenter', 'fcc-am-stations-points', handleMouseEnter);
              map.off('mouseleave', 'fcc-am-stations-points', handleMouseLeave);
            }
            if (map.getLayer('fcc-am-stations-clusters')) {
              map.off('click', 'fcc-am-stations-clusters', handleFccAmStationsClusterClick);
              map.off('mouseenter', 'fcc-am-stations-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'fcc-am-stations-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('fcc-am-stations-cluster-count')) {
              map.off('click', 'fcc-am-stations-cluster-count', handleFccAmStationsClusterClick);
              map.off('mouseenter', 'fcc-am-stations-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'fcc-am-stations-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Remove event listeners for FCC FM Stations
          if (layerName === 'fccFmStations') {
            if (map.getLayer('fcc-fm-stations-points')) {
              map.off('click', 'fcc-fm-stations-points', handleFccFmStationsClick);
              map.off('mouseenter', 'fcc-fm-stations-points', handleMouseEnter);
              map.off('mouseleave', 'fcc-fm-stations-points', handleMouseLeave);
            }
            if (map.getLayer('fcc-fm-stations-clusters')) {
              map.off('click', 'fcc-fm-stations-clusters', handleFccFmStationsClusterClick);
              map.off('mouseenter', 'fcc-fm-stations-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'fcc-fm-stations-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('fcc-fm-stations-cluster-count')) {
              map.off('click', 'fcc-fm-stations-cluster-count', handleFccFmStationsClusterClick);
              map.off('mouseenter', 'fcc-fm-stations-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'fcc-fm-stations-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Remove event listeners for FCC TV Stations
          if (layerName === 'fccTvStations') {
            if (map.getLayer('fcc-tv-stations-points')) {
              map.off('click', 'fcc-tv-stations-points', handleFccTvStationsClick);
              map.off('mouseenter', 'fcc-tv-stations-points', handleMouseEnter);
              map.off('mouseleave', 'fcc-tv-stations-points', handleMouseLeave);
            }
            if (map.getLayer('fcc-tv-stations-clusters')) {
              map.off('click', 'fcc-tv-stations-clusters', handleFccTvStationsClusterClick);
              map.off('mouseenter', 'fcc-tv-stations-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'fcc-tv-stations-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('fcc-tv-stations-cluster-count')) {
              map.off('click', 'fcc-tv-stations-cluster-count', handleFccTvStationsClusterClick);
              map.off('mouseenter', 'fcc-tv-stations-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'fcc-tv-stations-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Remove event listeners for FAA ASR Towers
          if (layerName === 'faaAsrTowers') {
            asrTowersEnabled.current = false;
            lastAsrTowersBbox.current = null; // Reset bbox tracking
            if (map.getLayer('faa-asr-towers-points')) {
              map.off('click', 'faa-asr-towers-points', handleFaaAsrTowersClick);
              map.off('mouseenter', 'faa-asr-towers-points', handleMouseEnter);
              map.off('mouseleave', 'faa-asr-towers-points', handleMouseLeave);
            }
            if (map.getLayer('faa-asr-towers-clusters')) {
              map.off('click', 'faa-asr-towers-clusters', handleFaaAsrTowersClusterClick);
              map.off('mouseenter', 'faa-asr-towers-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'faa-asr-towers-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('faa-asr-towers-cluster-count')) {
              map.off('click', 'faa-asr-towers-cluster-count', handleFaaAsrTowersClusterClick);
              map.off('mouseenter', 'faa-asr-towers-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'faa-asr-towers-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Remove event listeners for FAA Obstacles
          if (layerName === 'faaObstacles') {
            faaObstaclesEnabled.current = false;
            lastFaaObstaclesBbox.current = null; // Reset bbox tracking
            if (map.getLayer('faa-obstacles-points')) {
              map.off('click', 'faa-obstacles-points', handleFaaObstaclesClick);
              map.off('mouseenter', 'faa-obstacles-points', handleMouseEnter);
              map.off('mouseleave', 'faa-obstacles-points', handleMouseLeave);
            }
            if (map.getLayer('faa-obstacles-clusters')) {
              map.off('click', 'faa-obstacles-clusters', handleFaaObstaclesClusterClick);
              map.off('mouseenter', 'faa-obstacles-clusters', handleMouseEnterCluster);
              map.off('mouseleave', 'faa-obstacles-clusters', handleMouseLeaveCluster);
            }
            if (map.getLayer('faa-obstacles-cluster-count')) {
              map.off('click', 'faa-obstacles-cluster-count', handleFaaObstaclesClusterClick);
              map.off('mouseenter', 'faa-obstacles-cluster-count', handleMouseEnterCluster);
              map.off('mouseleave', 'faa-obstacles-cluster-count', handleMouseLeaveCluster);
            }
          }

          // Remove event listeners for distribution lines
          if (layerName === 'distributionLines') {
           distributionLinesEnabled.current = false;
            lastDistributionLinesBbox.current = null;
            distributionLinesCurrentFeatures.current = [];
            const distributionLinesLayerIds = [
              'distributionLines-lines',
              'distributionLines-points',
              'distributionLines-polygons'
            ];
            distributionLinesLayerIds.forEach(layerId => {
              map.off('click', layerId, handleDistributionLinesClick);
              map.off('mouseenter', layerId, handleMouseEnter);
              map.off('mouseleave', layerId, handleMouseLeave);
            });
          }

          // Remove event listeners for SEIA data
          if (layerName === 'seiaData') {
            seiaDataEnabled.current = false;
            lastSeiaDataBbox.current = null;
            seiaDataCurrentFeatures.current = [];
            const seiaDataLayerIds = [
              'seiaData-lines',
              'seiaData-points',
              'seiaData-polygons'
            ];
            seiaDataLayerIds.forEach(layerId => {
              map.off('click', layerId, handleSeiaDataClick);
              map.off('mouseenter', layerId, handleMouseEnter);
              map.off('mouseleave', layerId, handleMouseLeave);
            });
          }

          // Remove event listeners for archaeological places
          if (layerName === 'archaeologicalPlaces') {
            archaeologicalPlacesEnabled.current = false;
            const archaeologicalPlacesLayerIds = [
              'archaeological-places-nhl-point',
              'archaeological-places-listed-point',
              'archaeological-places-removed-point',
              'archaeological-places-nhl-polygon-fill',
              'archaeological-places-listed-polygon-fill',
              'archaeological-places-removed-polygon-fill'
            ];
            archaeologicalPlacesLayerIds.forEach(layerId => {
              map.off('click', layerId, handleArchaeologicalPlacesClick);
              map.off('mouseenter', layerId, handleMouseEnter);
              map.off('mouseleave', layerId, handleMouseLeave);
            });
          }

           if (layerName === 'naturalGasPipelines') {
            pipelinesEnabled.current = false;
            map.off('click',   'natural-gas-pipelines-layer', handlePipelinesClick);
            map.off('mouseenter','natural-gas-pipelines-layer', handleMouseEnter);
            map.off('mouseleave','natural-gas-pipelines-layer', handleMouseLeave);
          }

          // Remove event listeners for zoning
          if (layerName === 'zoning') {
            ['zoning-fill', 'zoning-outline'].forEach(layerId => {
              map.off('click', layerId, handleZoningClick);
              map.off('mouseenter', layerId, handleMouseEnter);
              map.off('mouseleave', layerId, handleMouseLeave);
            });
          }

          // Remove other click handlers
          if (layerName === 'parcels') {
            if (map.getLayer('parcels-fill')) {
              map.off('click', 'parcels-fill', handleParcelClick);
            }
          } else if (layerName === 'nced' || layerName === 'sentimentAnalysis' || layerName === 'csaBess' || layerName === 'csaDc' || layerName === 'csaSolar' || layerName === 'stateWetland' || layerName === 'wetland' || layerName === 'waterBodies' || layerName === 'flood' || layerName === 'criticalHabitat' || layerName === 'schoolDistrict' || layerName === 'retailServiceTerritories' || layerName === 'distributionNetworkCoverage' || layerName === 'energyCommunity' || layerName === 'persistentPovertyCounty' || layerName === 'cejstEnergy' || layerName === 'category1Eligibility' || layerName === 'states' || layerName === 'counties' || layerName === 'isoOperator' || layerName === 'broadband' || layerName==='opportunityZones' || layerName==='nationalRiskIndex' || layerName==='earthquakeHazard' || layerName==='hailRisk' || layerName==='landCover' || layerName === 'ipac' || layerName in DATASET_WMS_LAYERS) {
            // For raster layers, only remove consolidated handler if no other raster layers are active
            const otherRasterLayersActive = 
              (layerName !== 'nced' && layerStates.nced) ||
              (layerName !== 'sentimentAnalysis' && layerStates.sentimentAnalysis) ||
              (layerName !== 'csaBess' && (layerStates as any).csaBess) ||
              (layerName !== 'csaDc' && (layerStates as any).csaDc) ||
              (layerName !== 'csaSolar' && (layerStates as any).csaSolar) ||
              (layerName !== 'stateWetland' && layerStates.stateWetland) ||
              (layerName !== 'wetland' && layerStates.wetland) ||
              (layerName !== 'waterBodies' && layerStates.waterBodies) ||
              (layerName !== 'flood' && layerStates.flood) ||
              (layerName !== 'criticalHabitat' && layerStates.criticalHabitat) ||
              (layerName !== 'retailServiceTerritories' && layerStates.retailServiceTerritories) ||
              (layerName !== 'distributionNetworkCoverage' && layerStates.distributionNetworkCoverage) ||
              (layerName !== 'energyCommunity' && layerStates.energyCommunity) ||
              (layerName !== 'persistentPovertyCounty' && layerStates.persistentPovertyCounty) ||
              (layerName !== 'cejstEnergy' && layerStates.cejstEnergy) ||
              (layerName !== 'category1Eligibility' && layerStates.category1Eligibility) ||
              (layerName !== 'schoolDistrict' && layerStates.schoolDistrict) ||
              (layerName !== 'states' && layerStates.states) ||
              (layerName !== 'counties' && layerStates.counties) ||
              (layerName !== 'isoOperator' && layerStates.isoOperator) ||
              (layerName !== 'broadband' && layerStates.broadband) ||
              (layerName !== 'opportunityZones' && layerStates.opportunityZones) ||
              (layerName !== 'nationalRiskIndex' && (layerStates as any).nationalRiskIndex) ||
              (layerName !== 'earthquakeHazard' && (layerStates as any).earthquakeHazard) ||
              (layerName !== 'hailRisk' && (layerStates as any).hailRisk) ||
              (layerName !== 'landCover' && (layerStates as any).landCover) ||
              (layerName !== 'ipac' && layerStates.ipac) ||
              Object.keys(DATASET_WMS_LAYERS).some((k) => k !== layerName && (layerStates as any)[k]);

            if (!otherRasterLayersActive) {
              map.off('click', handleRasterLayerClick);
            }
          } else if (layerName === 'substations') {
              if (map.getLayer('substations-layer')) {
                map.off('click', 'substations-layer', handleSubstationsClick);
                map.off('mouseenter', 'substations-layer', handleMouseEnter);
                map.off('mouseleave', 'substations-layer', handleMouseLeave);
              }
              // Special handling for wind turbines removal
          } else if (layerName === 'windTurbine') {
            windTurbinesEnabled.current = false;
            lastWindTurbinesBbox.current = null;
            const layerId = config.layers[0].id;
            map.off('click', layerId, handleWindTurbineClick);
            map.off('mouseenter', layerId, handleMouseEnter);
            map.off('mouseleave', layerId, handleMouseLeave);
          } else if (['biomass', 'naturalGas', 'hydroelectric', 'solar', 'batteryStorage', 'petroleum', 'nuclear', 'coal', 'wind', 'otherPower'].includes(layerName)) {
           const layerId = config.layers[0].id;
           map.off('click', layerId, handlePowerPlantClick);
           map.off('mouseenter', layerId, handleMouseEnter);
           map.off('mouseleave', layerId, handleMouseLeave);
           
           // Check if all power plant layers are disabled
           const powerPlantLayers = [
             'biomass', 'naturalGas', 'hydroelectric', 'solar', 
             'batteryStorage', 'petroleum', 'nuclear',
             'coal', 'wind', 'otherPower'
           ];
           const anyPowerPlantEnabled = powerPlantLayers.some(layer => 
             layer !== layerName && newState[layer as keyof LayerState]
           );
           
           // If no power plant layers are enabled, remove shared source
           if (!anyPowerPlantEnabled && map.getSource('power-plants-shared')) {
             powerPlantsEnabled.current = false;
             lastPowerPlantsBbox.current = null;
             map.removeSource('power-plants-shared');
           }
         }
          else if (layerName === 'oilAndGasWells') {
            if (map.getLayer('oil-and-gas-wells-layer')) {
              map.off('click', 'oil-and-gas-wells-layer', handleOilWellClick);
              map.off('mouseenter', 'oil-and-gas-wells-layer', handleMouseEnter);
              map.off('mouseleave', 'oil-and-gas-wells-layer', handleMouseLeave);
            }
            if (map.getLayer('oil-and-gas-wells-clusters')) {
              map.off('click', 'oil-and-gas-wells-clusters', handleOilWellClusterClick);
            }
            oilAndGasWellsEnabled.current = false;
            lastOilAndGasWellsBbox.current = null;
            oilAndGasWellsCurrentFeatures.current = [];
          }
        }
      });

      // Track layer usage after state update
      const userEmail = auth.currentUser?.email;
      if (userEmail) {
        // Get project ID from URL params
        const urlParams = new URLSearchParams(window.location.search);
        const projectId = urlParams.get('projectId') || undefined;
        
        analyticsService.trackLayerUsage(
          layerName as string,
          newState[layerName],
          userEmail,
          projectId
        );
      }
      
      return newState;
    });
  }, [map, wireIncentivesLayer, handleBroadbandClick, handleFiberOpticCableClick, handleOpportunityZonesClick, handleBrownfieldClick, handleBrownfieldClusterClick, handleDataCentreClick, handleDataCentreClusterClick, handleSchoolDistrictsClick, handleCategory1Eligibility, handleCejstEnergy, handlePersistentPovertyCounty, handleEnergyCommunity, handleParcelClick, handleNCEDClick, handleSentimentAnalysisClick, handleArchaeologicalPlacesClick, handleFederalWetlandClick, handleFloodlandsClick, handleStateWetlandClick, handleDistributionLinesClick, handleSeiaDataClick, handleTransmissionLineClick, handleOpenInfraMapClick, handleMouseEnter, handleMouseLeave, handleRetailTerritoriesClick, handleSubstationsClick, handleStatesClick, handleCountiesClick, handlePowerPlantClick, handleWindTurbineClick, handleOilWellClick, handleOilWellClusterClick, safeMapOperation, handleRasterLayerClick, layerStates, handleFccAmStationsClick, handleFccFmStationsClick, handleFccTvStationsClick, handleFaaAsrTowersClick, handleFaaObstaclesClick, handleFccAmStationsClusterClick, handleFccFmStationsClusterClick, handleFccTvStationsClusterClick, handleFaaAsrTowersClusterClick, handleFaaObstaclesClusterClick, handleMouseEnterCluster, handleMouseLeaveCluster, updatePowerPlants, updateWindTurbines, checkLayerLock]);

  const ensureLayerOn = useCallback((key: keyof LayerState) => {
    if (!map /* ... */) return;

    const config = LAYER_CONFIGS[key];
    if (!config) return;

    safeMapOperation((m) => {
      // 1) add source if missing
      if (!m.getSource(config.id)) {
        m.addSource(config.id, config.source);
      }
      // 2) add each layer if missing (ensure correct "source")
      config.layers.forEach(l => {
        if (!m.getLayer(l.id)) {
          m.addLayer({ ...l, source: config.id } /* , optional beforeId */);
        }
        // 3) explicitly make it visible (some configs default to 'none')
        m.setLayoutProperty(l.id, 'visibility', 'visible');
      });

      // 4) (re)bind any events for this key if your ON branch does that
      // The incentives source is empty in its config: reload its data and handlers.
      if (key === INCENTIVES_LAYER_KEY) {
        wireIncentivesLayer(m);
      }
    });
  }, [map, wireIncentivesLayer /* isMounted?, safeMapOperation, LAYER_CONFIGS */]);
  
  const restoreVisibleLayers = useCallback((keys: (keyof LayerState)[]) => {
    if (!map /* ... */) return;
    keys.forEach(ensureLayerOn);   // no layerStates guard; idempotent "ensure ON"
  }, [map, ensureLayerOn]);
  
  // Cleanup on unmount
  useEffect(() => {
    if (!map) return;

    return () => {
      if (!isMounted.current) return;
      
      // Remove all layers and sources
      Object.values(LAYER_CONFIGS).forEach(config => {
        safeMapOperation(map => {
          config.layers.forEach((layer: AnyLayer) => {
            if (map.getLayer(layer.id)) {
              map.removeLayer(layer.id);
            }
          });
          if (map.getSource(config.id)) {
            map.removeSource(config.id);
          }
        });
      });

      // Remove popup
      if (popupRef.current) {
        popupRef.current.remove();
      }



      // Reset all state
      transmissionLinesEnabled.current = false;
      substationsEnabled.current = false;
      distributionLinesEnabled.current = false;
      lastDistributionLinesBbox.current = null;
      distributionLinesCurrentFeatures.current = [];
      seiaDataEnabled.current = false;
      lastSeiaDataBbox.current = null;
      seiaDataCurrentFeatures.current = [];
      archaeologicalPlacesEnabled.current = false;
      brownfieldsEnabled.current = false;
      lastBrownfieldsBbox.current = null;
      brownfieldsCurrentFeatures.current = [];
      dataCentreEnabled.current = false;
      lastDataCentreBbox.current = null;
      dataCentreCurrentFeatures.current = [];
      pipelinesEnabled.current = false;
      oilAndGasWellsEnabled.current = false;
      lastOilAndGasWellsBbox.current = null;
      oilAndGasWellsCurrentFeatures.current = [];
      powerPlantsEnabled.current = false;
      windTurbinesEnabled.current = false;
      selectedFeaturesRef.current = [];
    };
  }, [map, safeMapOperation]);

  const beginClickSession = useCallback((lngLat: mapboxgl.LngLat) => {
    currentClickIdRef.current = Date.now();
    currentClickLngLatRef.current = lngLat;
    clickResultsRef.current[currentClickIdRef.current] = [];
    pendingRequestsRef.current = 0;
    // Close any existing single popups
    if (popupRef.current) popupRef.current.remove();
    // Close previous combined popup
    if (combinedPopupRef.current) {
      combinedPopupRef.current.remove();
      combinedPopupRef.current = null;
    }
    // Clear highlight
    safeMapOperation(m => showHighlight(m));
    return currentClickIdRef.current;
  }, [safeMapOperation]);

  const openOrUpdateCombinedPopup = useCallback((clickId: number) => {
    const lngLat = currentClickLngLatRef.current;
    if (!lngLat || !map) return;
    const tabs = clickResultsRef.current[clickId] || [];
    if (tabs.length === 0) return;

    const onTabChange = (key: string) => {
      const found = tabs.find(t => t.key === key);
      // Don't highlight parcels - tile geometry is inaccurate and zoom-dependent
      // Only highlight non-parcel features
      if (found && found.key !== 'parcel') {
        safeMapOperation(m => showHighlight(m, found.feature));
      } else {
        // Clear highlight when switching to parcel tab
        safeMapOperation(m => showHighlight(m));
      }
    };

    const getFooterForTab = (key: string) => {
      if (key === 'parcel') {
        return parcelDetailLocked
          ? `<button class="popup-action-btn get-explorer-btn" data-button-index="0">Get Explorer</button>`
          : `<button class="popup-action-btn add-to-aoi-btn" data-button-index="0">Add to Project</button>`;
      }
      return null;
    };

    if (!combinedPopupRef.current) {
      combinedPopupRef.current = new CombinedPopup({
        map,
        lngLat,
        initialTabs: tabs.map(t => ({ key: t.key, title: t.title, groupedProperties: t.grouped })),
        onActiveTabChange: onTabChange,
        getFooterForTab
      });
      combinedPopupRef.current.setLoading(pendingRequestsRef.current > 0);
      // Highlight first tab's feature (but not parcels - tile geometry is inaccurate)
      if (tabs[0].key !== 'parcel') {
        safeMapOperation(m => showHighlight(m, tabs[0].feature));
      }
      // When user closes the popup, clear highlight
      combinedPopupRef.current.on('close', () => {
        safeMapOperation(m => showHighlight(m));
      });
    } else {
      // Upsert each tab
      tabs.forEach(t => combinedPopupRef.current?.upsertTab({ key: t.key, title: t.title, groupedProperties: t.grouped }));
      // Clear loading if no requests pending; otherwise keep showing
      if (pendingRequestsRef.current <= 0) combinedPopupRef.current?.setLoading(false);
    }

    // Attach a one-time listener to handle the Add to Project action
    const container = combinedPopupRef.current?.getElement();
    if (container) {
      const handler = async () => {
        if (parcelDetailLocked) return; // belt and braces; the server refuses too
        const active = tabs.find(t => t.key === (combinedPopupRef.current as any)['activeKey']);
        if (active && active.key === 'parcel') {
          const btn = container.querySelector<HTMLButtonElement>('.add-to-aoi-btn');
          const originalHtml = btn ? btn.innerHTML : '';
          if (btn) {
            btn.disabled = true;
            btn.innerHTML = `
              <div class="flex items-center justify-center gap-2">
                <div class="w-4 h-4 animate-spin">
                  <svg class="w-4 h-4" viewBox="0 0 24 24">
                    <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" fill="none"></circle>
                    <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                </div>
                <span>Adding...</span>
              </div>
            `;
          }
          try {
            const success = await addParcelToProject(map, active.feature as any);
            if (success) {
              // Close the popup after adding
              combinedPopupRef.current?.remove();
              combinedPopupRef.current = null;
              return;
            }
          } finally {
            // Restore button if popup not closed and action failed
            if (combinedPopupRef.current && btn) {
              btn.disabled = false;
              btn.innerHTML = originalHtml || '<span>Add to Project</span>';
            }
          }
        }
      };
      // Remove previous to avoid duplicates
      container.removeEventListener('combinedpopup:parcel:add', (handler as any));
      container.addEventListener('combinedpopup:parcel:add', (handler as any), { once: true });

      // CombinedPopup only forwards clicks on .add-to-aoi-btn, so the unlock
      // button is wired directly. onclick, not addEventListener, so repeated
      // opens cannot stack handlers.
      const unlockBtn = container.querySelector<HTMLButtonElement>('.get-explorer-btn');
      if (unlockBtn) {
        unlockBtn.onclick = (e) => {
          e.stopPropagation();
          combinedPopupRef.current?.remove();
          combinedPopupRef.current = null;
          navigate('/layer-packs');
        };
      }
    }
  }, [map, safeMapOperation, parcelDetailLocked, navigate]);

  const submitClickResult = useCallback((clickId: number, payload: { key: string; title: string; feature: any; grouped: any }) => {
    if (currentClickIdRef.current !== clickId) return; // stale
    const arr = clickResultsRef.current[clickId] || (clickResultsRef.current[clickId] = []);
    // Replace existing key or push new
    const idx = arr.findIndex(x => x.key === payload.key);
    if (idx >= 0) arr[idx] = payload; else arr.push(payload);
    openOrUpdateCombinedPopup(clickId);
  }, [openOrUpdateCombinedPopup]);

  // Initialize a click session at the start of any user click on the map
  useEffect(() => {
    if (!map) return;
    const handleAnyClick = (e: mapboxgl.MapMouseEvent) => {
      if (interactionsDisabledRef.current || areInteractionsSuppressed()) return;
      // Start a new session for every click. Specific handlers will submit results.
      beginClickSession(e.lngLat);
    };
    map.on('click', handleAnyClick);
    return () => {
      map.off('click', handleAnyClick);
    };
  }, [map, beginClickSession]);

  const closeSentimentPopup = useCallback(() => {
    setSentimentPopupData({ isOpen: false, feature: null });
  }, []);

  const closeIncentivesPopup = useCallback(() => setIncentivesPopupTarget(null), []);

  return {
    layerStates,
    handleLayerToggle,
    lockedLayer,
    dismissLockedLayer,
    restoreVisibleLayers,
    selectedFeaturesRef,
    popupRef,
    beginClickSession,
    submitClickResult,
    sentimentPopupData,
    closeSentimentPopup,
    incentivesPopupTarget,
    closeIncentivesPopup,
  };
};