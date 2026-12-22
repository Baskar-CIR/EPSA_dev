import { useEffect, useRef, useState } from 'react';
import { SECTION_CONFIGS } from './sectionConfigs';
import { mapLayerManager, fitMapToAOI, fitMapToAOIWithBuffer } from './mapLayerManager';
import * as turf from '@turf/turf';
import mapboxgl from 'mapbox-gl';
import { addEnvironmentalLabels, removeEnvironmentalLabels } from './mapScreenshotManager';
import { getHurricaneStormIds, ensureHurricaneTracksLayer } from './hurricaneMapUtils';
import { energyCommunityFillColor } from './energyCommunityMapUtils';
import { ensureWindTurbineIcon } from '@/components/map/config/mapIcons';
import { DATASET_TABS, datasetTabById, datasetTabFeatures } from './datasetTabs';
import { api } from '@/lib/api';
import { oneMileAoiBufferCollection } from './reportBufferUtils';
import {
  BESS_DISTRIBUTION_FILL_OPACITY,
  BESS_DISTRIBUTION_LINE_COLOR,
  allBessDistributionFeatures,
  isBessDistributionReportTabId,
  isJoinedBessLineSet,
} from './bessDistributionUtils';
import { limitBessFeaturesForDisplay } from './bessDistributionDisplayLimit';
import { limitFeaturesForDisplay } from './electricalDistributionDisplayLimit';
import { PENDING_EVENT } from './mapLoading';
import { fetchGeoserver, GEOSERVER_BASE_URL } from '@/lib/geoserver';
import { BasePopup, type GroupedProperties } from '@/components/map/BasePopup';
import { processDatasetProperties, processWindSpeedProperties } from '@/components/map/popup/DatasetPopup';
import { processFederalWetlandProperties } from '@/components/map/popup/FederalWetlandsPopup';
import { processStateWetlandProperties } from '@/components/map/popup/StateWetlandPopup';
import { processFloodlandProperties } from '@/components/map/popup/FloodlandPopup';
import { processLandCoverProperties } from '@/components/map/popup/LandCoverPopup';
import { processCriticalHabitatProperties } from '@/components/map/popup/CriticalHabitatPopup';
import { processArchaeologicalProperties } from '@/components/map/popup/ArchaeologicalPlacesPopup';
import { processNCEDProperties } from '@/components/map/popup/NCEDPopup';
import { processEndangeredSpeciesRangeProperties } from '@/components/map/popup/EndangeredSpeciesRangePopup';
import { processRetailTerritoriesProperties } from '@/components/map/popup/RetailTerritoriesPopup';
import { processFaaObstaclesProperties } from '@/components/map/popup/FaaObstaclesPopup';
import { processFaaAsrTowersProperties } from '@/components/map/popup/FaaAsrTowersPopup';
import { processFccTvStationsProperties } from '@/components/map/popup/FccTvStationsPopup';
import { processFccFmStationsProperties } from '@/components/map/popup/FccFmStationsPopup';
import { processFccAmStationsProperties } from '@/components/map/popup/FccAmStationsPopup';
import { processPowerPlantProperties } from '@/components/map/popup/PowerPlantPopup';
import { processNaturalGasProperties } from '@/components/map/popup/NaturalGasPipelinesPopup';
import { processWaterBodiesProperties } from '@/components/map/popup/WaterBodiesPopup';
import { processTransmissionProperties } from '@/components/map/popup/TransmissionLinesPopup';
import { processSubstationsProperties } from '@/components/map/popup/SubstationsPopup';
import { processDistributionProperties } from '@/components/map/popup/DistributionLinesPopup';
import { processWindTurbineProperties } from '@/components/map/popup/WindTurbinePopup';
import { processFiberOpticCableProperties } from '@/components/map/popup/FiberOpticCablePopup';
import { buildBessReportMapPopupSections } from './bessDistributionReportPopup';
import { FLOOD_ZONE_FILL_OPACITY, floodZoneReportColor } from '@/constants/floodZoneStyles';

type PopupFormatter = { title?: (p: Record<string, any>) => string; process: (p: Record<string, any>) => GroupedProperties };

const yesNo = (v: unknown) => (v === true || v === 'true' ? 'Yes' : v === false || v === 'false' ? 'No' : undefined);
const compact = (rows: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(rows).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]));

/** Constraint type -> label of the DDR dataset tabs (state species, mining, oil & gas, water wells). */
const DATASET_LABELS: Record<string, string> = Object.fromEntries(
  DATASET_TABS.flatMap((tab) => Object.entries(tab.colors).map(([type, c]) => [type, c.label])),
);
const DATASET_FIELDS = ['name', 'category', 'status', 'operator', 'commodity', 'well_id', 'site_id', 'depth_ft',
  'aquifer', 'distance_miles', 'within_site', 'source'];

/**
 * Report-map popups use the main map's formatters (layer id prefix -> formatter); a layer without
 * one, or whose formatter finds none of its fields, falls back to the raw attribute table.
 */
const REPORT_POPUP_FORMATTERS: Array<[string, PopupFormatter]> = [
  ['federal-wetlands-fill', { title: () => 'Federal Wetland', process: processFederalWetlandProperties }],
  ['state-wetlands-fill', { title: () => 'State Wetland', process: processStateWetlandProperties }],
  ['fema-fill', { title: () => 'Flood Zone', process: processFloodlandProperties }],
  ['land-cover-fill', { title: () => 'Land Cover', process: processLandCoverProperties }],
  ['te-species-fill', { title: () => 'Critical Habitat', process: processCriticalHabitatProperties }],
  ['archaeological-', {
    title: (p) => (p.constraintType === 'state_historic_site' ? 'State Historic Site' : 'Historic / Archaeological Site'),
    process: processArchaeologicalProperties,
  }],
  ['conservation-', { title: () => 'Conservation Easement', process: processNCEDProperties }],
  ['env-dataset-', {
    title: (p) => DATASET_LABELS[p.constraintType] || 'Dataset Feature',
    process: (p) => {
      const rows: Record<string, any> = Object.fromEntries(DATASET_FIELDS.filter((k) => k in p).map((k) => [k, p[k]]));
      if ('within_site' in rows) rows.within_site = yesNo(rows.within_site);
      if (rows.distance_miles !== undefined && rows.distance_miles !== null && rows.distance_miles !== '') {
        rows.distance_miles = `${Number(rows.distance_miles).toFixed(2)} mi`;
      }
      return processDatasetProperties(DATASET_LABELS[p.constraintType] || 'Details', rows);
    },
  }],
  ['notice-points-circle', {
    title: (p) => `Screened Point ${p.label ?? ''}`.trim(),
    process: (p) => ({ 'FAA Notice Criteria': compact({
      'Point': p.label,
      'Site Elevation (ft AMSL)': p.site_elev_ft,
      'Exceeds Notice Criteria': yesNo(p.exceeds),
    }) }),
  }],
  ['notice-airports-circle', {
    title: (p) => p.name || 'Airport',
    process: (p) => ({ 'Airport': compact({
      'Identifier': p.id ?? p.label,
      'Type': p.type,
      'Use': p.use,
      'Distance (mi)': p.distance_mi,
      'Longest Runway (ft)': p.longest_runway_ft,
    }) }),
  }],
  ['report-wind-regions-fill', { title: () => 'Special Wind Region (ASCE 7)', process: () => ({
    '': { 'Note': 'Wind speeds in special wind regions are set by the local building official.' } }) }],
  ['report-wind-hurricane-line', { title: () => 'Hurricane-Prone Region Boundary', process: () => ({
    '': { 'Standard': 'ASCE 7-16' } }) }],
  ['report-wind-contours-line', { title: () => 'Basic Wind Speed Contour', process: (p) => ({
    '': compact({ 'Wind Speed (Risk Category II)': p.label }) }) }],
  ['protected-species-analysis-fill', { title: () => 'Species Range', process: processEndangeredSpeciesRangeProperties }],
  ['service-territories-fill', { title: () => 'Service Territory', process: processRetailTerritoriesProperties }],
  ['faa-obstacles', { process: processFaaObstaclesProperties }],
  ['fcc-tv-stations', { process: processFccTvStationsProperties }],
  ['fcc-fm-stations', { process: processFccFmStationsProperties }],
  ['fcc-am-stations', { process: processFccAmStationsProperties }],
  ['fcc-asr-towers', { process: processFaaAsrTowersProperties }],
  ['power-plants', { process: processPowerPlantProperties }],
  ['wind-turbines', { process: processWindTurbineProperties }],
  ['gas-pipelines', { process: processNaturalGasProperties }],
  ['waterbodies', { process: processWaterBodiesProperties }],
  ['infra-transmission', { process: processTransmissionProperties }],
  ['infra-substations', { process: processSubstationsProperties }],
  ['infra-distribution', { process: processDistributionProperties }],
  ['fiber-optics', { process: processFiberOpticCableProperties }],
];

/** Layers that had no popup on the report map: one map-level hover covers whichever are drawn. */
const ADDED_POPUP_LAYERS = [
  'federal-wetlands-fill', 'state-wetlands-fill', 'fema-fill', 'land-cover-fill', 'te-species-fill',
  'archaeological-fill', 'archaeological-points', 'conservation-fill', 'conservation-points',
  'env-dataset-fill', 'env-dataset-points', 'notice-points-circle', 'notice-airports-circle',
  'protected-species-analysis-fill', 'service-territories-fill', 'soil-fill', 'financial-incentives-fill',
  'report-wind-regions-fill', 'report-wind-hurricane-line', 'report-wind-contours-line',
];

/** Report-map BESS overlay layers (unified + legacy per-category ids). */
const BESS_REPORT_HOVER_LAYERS = [
  'infra-bess-distribution-1mi-line',
  'infra-bess-distribution-1mi-fill',
  'infra-bess-distribution-1mi-outline',
  'infra-bess-distribution-1mi-charging-line',
  'infra-bess-distribution-1mi-charging-fill',
  'infra-bess-distribution-1mi-discharging-line',
  'infra-bess-distribution-1mi-discharging-fill',
];

const isBessReportLayerId = (layerId: string): boolean =>
  layerId.includes('bess-distribution') || layerId.includes('infra-bess-distribution');

const CONUS_BOUNDS: [[number, number], [number, number]] = [[-125, 24], [-66.5, 49.5]];
const WIND_LAYER = 'epsa:ASCE722_Wind_RC_I_IV_Vmph';
const WIND_LAYERS = ['report-wind-speed-layer', 'report-wind-regions-fill', 'report-wind-regions-line',
  'report-wind-hurricane-line', 'report-wind-contours-line', 'report-wind-contours-label'];
const WIND_SOURCES = ['report-wind-speed', 'report-wind-regions'];

const WIND_TURBINE_ICON = 'power_windTurbine';

/** Draw turbines that fall inside the power-plant search circle. Not plant-table rows. */
export function addWindTurbinesInBuffer(
  mapInstance: any,
  turbineFeatures: any[],
  onDrawn?: (map: any) => void,
) {
  const features = turbineFeatures || [];
  const epoch = (mapInstance.__powerPlantEpoch || 0) + 1;
  mapInstance.__powerPlantEpoch = epoch;

  const removeExisting = () => {
    try { if (mapInstance.getLayer('wind-turbines-in-buffer')) mapInstance.removeLayer('wind-turbines-in-buffer'); } catch {}
    try { if (mapInstance.getSource('wind-turbines-in-buffer')) mapInstance.removeSource('wind-turbines-in-buffer'); } catch {}
  };

  if (!features.length) {
    removeExisting();
    return;
  }

  const draw = () => {
    if (mapInstance.__powerPlantEpoch !== epoch) return;
    if (!mapInstance.getStyle?.()) return;
    removeExisting();
    mapInstance.addSource('wind-turbines-in-buffer', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features },
    });
    mapInstance.addLayer({
      id: 'wind-turbines-in-buffer',
      type: 'symbol',
      source: 'wind-turbines-in-buffer',
      layout: {
        'icon-image': WIND_TURBINE_ICON,
        'icon-size': 2.0,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    });
    onDrawn?.(mapInstance);
  };

  if (mapInstance.hasImage?.(WIND_TURBINE_ICON)) {
    draw();
    return;
  }
  ensureWindTurbineIcon(mapInstance).then(draw);
}

export function cancelWindTurbinesInBuffer(mapInstance: any) {
  if (!mapInstance) return;
  mapInstance.__powerPlantEpoch = (mapInstance.__powerPlantEpoch || 0) + 1;
}

interface UseSectionLayersProps {
  activeSection: string;
  currentTab: string;
  mapRef: React.RefObject<any>;
  aoiFeatures: any[];
  reportSections: Record<string, any>;
  screenshots: Record<string, string>;
  /** 1-based parcel number to highlight on the land-ownership map (null = none). */
  selectedParcelNumber?: number | null;
}

/**
 * True once the map style itself has loaded, even while tile sources are still fetching.
 * map.isStyleLoaded() also waits for every source, so while slow tiles (hurricane tracks) load
 * it stays false; guarding section changes on it skipped clearing and drawing, and the old
 * section's layers showed up over the new one.
 */
const isStyleReady = (mapInstance: any): boolean =>
  !!mapInstance && (mapInstance.isStyleLoaded?.() === true || mapInstance.style?._loaded === true);

export const useSectionLayers = ({
  activeSection,
  currentTab,
  mapRef,
  aoiFeatures,
  reportSections,
  selectedParcelNumber = null}: UseSectionLayersProps) => {
  const previousSectionRef = useRef<string>('');
  // Last tab drawn per section: sections stay mounted, so returning to one does not re-announce its tab.
  const lastTabBySectionRef = useRef<Record<string, string>>({});
  // Bumped when the map style finishes loading, so the section effect runs for the current section.
  const [styleReadyTick, setStyleReadyTick] = useState(0);

  // Soil color helper function (copied from ReportLayout.tsx)
  function getSoilColor(feature: any, tabId: string) {
    switch (tabId) {
      case 'corrosivity':
        const corrosivity = feature.properties.corsteel_rating || feature.properties.corrosivity || 'N/A';
        switch (corrosivity.toLowerCase()) {
          case 'high': return '#FF0000'; // Red
          case 'moderate': return '#FFFF00'; // Yellow
          case 'low': return '#00FF00'; // Green
          default: return '#cccccc';
        }
      
      case 'ph':
        const pH = feature.properties.ph1to1h2o_r || feature.properties.ph;
        if (pH === undefined || pH === null || isNaN(parseFloat(pH))) return '#FFFFFF'; // Not rated or not available
        if (pH < 3.5) return '#FF0000'; // Ultra acid - vibrant red
        if (pH < 4.5) return '#FF8000'; // Extremely acid - vibrant orange
        if (pH < 5.1) return '#FFA500'; // Very strongly acid - pure orange
        if (pH < 5.6) return '#FFD700'; // Strongly acid - golden yellow
        if (pH < 6.1) return '#FFFF00'; // Moderately acid - pure yellow
        if (pH < 6.6) return '#ADFF2F'; // Slightly acid - green yellow
        if (pH < 7.4) return '#00FF00'; // Neutral - pure green
        if (pH < 7.9) return '#00FFFF'; // Slightly alkaline - pure cyan
        if (pH < 8.5) return '#0080FF'; // Moderately alkaline - bright blue
        if (pH < 9.1) return '#0000FF'; // Strongly alkaline - pure blue
        if (pH >= 9.1) return '#8000FF'; // Very strongly alkaline - vibrant purple
        return '#FFFFFF';
      
      case 'hydric':
        const hydricValue = feature.properties.hydric_value;
        if (hydricValue === undefined || hydricValue === null || isNaN(parseFloat(hydricValue))) return '#FFFFFF'; // Not rated or not available
        const hydricPercent = parseFloat(hydricValue);
        if (hydricPercent === 100) return '#FF0000'; // 100% - pure red
        if (hydricPercent >= 66) return '#FFA500'; // 66-99% - pure orange
        if (hydricPercent >= 33) return '#FFFF00'; // 33-65% - pure yellow
        if (hydricPercent >= 1) return '#00FF00'; // 1-32% - pure green
        if (hydricPercent === 0) return '#00FFFF'; // 0% - pure cyan
        return '#FFFFFF'; // Not rated or not available
      
      case 'kfactor':
        const kFactor = feature.properties.kwfact || feature.properties.k_factor;
        if (kFactor === undefined || kFactor === null || isNaN(parseFloat(kFactor))) return '#FFFFFF'; // Not rated or not available
        const kValue = parseFloat(kFactor);
        if (kValue === 0.02) return '#FF0000'; // Pure red
        if (kValue === 0.05) return '#FF4000'; // Bright red-orange
        if (kValue === 0.10) return '#FF8000'; // Bright orange
        if (kValue === 0.15) return '#FFA500'; // Pure orange
        if (kValue === 0.17) return '#FFD700'; // Golden yellow
        if (kValue === 0.20) return '#FFFF00'; // Pure yellow
        if (kValue === 0.24) return '#80FF00'; // Bright yellow-green
        if (kValue === 0.28) return '#00FF00'; // Pure green
        if (kValue === 0.32) return '#00FFB0'; // Bright turquoise
        if (kValue === 0.37) return '#00FFFF'; // Pure cyan
        if (kValue === 0.43) return '#0080FF'; // Bright blue
        if (kValue === 0.49) return '#0000FF'; // Pure blue
        if (kValue === 0.55) return '#4000FF'; // Bright violet
        if (kValue === 0.64) return '#8000FF'; // Bright purple
        return '#FFFFFF';
      
      case 'flooding':
        const floodClass = feature.properties.flood_class || feature.properties.flooding;
        if (!floodClass) return '#FFFFFF'; // Not rated or not available
        switch (floodClass.toLowerCase()) {
          case 'none': return '#FF0000'; // More vibrant red
          case 'very rare': return '#FFA500'; // More vibrant orange
          case 'rare': return '#FFFF00'; // More vibrant yellow
          case 'occasional': return '#00FF00'; // More vibrant green
          case 'common': return '#00FFFF'; // More vibrant cyan
          case 'frequent': return '#0000FF'; // More vibrant blue
          case 'very frequent': return '#8000FF'; // More vibrant purple
          default: return '#FFFFFF'; // Not rated or not available
        }
      
      case 'hydrologic_group': {
        // Map hydrologic soil group codes to legend colors
        const raw = feature.properties.hydgrpdcd ?? feature.properties.HYDGRPDCD ?? feature.properties.hydgrp;
        if (!raw) return '#ededed'; // Not rated or not available
        let code = String(raw).trim().toUpperCase();
        if (!code) return '#ededed';
        code = code.replace('-', '/'); // normalize separators
        const colorByGroup: Record<string, string> = {
          'A': '#f3adf3',
          'A/D': '#afd4af',
          'B': '#afafe9',
          'B/D': '#bfaaaa',
          'C': '#afdede',
          'C/D': '#c9c9ad',
          'D': '#fdaaaa',
        };
        return colorByGroup[code] || '#ededed';
      }
      
      case 'water_table': {
        // Depth to water table in cm; handle numeric strings and special ">200"
        const raw = feature.properties.wtdepannmin;
        if (raw === null || raw === undefined || raw === '' ) return '#CCCCCC'; // null bucket
        let val: number | null = null;
        if (typeof raw === 'string' && raw.trim().startsWith('>')) {
          val = 201; // treat as >200
        } else {
          const n = parseFloat(String(raw));
          val = isNaN(n) ? null : n;
        }
        if (val === null) return '#ededed';
        if (val >= 0 && val < 25) return '#fc7e7f';
        if (val >= 25 && val < 50) return '#fcd77e';
        if (val >= 50 && val < 100) return '#f4fdae';
        if (val >= 100 && val < 150) return '#c3f9eb';
        if (val >= 150 && val < 200) return '#adcbff';
        // >= 200
        return '#807ffe';
      }
      
      case 'bedrock_depth': {
        // Depth to bedrock in cm; handle numeric strings and special ">200"
        const raw = feature.properties.brockdepmin;
        if (raw === null || raw === undefined || raw === '' ) return '#ededed'; // null bucket
        let val: number | null = null;
        if (typeof raw === 'string' && raw.trim().startsWith('>')) {
          val = 201; // treat as >200
        } else {
          const n = parseFloat(String(raw));
          val = isNaN(n) ? null : n;
        }
        if (val === null) return '#ededed';
        if (val >= 0 && val < 25) return '#fc7e7f';
        if (val >= 25 && val < 50) return '#fcd77e';
        if (val >= 50 && val < 100) return '#f4fdae';
        if (val >= 100 && val < 150) return '#c3f9eb';
        if (val >= 150 && val < 200) return '#adcbff';
        // >= 200
        return '#807ffe';
      }
      case 'farmland_classification': {
        const rawVal = String(feature.properties.farmlndcl || '').trim();
        if (!rawVal) return '#ededed';
        const colorByClass: Record<string, string> = {
          'All areas are prime farmland': '#98e598',
          'Farmland of local importance': '#a2c0d9',
          'Farmland of local importance, if irrigated': '#ffb280',
          'Farmland of statewide importance': '#80ffff',
          'Farmland of statewide importance, if drained': '#99b2ff',
          'Farmland of statewide importance, if drained and either protected from flooding or not frequently flooded during the growing season': '#d5ff82',
          'Farmland of statewide importance, if irrigated': '#ffcc80',
          'Farmland of statewide importance, if irrigated and drained': '#80bf80',
          'Farmland of statewide importance, if irrigated and either protected from flooding or not frequently flooded during the growing season': '#bf8080',
          'Farmland of statewide importance, if irrigated and reclaimed of excess salts and sodium': '#b2b2cc',
          'Farmland of statewide importance, if irrigated and the product of I (soil erodibility) x C (climate factor) does not exceed 60': '#ffcce5',
          'Farmland of statewide importance, if protected from flooding or not frequently flooded during the growing season': '#ff80ff',
          'Farmland of statewide importance, if warm enough': '#ccb280',
          'Farmland of statewide importance, if warm enough, and either drained or either protected from flooding or not frequently flooded during the growing season': '#80c3bb',
          'Farmland of unique importance': '#80dfff',
          'Not prime farmland': '#ff8080',
          'Prime farmland if drained': '#80fccc',
          'Prime farmland if drained and either protected from flooding or not frequently flooded during the growing season': '#ffeb80',
          'Prime farmland if irrigated': '#ffff80',
          'Prime farmland if irrigated and drained': '#d29494',
          'Prime farmland if irrigated and either protected from flooding or not frequently flooded during the growing season': '#dbd9b8',
          'Prime farmland if irrigated and reclaimed of excess salts and sodium': '#80c5c5',
          'Prime farmland if irrigated and the product of I (soil erodibility) x C (climate factor) does not exceed 60': '#8fd8d4',
          'Prime farmland if protected from flooding or not frequently flooded during the growing season': '#bfff80',
          'Prime farmland if subsoiled, completely removing the root inhibiting soil layer': '#ffecdc',
          'NULL': '#ededed'
        };
        return colorByClass[rawVal] || '#ededed';
      }
      
      default: // soil-analysis
        return '#FFA500';
    }
  }

  // Hover tooltip helpers
  const hoverCleanupsRef = useRef<Array<() => void>>([]);
  // One map-level hover for ADDED_POPUP_LAYERS, registered once per map instance.
  const addedPopupHoverRef = useRef<{ map: any; cleanup: () => void } | null>(null);
  // Latest wind map request; an older response arriving after a tab switch is dropped.
  const windRequestRef = useRef(0);

  function buildHoverHTML(
    title: string,
    properties: Record<string, any>,
    options?: { renderMapImage?: boolean },
  ): string {
    const isEmpty = (v: any) => v === null || v === undefined || v === '';
    const excludeKeys = new Set([
      'selected','visible','fillColor','fillOpacity','strokeColor','strokeWidth','strokeOpacity','color','isBuffer','bounds',
      'map_image_firebase_url',
    ]);
    const mapImageUrl = properties?.map_image_firebase_url;
    const mapImageBlock =
      options?.renderMapImage &&
      typeof mapImageUrl === 'string' &&
      (mapImageUrl.startsWith('http://') || mapImageUrl.startsWith('https://'))
        ? `<div class="popup-map-image" style="margin-bottom:8px;text-align:center;"><img src="${mapImageUrl}" alt="Datacenter map" style="max-width:220px;max-height:160px;border-radius:4px;" onerror="this.style.display='none'"/></div>`
        : '';
    const rows = Object.entries(properties || {})
      .filter(([key]) => !excludeKeys.has(key))
      .map(([key, value]) => {
        const safeKey = String(key).replace(/_/g, ' ');
        const safeVal = isEmpty(value) ? '-' : String(value);
        return `<tr><td class=\"popup-label\"><strong>${safeKey}</strong></td><td class=\"popup-value\">${safeVal}</td></tr>`;
      })
      .join('');
    return `<div class="popup-container"><div class="popup-title">${title}</div><div class="popup-scroll-container"><div class="popup-content">${mapImageBlock}<table class="popup-table"><tbody>${rows || '<tr><td class="popup-label">No attributes</td><td class="popup-value">-</td></tr>'}</tbody></table></div></div></div>`;
  }

  function renderGroupedHTML(title: string, groups: GroupedProperties): string {
    const body = Object.entries(groups).map(([group, rows]) => `<tbody>${
      group ? `<tr class="group-header"><td colspan="2" class="popup-group-header">${group}</td></tr>` : ''
    }${Object.entries(rows).map(([k, v]) => `<tr><td class="popup-label"><strong>${k}</strong></td><td class="popup-value">${v}</td></tr>`).join('')}</tbody>`).join('');
    return `<div class="popup-container"><div class="popup-title">${title}</div><div class="popup-scroll-container"><div class="popup-content"><table class="popup-table">${body}</table></div></div></div>`;
  }

  /**
   * Report-map BESS hover: same curated attributes + labels as the layer tables
   * (Charging / Discharging / Other), not the main-map GetFeatureInfo popup.
   */
  function popupHTMLForBessFeatures(
    features: Array<{ properties?: Record<string, unknown> | null }>,
  ): string {
    const sections = buildBessReportMapPopupSections(features);
    if (!sections.length) {
      return `<div class="popup-container"><div class="popup-title">BESS Distribution</div><div class="popup-scroll-container"><div class="popup-content"><table class="popup-table"><tbody><tr><td class="popup-label">No attributes</td><td class="popup-value">-</td></tr></tbody></table></div></div></div>`;
    }

    const body = sections
      .map((section) => {
        const categoryHeader = `<tr class="group-header"><td colspan="2" class="popup-group-header">${section.categoryTitle}</td></tr>`;
        const blocksHtml = section.blocks
          .map((block) => {
            const heading = block.heading
              ? `<tr class="group-header"><td colspan="2" class="popup-group-header">${block.heading}</td></tr>`
              : '';
            const rows = block.fields
              .map(
                (f) =>
                  `<tr><td class="popup-label"><strong>${f.label}</strong></td><td class="popup-value">${f.value}</td></tr>`,
              )
              .join('');
            return `${heading}${rows}`;
          })
          .join('');
        return `<tbody>${categoryHeader}${blocksHtml}</tbody>`;
      })
      .join('');

    return `<div class="popup-container"><div class="popup-title">BESS Distribution</div><div class="popup-scroll-container"><div class="popup-content"><table class="popup-table">${body}</table></div></div></div>`;
  }

  function bessHoverFeatureKey(
    features: Array<{ id?: string | number; properties?: Record<string, unknown> | null }>,
  ): string {
    const ids = features
      .map((f) => {
        const p = (f.properties || {}) as Record<string, unknown>;
        return [
          f.id ?? '',
          p.circuit_id ?? '',
          p.category ?? '',
          p.sub_category ?? '',
          p.owner_name ?? '',
        ].join('|');
      })
      .sort();
    return `bess|${ids.join(';;')}`;
  }

  /** Popup HTML for a report-map feature: the main map's formatter when it finds fields, else the raw table. */
  function popupHTMLForLayer(layerId: string, properties: Record<string, any>): string {
    if (isBessReportLayerId(layerId)) {
      return popupHTMLForBessFeatures([{ properties }]);
    }
    const entry = REPORT_POPUP_FORMATTERS.find(([prefix]) => layerId.startsWith(prefix))?.[1];
    if (entry) {
      try {
        const groups = entry.process(properties || {});
        if (Object.values(groups).some((rows) => Object.keys(rows).length)) {
          return renderGroupedHTML(entry.title?.(properties || {}) || getPopupTitleForLayer(layerId), groups);
        }
      } catch (err) {
        console.warn('Report popup formatter failed for', layerId, err);
      }
    }
    return buildHoverHTML(entry?.title?.(properties || {}) || getPopupTitleForLayer(layerId), properties, hoverOptionsForLayer(layerId));
  }

  function getPopupTitleForLayer(layerId: string): string {
    if (isBessReportLayerId(layerId)) return 'BESS Distribution';
    if (layerId.includes('distribution')) return 'Distribution Feature';
    if (layerId.includes('transmission')) return 'Transmission Line';
    if (layerId.includes('substation')) return 'Substation';
    if (layerId.includes('power-plants')) return 'Power Plant';
    if (layerId.includes('wind-turbines')) return 'Wind Turbine';
    if (layerId.includes('gas-pipelines')) return 'Gas Pipeline';
    if (layerId.includes('nearby-water-body') || layerId.includes('waterbodies')) return 'Water Body';
    if (layerId.includes('fiber-optics')) return 'Fiber Optics';
    if (layerId.includes('faa-obstacles')) return 'FAA Obstacle';
    if (layerId.includes('fcc-tv-stations')) return 'FCC TV Station';
    if (layerId.includes('fcc-fm-stations')) return 'FCC FM Station';
    if (layerId.includes('fcc-am-stations')) return 'FCC AM Station';
    if (layerId.includes('fcc-asr-towers')) return 'FCC ASR Tower';
    if (layerId.includes('existing-datacenters')) return 'Datacenter';
    if (layerId.includes('soil')) return 'Soil Map Unit';
    if (layerId.includes('financial-incentives')) return 'Incentive Area';
    return 'Feature';
  }

  function hoverOptionsForLayer(layerId: string): { renderMapImage?: boolean } {
    if (layerId.includes('existing-datacenters')) {
      return { renderMapImage: true };
    }
    return {};
  }

  /**
   * One hover popup: it opens where the pointer first meets a feature and stays put while the
   * pointer is on that feature, so the pointer can reach it; moving onto another feature swaps it
   * at once; the pointer inside it keeps it open (scrolling, dragging) and leaving both closes it
   * after a delay.
   */
  function createHoverPopup(
    mapInstance: mapboxgl.Map,
    showDelayMs: number,
    hideDelayMs: number,
    options?: { className?: string; maxWidth?: string },
  ) {
    // Offset: a gap between pointer and popup, so the neighbouring feature stays reachable.
    const popup = new mapboxgl.Popup({
      closeButton: false,
      closeOnClick: false,
      className: options?.className ?? 'custom-popup',
      maxWidth: options?.maxWidth ?? '420px',
      offset: 12,
    });
    let showTimer: any = null;
    let hideTimer: any = null;
    let boundEl: HTMLElement | null = null;
    let isPointerOverPopup = false;
    let openKey: string | null = null;
    let pendingKey: string | null = null;

    const cancelHide = () => { if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; } };
    const close = () => {
      popup.remove();
      openKey = null;
      mapInstance.getCanvas().style.cursor = '';
    };
    const scheduleHide = () => {
      if (showTimer) { clearTimeout(showTimer); showTimer = null; pendingKey = null; }
      if (isPointerOverPopup) return;
      cancelHide();
      hideTimer = setTimeout(() => { if (!isPointerOverPopup) close(); }, hideDelayMs);
    };
    // Mapbox builds a new element each time a removed popup is added again: bind each one.
    const bindPopupEvents = () => {
      const el = popup.getElement?.();
      if (!el || el === boundEl) return;
      boundEl = el;
      isPointerOverPopup = false;
      el.addEventListener('mouseenter', () => { isPointerOverPopup = true; cancelHide(); });
      el.addEventListener('mouseleave', () => { isPointerOverPopup = false; scheduleHide(); });
      setTimeout(() => {
        try {
          const sc = el.querySelector('.popup-scroll-container') as HTMLElement | null;
          if (sc) sc.scrollTop = 0;
        } catch {}
      }, 0);
    };
    const hover = (lngLat: mapboxgl.LngLat, key: string, html: () => string) => {
      cancelHide();
      mapInstance.getCanvas().style.cursor = 'pointer';
      if (key === openKey && popup.isOpen()) return; // same feature: leave it where it is
      const show = () => {
        if (showTimer) { clearTimeout(showTimer); showTimer = null; }
        pendingKey = null;
        openKey = key;
        popup.setLngLat(lngLat).setHTML(html()).addTo(mapInstance);
        bindPopupEvents();
      };
      if (popup.isOpen()) { show(); return; } // another feature: swap the popup now
      if (key === pendingKey && showTimer) return; // first show already on its way
      if (showTimer) clearTimeout(showTimer);
      pendingKey = key;
      showTimer = setTimeout(show, showDelayMs);
    };
    const remove = () => {
      if (showTimer) clearTimeout(showTimer);
      pendingKey = null;
      cancelHide();
      try { popup.remove(); } catch {}
    };
    return { hover, scheduleHide, remove };
  }

  const featureKey = (layerId: string, feature: any) =>
    `${layerId}|${feature.id ?? ''}|${JSON.stringify(feature.properties)}`;

  function attachHoverTooltip(
    mapInstance: mapboxgl.Map,
    layerId: string,
    showDelayMs = 150,
    hideDelayMs = 600
  ): () => void {
    const isBessLayer = isBessReportLayerId(layerId);
    const tooltip = createHoverPopup(
      mapInstance,
      showDelayMs,
      hideDelayMs,
      isBessLayer
        ? { className: 'custom-popup bess-distribution-popup', maxWidth: '462px' }
        : undefined,
    );
    const onMove = (e: any) => {
      // BESS: gather every overlapping segment so Charging + Discharging + Other all show.
      if (isBessLayer) {
        const drawn = BESS_REPORT_HOVER_LAYERS.filter((id) => mapInstance.getLayer(id));
        const features = drawn.length
          ? mapInstance.queryRenderedFeatures(e.point, { layers: drawn })
          : (e.features || []);
        if (!features.length) return;
        tooltip.hover(e.lngLat, bessHoverFeatureKey(features), () =>
          popupHTMLForBessFeatures(features),
        );
        return;
      }
      const feature = e.features && e.features[0];
      if (!feature || !feature.properties) return;
      tooltip.hover(e.lngLat, featureKey(layerId, feature), () => popupHTMLForLayer(layerId, feature.properties));
    };
    const onLeave = () => tooltip.scheduleHide();

    mapInstance.on('mousemove', layerId, onMove);
    mapInstance.on('mouseleave', layerId, onLeave);
    return () => {
      try { mapInstance.off('mousemove', layerId, onMove); } catch {}
      try { mapInstance.off('mouseleave', layerId, onLeave); } catch {}
      tooltip.remove();
    };
  }

  /**
   * Single map-level hover for all BESS report layers: one popup with every
   * overlapping category/sub_category at the pointer.
   */
  function attachBessHoverTooltip(
    mapInstance: mapboxgl.Map,
    showDelayMs = 150,
    hideDelayMs = 600,
  ): () => void {
    // 10% wider than the standard 420px report hover popup.
    const tooltip = createHoverPopup(mapInstance, showDelayMs, hideDelayMs, {
      className: 'custom-popup bess-distribution-popup',
      maxWidth: '462px',
    });
    const onMove = (e: mapboxgl.MapMouseEvent) => {
      const drawn = BESS_REPORT_HOVER_LAYERS.filter((id) => mapInstance.getLayer(id));
      if (!drawn.length) {
        tooltip.scheduleHide();
        return;
      }
      const features = mapInstance.queryRenderedFeatures(e.point, { layers: drawn });
      if (!features.length) {
        tooltip.scheduleHide();
        return;
      }
      tooltip.hover(e.lngLat, bessHoverFeatureKey(features), () =>
        popupHTMLForBessFeatures(features),
      );
    };
    mapInstance.on('mousemove', onMove);
    return () => {
      try { mapInstance.off('mousemove', onMove); } catch {}
      tooltip.remove();
    };
  }

  // Map-level hover using queryRenderedFeatures for given layers
  function attachQueryHoverTooltip(
    mapInstance: mapboxgl.Map,
    layerIds: string[],
    showDelayMs = 150,
    hideDelayMs = 600
  ): () => void {
    const tooltip = createHoverPopup(mapInstance, showDelayMs, hideDelayMs);
    const onMove = (e: mapboxgl.MapMouseEvent & { originalEvent: MouseEvent }) => {
      // Only the listed layers currently drawn: the list spans sections.
      const drawn = layerIds.filter((id) => mapInstance.getLayer(id));
      const features = drawn.length ? mapInstance.queryRenderedFeatures(e.point, { layers: drawn }) : [];
      const feature = features && features[0];
      if (!feature || !feature.properties) {
        tooltip.scheduleHide();
        return;
      }
      const layerId = (feature.layer && (feature.layer as any).id) || '';
      if (isBessReportLayerId(layerId)) {
        const bessDrawn = BESS_REPORT_HOVER_LAYERS.filter((id) => mapInstance.getLayer(id));
        const bessFeatures = bessDrawn.length
          ? mapInstance.queryRenderedFeatures(e.point, { layers: bessDrawn })
          : features;
        tooltip.hover(e.lngLat, bessHoverFeatureKey(bessFeatures), () =>
          popupHTMLForBessFeatures(bessFeatures),
        );
        return;
      }
      tooltip.hover(e.lngLat, featureKey(layerId, feature), () => popupHTMLForLayer(layerId, feature.properties as any));
    };
    mapInstance.on('mousemove', onMove);
    return () => {
      try { mapInstance.off('mousemove', onMove); } catch {}
      tooltip.remove();
    };
  }

  // Clear all existing layers
  const clearAllLayers = (mapInstance: any) => {
    cancelWindTurbinesInBuffer(mapInstance);
    const allLayers = [
      // Battery sizing layers
      'battery-layout-cores-fill', 'battery-layout-cores-outline',
      'battery-layout-roads-fill', 'battery-layout-fence-line',
      // Electrical infrastructure layers
      'service-territories-fill', 'service-territories-outline', 'service-territories-labels',
      'infra-distribution-1mi-line', 'infra-distribution-1mi-points', 'infra-distribution-1mi-fill',
      'infra-distribution-1mi-line-labels', 'infra-distribution-1mi-point-labels', 'infra-distribution-1mi-polygon-labels',
      'distribution-circle-1mi-line',
      // Legacy BESS ids + category-suffixed ids (charging / discharging)
      'infra-bess-distribution-1mi-line', 'infra-bess-distribution-1mi-fill', 'infra-bess-distribution-1mi-outline',
      'bess-distribution-circle-1mi-line',
      'infra-bess-distribution-1mi-charging-line', 'infra-bess-distribution-1mi-charging-fill',
      'infra-bess-distribution-1mi-discharging-line', 'infra-bess-distribution-1mi-discharging-fill',
      'bess-distribution-circle-1mi-charging-line', 'bess-distribution-circle-1mi-discharging-line',
      'infra-transmission-5mi-line', 'infra-transmission-5mi-labels', 'transmission-circle-5mi-line',
      'infra-substations-5mi-circle', 'infra-substations-5mi-fill', 'infra-substations-5mi-outline', 'infra-substations-5mi-centroid', 'infra-substations-5mi-labels', 'substations-circle-5mi-line','substations-buffer',
      // Environmental layers
      'wetlands-fill',
      'federal-wetlands-fill',
      'land-cover-fill',
      'state-wetlands-fill',
      'fema-fill',
      'te-species-buffer', 'te-species-fill', 'te-species-outline',
      'protected-species-analysis-buffer',
      'protected-species-analysis-fill',
      'protected-species-analysis-outline',
      'protected-species-analysis-labels',
      'archaeological-buffer', 'archaeological-fill', 'archaeological-outline', 'archaeological-points',
      'conservation-buffer', 'conservation-fill', 'conservation-outline', 'conservation-points',
      'env-dataset-buffer', 'env-dataset-fill', 'env-dataset-outline', 'env-dataset-points-halo', 'env-dataset-points',
      // Soil layers
      'soil-fill', 'soil-outline', 'soil-labels',
      // Financial incentives layers
      'financial-incentives-fill', 'financial-incentives-outline',
      // Other layers
      'parcel-boundaries-fill', 'parcel-boundaries-line', 'parcel-labels',
      'constraints-fill', 'constraints-line',
      'slope-fill', 'slope-labels',
      'zoning-fill', 'zoning-line', 'zoning-labels',
      'hurricane-buffer-line', 'hurricane-tracks',
      // Power plants
      'power-plants-circles', 'power-plants-labels', 'power-plants-circle-line',
      'wind-turbines-in-buffer',
      // Existing datacenters
      'existing-datacenters-circles', 'existing-datacenters-labels', 'existing-datacenters-circle-line',
      // Gas pipelines
      'gas-pipelines-lines', 'gas-pipelines-labels', 'gas-pipelines-circle-line',
      // Water bodies
      'waterbodies-fill', 'waterbodies-outline', 'waterbodies-labels', 'waterbodies-circle-line',
      // Fiber optics
      'fiber-optics-circles', 'fiber-optics-lines', 'fiber-optics-fill', 'fiber-optics-outline', 'fiber-optics-labels',
      'quality-of-life-fill', 'quality-of-life-outline', 'quality-of-life-labels',
      // FAA obstacles
      'faa-obstacles-circles', 'faa-obstacles-labels', 'faa-obstacles-circle-line',
      'notice-ring-line', 'notice-runways-line', 'notice-airports-circle', 'notice-airports-label', 'notice-points-circle',
      // FCC TV stations
      'fcc-tv-stations-circles', 'fcc-tv-stations-labels', 'fcc-tv-stations-circle-line',
      // FCC FM stations
      'fcc-fm-stations-circles', 'fcc-fm-stations-labels',
      // FCC AM stations
      'fcc-am-stations-circles', 'fcc-am-stations-labels',
      // FCC ASR towers
      'fcc-asr-towers-circles', 'fcc-asr-towers-labels',
      // Land ownership specific layers
      'user-boundaries-fill', 'user-boundaries-line'
    ];

    WIND_LAYERS.forEach((id) => { if (mapInstance.getLayer(id)) mapInstance.removeLayer(id); });
    WIND_SOURCES.forEach((id) => { if (mapInstance.getSource(id)) mapInstance.removeSource(id); });

    const allSources = [
      // Battery sizing sources
      'battery-layout-cores-source', 'battery-layout-roads-source', 'battery-layout-fence-source',
      'service-territories-source', 'infra-distribution-1mi', 'distribution-circle-1mi',
      // Legacy BESS ids + category-suffixed ids (charging / discharging)
      'infra-bess-distribution-1mi', 'bess-distribution-circle-1mi',
      'infra-bess-distribution-1mi-charging', 'infra-bess-distribution-1mi-discharging',
      'bess-distribution-circle-1mi-charging', 'bess-distribution-circle-1mi-discharging',
      'infra-transmission-5mi', 'transmission-circle-5mi', 'infra-substations-5mi', 'substations-circle-5mi','substations-buffer-source',
      'wetlands-source', 'federal-wetlands-source', 'land-cover-source', 'state-wetlands-source', 'fema-source', 'te-species-source',
      'protected-species-analysis-source',
      'protected-species-analysis-circle',
      'archaeological-source', 'conservation-source', 'env-dataset-source', 'soil-source',
      'financial-incentives-source',
      'parcel-boundaries-source', 'constraints-source',
      'topography-source', 'zoning-source', 'hurricane-buffer-source', 'noaa-hurricanes',
      // Power plants
      'power-plants-source', 'power-plants-circle', 'wind-turbines-in-buffer',
      // Existing datacenters
      'existing-datacenters-source', 'existing-datacenters-circle',
      // Gas pipelines
      'gas-pipelines-source', 'gas-pipelines-circle',
      // Water bodies
      'waterbodies-source', 'waterbodies-circle',
      // Fiber optics
      'fiber-optics-source',
      'quality-of-life-source',
      // FAA obstacles
      'faa-obstacles-source', 'faa-obstacles-circle',
      'notice-ring', 'notice-runways', 'notice-airports', 'notice-points',
      // FCC TV stations
      'fcc-tv-stations-source', 'fcc-tv-stations-circle',
      // FCC FM stations
      'fcc-fm-stations-source',
      // FCC AM stations
      'fcc-am-stations-source',
      // FCC ASR towers
      'fcc-asr-towers-source',
      'user-boundaries-source'
    ];

    // Remove all layers
    allLayers.forEach(layerId => {
      if (mapInstance.getLayer(layerId)) {
        mapInstance.removeLayer(layerId);
      }
    });

    // Remove all sources
    allSources.forEach(sourceId => {
      if (mapInstance.getSource(sourceId)) {
        mapInstance.removeSource(sourceId);
      }
    });
    
    // Remove hover tooltips
    if (hoverCleanupsRef.current.length) {
      hoverCleanupsRef.current.forEach(fn => { try { fn(); } catch {} });
      hoverCleanupsRef.current = [];
    }

    // Remove environmental labels
    removeEnvironmentalLabels(mapInstance);
  };

  // Restore original AOI color
  const restoreAOIColor = (mapInstance: any) => {
    if (!isStyleReady(mapInstance)) return;
    // Check if AOI layers exist and restore original color
    if (mapInstance.getLayer('mylayer-outline')) {
      mapInstance.setPaintProperty('mylayer-outline', 'line-color', '#FF8C00');
    }
    
    // Also check for any other AOI-related layers that might need color restoration
    if (mapInstance.getLayer('aoi-stroke')) {
      mapInstance.setPaintProperty('aoi-stroke', 'line-color', '#FF8C00');
    }

    // Reset optional AOI fill overlays used by sentiment coloring
    if (mapInstance.getLayer('mylayer-fill')) {
      mapInstance.setPaintProperty('mylayer-fill', 'fill-color', 'transparent');
      mapInstance.setPaintProperty('mylayer-fill', 'fill-opacity', 0);
    }
    if (mapInstance.getLayer('aoi-fill')) {
      mapInstance.setPaintProperty('aoi-fill', 'fill-color', ['coalesce', ['get', 'fillColor'], 'transparent']);
      mapInstance.setPaintProperty('aoi-fill', 'fill-opacity', ['coalesce', ['get', 'fillOpacity'], 0]);
    }
  };

  const applyCountySentimentAOIFill = (mapInstance: any, moduleTab: string, sectionData: any) => {
    const getSentiment = (text: string): string => {
      const m = String(text || '').match(/Overall Sentiment\s*[:\-]?\s*(Positive|Negative|Neutral|Limited(?:\s+Data)?)/i);
      if (!m) return 'Unknown';
      const v = String(m[1] || '').toLowerCase();
      if (v.startsWith('limit')) return 'Limited Data';
      return v.charAt(0).toUpperCase() + v.slice(1);
    };

    const sentimentColor = (sentiment: string): string => {
      switch ((sentiment || '').toLowerCase()) {
        case 'positive': return '#16A34A';
        case 'negative': return '#DC2626';
        case 'neutral': return '#EAB308';
        case 'limited data': return '#9CA3AF';
        default: return '#9CA3AF';
      }
    };

    const data = sectionData?.data;
    if (!data) return;

    const parsed = (typeof data === 'object' && !Array.isArray(data)) ? data : {};
    const allModules = parsed?.all_modules || {};
    const fallbackCounties = Array.isArray(parsed?.counties) ? parsed.counties : (Array.isArray(data) ? data : []);
    const normalizedTab = String(moduleTab || '').toLowerCase().trim();
    const selectedModule = (
      normalizedTab.includes('bess')
        ? 'bess'
        : normalizedTab.includes('datacenter')
          ? 'datacenter'
          : normalizedTab.includes('solar')
            ? 'solar'
            : (parsed?.selected_module || fallbackCounties?.[0]?.module_used || 'solar')
    ).toLowerCase();
    const selectedCounties = allModules?.[selectedModule] || fallbackCounties || [];
    const fallbackColor = sentimentColor(getSentiment(selectedCounties?.[0]?.sentiment_analysis || ''));

    // Prefer report map AOI source/layer.
    let sourceId = '';
    let fillLayerId = '';
    let outlineLayerId = '';
    if (mapInstance.getSource('mylayer-source')) {
      sourceId = 'mylayer-source';
      fillLayerId = 'mylayer-fill';
      outlineLayerId = 'mylayer-outline';
    } else if (mapInstance.getSource('aoi-data')) {
      sourceId = 'aoi-data';
      fillLayerId = 'aoi-fill';
      outlineLayerId = 'aoi-stroke';
    } else {
      return;
    }

    // Ensure a fill layer exists (same visual behavior as Soil section overlays).
    if (!mapInstance.getLayer(fillLayerId)) {
      const layerDef: any = {
        id: fillLayerId,
        type: 'fill',
        source: sourceId,
        paint: {
          'fill-color': fallbackColor,
          'fill-opacity': 0.32,
        },
      };
      if (mapInstance.getLayer(outlineLayerId)) {
        mapInstance.addLayer(layerDef, outlineLayerId);
      } else {
        mapInstance.addLayer(layerDef);
      }
    }

    const countyColorMap = new Map<string, string>();
    const countyColorByIndex: string[] = [];
    const normalizeCounty = (value: string): string =>
      String(value || '')
        .toLowerCase()
        .replace(/\bcounty\b/g, '')
        .replace(/[^a-z0-9]/g, '')
        .trim();

    (selectedCounties || []).forEach((c: any) => {
      const countyKey = String(c?.county || '').trim().toLowerCase();
      if (!countyKey) return;
      const color = sentimentColor(getSentiment(c?.sentiment_analysis || ''));
      countyColorMap.set(normalizeCounty(countyKey), color);
      countyColorByIndex.push(color);
    });

    const source = mapInstance.getSource(sourceId) as any;
    const sourceFeatures: any[] = Array.isArray(aoiFeatures) && aoiFeatures.length
      ? aoiFeatures
      : (source?._data?.features || []);

    if (source?.setData && Array.isArray(sourceFeatures) && sourceFeatures.length) {
      const recolored = sourceFeatures.map((feature: any, index: number) => {
        const props = feature?.properties || {};
        const featureType = String(props.epsaFeatureType || 'aoi');
        const countyFromFeature = normalizeCounty(
          String(props.county_name || props.county || props.County || '')
        );

        let fillColor = fallbackColor;
        if (featureType === 'exclusion') {
          fillColor = 'transparent';
        } else if (countyFromFeature && countyColorMap.has(countyFromFeature)) {
          fillColor = countyColorMap.get(countyFromFeature) || fallbackColor;
        } else if (countyColorByIndex.length > index) {
          // Fallback for multi-county AOIs when county names are not embedded on AOI features.
          fillColor = countyColorByIndex[index];
        }

        return {
          ...feature,
          properties: {
            ...props,
            fillColor,
            fillOpacity: featureType === 'exclusion' ? 0 : 0.32,
          },
        };
      });

      source.setData({
        type: 'FeatureCollection',
        features: recolored,
      });
    }

    mapInstance.setPaintProperty(fillLayerId, 'fill-color', ['coalesce', ['get', 'fillColor'], fallbackColor]);
    mapInstance.setPaintProperty(fillLayerId, 'fill-opacity', ['coalesce', ['get', 'fillOpacity'], 0.32]);
  };

  // Fit map to tab-specific data
  const fitMapToTabData = (mapInstance: any, sectionId: string, tabId: string, data: any) => {
    
    const bounds = new mapboxgl.LngLatBounds();
    let hasData = false;
    let useBuffer = false;
    let bufferMiles = 0;

    // Handle different sections and tabs
    if (sectionId === 'electrical') {
      if (tabId === 'service-territory' && data?.service_territories?.features) {
        data.service_territories.features.forEach((feature: any) => {
          if (feature.geometry) {
            addFeatureToBounds(feature, bounds);
            hasData = true;
          }
        });
      } else if (
        tabId === 'distribution' ||
        isBessDistributionReportTabId(tabId)
      ) {
        useBuffer = true;
        bufferMiles = 1;
      } else if (tabId === 'transmission') {
        useBuffer = true;
        bufferMiles = 5;
      } else if (tabId === 'substations') {
        useBuffer = true;
        bufferMiles = 5;
      }
    } else if (sectionId === 'environmental_due_diligence') {
      if (tabId === 'wetlands' && data?.wetlands_analysis?.features) {
        data.wetlands_analysis.features.forEach((feature: any) => {
          if (feature.geometry) {
            addFeatureToBounds(feature, bounds);
            hasData = true;
          }
        });
      } else if (tabId === 'fema' && data?.fema_analysis?.features) {
        data.fema_analysis.features.forEach((feature: any) => {
          if (feature.geometry) {
            addFeatureToBounds(feature, bounds);
            hasData = true;
          }
        });
      } else if (tabId === 'te-species') {
        useBuffer = true;
        bufferMiles = 5;
        if (data?.te_species_analysis?.critical_habitats) {
          data.te_species_analysis.critical_habitats.forEach((feature: any) => {
            if (feature.geometry) {
              addFeatureToBounds(feature, bounds);
              hasData = true;
            }
          });
        }
      } else if (tabId === 'archaeological') {
        useBuffer = true;
        bufferMiles = 2;
        if (data?.archaeological_analysis?.site_features?.length > 0) {
          data.archaeological_analysis.site_features.forEach((feature: any) => {
            if (feature.geometry) {
              addFeatureToBounds(feature, bounds);
              hasData = true;
            }
          });
        }
      } else if (tabId === 'land-cover' && data?.land_cover_analysis?.features) {
        data.land_cover_analysis.features.forEach((feature: any) => {
          if (feature.geometry) {
            addFeatureToBounds(feature, bounds);
            hasData = true;
          }
        });
      } else if (datasetTabById(tabId)) {
        const tab = datasetTabById(tabId)!;
        useBuffer = true;
        bufferMiles = data?.[tab.block]?.datasets?.[0]?.buffer_miles ?? tab.defaultBufferMiles;
        datasetTabFeatures(data, tab).forEach((feature: any) => {
          if (feature.geometry) {
            addFeatureToBounds(feature, bounds);
            hasData = true;
          }
        });
      } else if (tabId === 'conservation') {
        useBuffer = true;
        bufferMiles = 2;
        if (data?.conservation_analysis?.conservation_features?.length > 0) {
          data.conservation_analysis.conservation_features.forEach((feature: any) => {
            if (feature.geometry) {
              addFeatureToBounds(feature, bounds);
              hasData = true;
            }
          });
        }
      }
    } else if (sectionId === 'soil_survey') {
      if (data?.geojson?.features) {
        data.geojson.features.forEach((feature: any) => {
          if (feature.geometry) {
            addFeatureToBounds(feature, bounds);
            hasData = true;
          }
        });
      }
    } else if (sectionId === 'financial_incentives') {
      // Fit to active tab data using split collections
      if (tabId === 'low-income' && data?.lowIncome?.features) {
        data.lowIncome.features.forEach((feature: any) => {
          if (feature.geometry) {
            addFeatureToBounds(feature, bounds);
            hasData = true;
          }
        });
      } else if (tabId === 'energy-community' && data?.energyCommunity?.features) {
        data.energyCommunity.features.forEach((feature: any) => {
          if (feature.geometry) {
            addFeatureToBounds(feature, bounds);
            hasData = true;
          }
        });
      } else if (tabId === 'opportunity-zones' && data?.opportunityZones?.features) {
        data.opportunityZones.features.forEach((feature: any) => {
          if (feature.geometry) {
            addFeatureToBounds(feature, bounds);
            hasData = true;
          }
        });
      }
    } else if (sectionId === 'power_plants') {
      // Fit to buffer radius if provided, else to plant points
      const radius = data?.search_radius_miles || 0;
      if (radius > 0 && aoiFeatures?.length > 0) {
        useBuffer = true;
        bufferMiles = radius;
      }
      const plantFeatures = data?.powerplants?.features || [];
      plantFeatures.forEach((feature: any) => {
        if (feature.geometry) {
          addFeatureToBounds(feature, bounds);
          hasData = true;
        }
      });
    } else if (sectionId === 'existing_datacenters') {
      // Fit to buffer radius if provided, else to datacenter points
      const radius = data?.search_radius_miles || 0;
      if (radius > 0 && aoiFeatures?.length > 0) {
        useBuffer = true;
        bufferMiles = radius;
      }
      const datacenterFeatures = data?.datacenters?.features || [];
      datacenterFeatures.forEach((feature: any) => {
        if (feature.geometry) {
          addFeatureToBounds(feature, bounds);
          hasData = true;
        }
      });
    } else if (sectionId === 'gas_pipelines') {
      // Fit to buffer radius if provided, else to pipeline lines
      const radius = data?.search_radius_miles || 0;
      if (radius > 0 && aoiFeatures?.length > 0) {
        useBuffer = true;
        bufferMiles = radius;
      }
      const pipelineFeatures = data?.pipelines?.features || [];
      pipelineFeatures.forEach((feature: any) => {
        if (feature.geometry) {
          addFeatureToBounds(feature, bounds);
          hasData = true;
        }
      });
    } else if (sectionId === 'water_wells' && datasetTabById(tabId)) {
      // Water Wells section: same fit as the environmental dataset tabs.
      const tab = datasetTabById(tabId)!;
      useBuffer = true;
      bufferMiles = data?.[tab.block]?.datasets?.[0]?.buffer_miles ?? tab.defaultBufferMiles;
      datasetTabFeatures(data, tab).forEach((feature: any) => {
        if (feature.geometry) {
          addFeatureToBounds(feature, bounds);
          hasData = true;
        }
      });
    } else if (sectionId === 'waterbodies') {
      // Fit to buffer radius if provided, else to water body polygons
      const radius = data?.search_radius_miles || 0;
      if (radius > 0 && aoiFeatures?.length > 0) {
        useBuffer = true;
        bufferMiles = radius;
      }
      const waterbodyFeatures = data?.waterbodies?.features || [];
      waterbodyFeatures.forEach((feature: any) => {
        if (feature.geometry) {
          addFeatureToBounds(feature, bounds);
          hasData = true;
        }
      });
    } else if (sectionId === 'quality_of_life') {
      // The AHJ outline(s) with the site
      (data?.places_geojson?.features || []).forEach((feature: any) => {
        if (feature.geometry) {
          addFeatureToBounds(feature, bounds);
          hasData = true;
        }
      });
    } else if (sectionId === 'fiber_optics') {
      // Fit to fiber optics features that intersect AOI (no buffer)
      const fiberFeatures = data?.fiber_optics?.features || [];
      fiberFeatures.forEach((feature: any) => {
        if (feature.geometry) {
          addFeatureToBounds(feature, bounds);
          hasData = true;
        }
      });
    } else if (sectionId === 'aviation_communication_compliance' && tabId === 'faa-notice-criteria') {
      // 10 NM search radius plus the airports found in it
      const notice = data?.notice_criteria;
      if (aoiFeatures?.length > 0) {
        useBuffer = true;
        bufferMiles = ((notice?.context_radius_nm ?? 10) * 1852) / 1609.344;
      }
      (notice?.nearby_airports || []).forEach((a: any) => {
        if (a.lat != null && a.lon != null) {
          addFeatureToBounds({ type: 'Feature', geometry: { type: 'Point', coordinates: [a.lon, a.lat] } }, bounds);
          hasData = true;
        }
      });
    } else if (sectionId === 'aviation_communication_compliance' && tabId === 'fcc') {
      // Must come before the general Aviation branch below, which would otherwise catch the FCC tab.
      // Fit to buffer radius if provided, else to TV/FM/AM/ASR station points
      // Get FCC data from separate section
      const fccSectionData = reportSections['fcc'];
      const fccData = fccSectionData?.data;
      if (fccData) {
        const radius = fccData?.search_radius_miles || 0;
        if (radius > 0 && aoiFeatures?.length > 0) {
          useBuffer = true;
          bufferMiles = radius;
        }
        const tvStationFeatures = fccData?.tv_stations?.features || [];
        const fmStationFeatures = fccData?.fm_stations?.features || [];
        const amStationFeatures = fccData?.am_stations?.features || [];
        const asrTowerFeatures = fccData?.asr_towers?.features || [];
        [...tvStationFeatures, ...fmStationFeatures, ...amStationFeatures, ...asrTowerFeatures].forEach((feature: any) => {
          if (feature.geometry) {
            addFeatureToBounds(feature, bounds);
            hasData = true;
          }
        });
      }
    } else if (sectionId === 'aviation_communication_compliance') {
      // Fit to buffer radius if provided, else to obstacle points
      const radius = data?.search_radius_miles || 0;
      if (radius > 0 && aoiFeatures?.length > 0) {
        useBuffer = true;
        bufferMiles = radius;
      }
      const obstacleFeatures = data?.obstacles?.features || [];
      obstacleFeatures.forEach((feature: any) => {
        if (feature.geometry) {
          addFeatureToBounds(feature, bounds);
          hasData = true;
        }
      });
    } else if (sectionId === 'protected_species_analysis') {
      if ( aoiFeatures?.length > 0) {
        useBuffer = true;
        bufferMiles = 25.0;
      }
      // Add species features to bounds if available
      const speciesFeatures = data?.species || [];
      speciesFeatures.forEach((species: any) => {
        if (species?.geometry) {
          addFeatureToBounds(species, bounds);
          hasData = true;
        }
      });
    }

    // Calculate final bounds
    if (hasData || useBuffer) {
      if (useBuffer && bufferMiles > 0) {
        const bufferFeature = turf.buffer(
          turf.centroid(turf.featureCollection(aoiFeatures)),
          bufferMiles,
          { units: 'miles' }
        );
        
        if (bufferFeature && bufferFeature.geometry) {
          // Extract coordinates from buffer polygon
          if (bufferFeature.geometry.type === 'Polygon') {
            bufferFeature.geometry.coordinates[0].forEach((coord: number[]) => {
              bounds.extend([coord[0], coord[1]]);
            });
          } else if (bufferFeature.geometry.type === 'MultiPolygon') {
            bufferFeature.geometry.coordinates.forEach((polygon: number[][][]) => {
              polygon[0].forEach((coord: number[]) => bounds.extend([coord[0], coord[1]]));
            });
          }
          
          // Add some padding to the buffer bounds
          const sw = bounds.getSouthWest();
          const ne = bounds.getNorthEast();
          const paddingDegrees = 0.01; // Small padding
          bounds.extend([sw.lng - paddingDegrees, sw.lat - paddingDegrees]);
          bounds.extend([ne.lng + paddingDegrees, ne.lat + paddingDegrees]);
        }
      } else {
        // When no buffer, add AOI features to bounds as well
        aoiFeatures.forEach(feature => {
          if (feature.geometry.type === 'Polygon') {
            feature.geometry.coordinates[0].forEach((coord: number[]) => {
              bounds.extend([coord[0], coord[1]]);
            });
          }
        });
      }

      // Fit map to bounds with padding
      mapInstance.fitBounds(bounds, {
        padding: {
          top: 200,
          bottom: 200,
          left: 100,
          right: 100
        },
        animate: false
      });

    } else {
      // Fallback to AOI if no specific data
      console.log(`⚠️ No specific data found for ${sectionId} - ${tabId}, fitting to AOI`);
      fitMapToAOI(mapInstance, aoiFeatures);
    }
  };

  // Helper function to add feature coordinates to bounds
  const addFeatureToBounds = (feature: any, bounds: any) => {
    if (feature.geometry) {
      if (feature.geometry.type === 'Point') {
        bounds.extend(feature.geometry.coordinates as [number, number]);
      } else if (feature.geometry.type === 'LineString') {
        feature.geometry.coordinates.forEach((coord: number[]) => bounds.extend(coord as [number, number]));
      } else if (feature.geometry.type === 'MultiLineString') {
        feature.geometry.coordinates.forEach((line: number[][]) => {
          line.forEach((coord: number[]) => bounds.extend(coord as [number, number]));
        });
      } else if (feature.geometry.type === 'Polygon') {
        feature.geometry.coordinates[0].forEach((coord: number[]) => bounds.extend(coord as [number, number]));
      } else if (feature.geometry.type === 'MultiPolygon') {
        feature.geometry.coordinates.forEach((polygon: number[][][]) => {
          polygon[0].forEach((coord: number[]) => bounds.extend(coord as [number, number]));
        });
      }
    }
  };

  // Display hurricane layers
  const displayHurricaneLayers = (mapInstance: any, data: any) => {
   

    // Add hurricane tracks if data is available
    if (data?.storms && data.storms.length > 0) {
      addHurricaneTracks(mapInstance, data);
    }
  };

  // Hurricane tracks helper function
  const addHurricaneTracks = (mapInstance: any, hurricaneData: any) => {
    if (!getHurricaneStormIds(hurricaneData?.storms).length) {
      console.warn('[hurricanes] No storm IDs found in section data; track layer skipped');
      return;
    }
    ensureHurricaneTracksLayer(mapInstance, hurricaneData?.storms);
  };

  // Fit map to hurricane data
  const fitMapToHurricaneData = (mapInstance: any) => {
    
    // Create buffer around AOI center for fitting
    const aoiCentroid = turf.centroid(turf.featureCollection(aoiFeatures));
    const bufferDistanceKm = 30 * 1.852; // Convert nautical miles to kilometers
    const bufferFeature = turf.buffer(aoiCentroid, bufferDistanceKm, {
      units: 'kilometers',
      steps: 64
    });

    if (bufferFeature) {
      const bounds = new mapboxgl.LngLatBounds();
      
      // Add buffer coordinates to bounds
      if (bufferFeature.geometry.type === 'Polygon') {
        bufferFeature.geometry.coordinates[0].forEach((coord: number[]) => {
          bounds.extend([coord[0], coord[1]]);
        });
      } else if (bufferFeature.geometry.type === 'MultiPolygon') {
        bufferFeature.geometry.coordinates.forEach((polygon: number[][][]) => {
          polygon[0].forEach((coord: number[]) => bounds.extend([coord[0], coord[1]]));
        });
      }

      // Add some padding to the bounds
      const sw = bounds.getSouthWest();
      const ne = bounds.getNorthEast();
      const paddingDegrees = 0.02; // Larger padding for hurricane view
      bounds.extend([sw.lng - paddingDegrees, sw.lat - paddingDegrees]);
      bounds.extend([ne.lng + paddingDegrees, ne.lat + paddingDegrees]);

      // Fit map to bounds with padding
      mapInstance.fitBounds(bounds, {
        padding: {
          top: 200,
          bottom: 200,
          left: 100,
          right: 100
        },
        animate: false
      });
    } else {
      // Fallback to AOI if buffer creation fails
      console.log('⚠️ Buffer creation failed, fitting to AOI');
      fitMapToAOI(mapInstance, aoiFeatures);
    }
  };

  // Display layers for a specific section
  const displaySectionLayers = (mapInstance: any, sectionId: string) => {
    if (!isStyleReady(mapInstance)) return;

    // Always clear previous layers first, regardless of whether new data is available
    clearAllLayers(mapInstance);

    // Find the section configuration
    const sectionConfig = SECTION_CONFIGS.find(config => config.id === sectionId);
    if (!sectionConfig) {
      return;
    }

    const sectionData = reportSections[sectionId];
    if (!sectionData?.data) {
      return;
    }

    // Handle different section types
    if (sectionConfig.sectionType === 'simple' && sectionConfig.layerGroups) {
      // Simple sections with layers
      if (sectionConfig.processData) {
        try {
          const featureCollections = sectionConfig.processData(sectionData.data, aoiFeatures);
          if (featureCollections) {
            mapLayerManager.addLayers(mapInstance, sectionConfig.layerGroups, featureCollections);
          }
        } catch (err) {
          console.warn(`⚠️ Failed to process layer data for section: ${sectionId}`, err);
        }
      }
    } else if (sectionConfig.sectionType === 'tabbed-screenshots') {
      // For tabbed sections, show the first tab by default
      const firstTab = sectionConfig.tabs?.[0];
      if (firstTab) {
        displayTabLayers(mapInstance, sectionId, firstTab.id, sectionData.data);
      }
    }

    // Special handling for hurricane section
    if (sectionId === 'hurricanes') {
      displayHurricaneLayers(mapInstance, sectionData.data);
    }

    // Restore original AOI color for non-land-ownership sections
    if (sectionId !== 'land_ownership_details') {
      restoreAOIColor(mapInstance);
    }

    // Fit map to section-specific data
    if (sectionId === 'hurricanes') {
      fitMapToHurricaneData(mapInstance);
    } else if (sectionId === 'protected_species_analysis') {
      // Use buffer fitting for T&E species section (5-mile buffer)
      fitMapToAOIWithBuffer({ current: mapInstance }, aoiFeatures, 25);
    } else if (sectionId === 'waterbodies') {
      // Use buffer fitting for water bodies section (2-mile buffer)
      const waterbodiesData = sectionData?.data;
      const radius = waterbodiesData?.search_radius_miles || 2.0;
      fitMapToAOIWithBuffer({ current: mapInstance }, aoiFeatures, radius);
    } else if (sectionId === 'fiber_optics') {
      // Fit to AOI for fiber optics (no buffer - intersects directly)
      fitMapToAOI(mapInstance, aoiFeatures);
    } else {
      // Fit map to AOI after adding layers
      fitMapToAOI(mapInstance, aoiFeatures);
    }
  };

  // ASCE 7-22 wind map, as in the wind-zone screenshots: the Risk Category's wind speed raster, special
  // wind regions, the hurricane-prone boundary and, on the Risk Category II map, the speed contours.
  const displayWindZoneLayers = (mapInstance: any, tabId: string, data: any) => {
    const windZone = data?.meteorologyData?.windZone;
    if (!windZone) return;
    const governing = String(windZone.risk_category || 'II').toUpperCase();
    const category = tabId === 'wind-zone'
      ? governing
      : (windZone.categories || [])
          .map((c: any) => String(c?.risk_category || '').toUpperCase())
          .find((c: string) => c && c !== governing);
    if (!category || !['I', 'II', 'III', 'IV'].includes(category)) return;
    const style = `asce722_wind_rc_${category.toLowerCase()}`;
    const beforeId = mapInstance.getLayer('aoi-fill') ? 'aoi-fill' : undefined;

    mapInstance.addSource('report-wind-speed', {
      type: 'raster',
      tiles: [`${GEOSERVER_BASE_URL}/wms?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&FORMAT=image%2Fpng&TRANSPARENT=true`
        + `&STYLES=${style}&LAYERS=${WIND_LAYER}&WIDTH=512&HEIGHT=512&SRS=EPSG:3857&BBOX={bbox-epsg-3857}`],
      tileSize: 512,
      attribution: 'ASCE 7-22 Wind Speed',
    });
    mapInstance.addLayer({ id: 'report-wind-speed-layer', type: 'raster', source: 'report-wind-speed',
      paint: { 'raster-opacity': 0.85 } }, beforeId);

    // National view, widened to include the site (Alaska, Hawaii, territories).
    let [[west, south], [east, north]] = CONUS_BOUNDS;
    if (aoiFeatures?.length) {
      const [minX, minY, maxX, maxY] = turf.bbox({ type: 'FeatureCollection', features: aoiFeatures } as any);
      west = Math.min(west, minX); south = Math.min(south, minY); east = Math.max(east, maxX); north = Math.max(north, maxY);
    }
    mapInstance.fitBounds([[west, south], [east, north]], { padding: 20, duration: 0 });

    // Wind speed at a clicked point, from the raster (all four Risk Categories), as on the main map.
    const onClick = async (e: any) => {
      if (mapInstance.queryRenderedFeatures(e.point, { layers: ADDED_POPUP_LAYERS.filter((id) => mapInstance.getLayer(id)) }).length) return;
      try {
        const canvas = mapInstance.getCanvas();
        const b = mapInstance.getBounds();
        const params = new URLSearchParams({
          SERVICE: 'WMS', VERSION: '1.1.1', REQUEST: 'GetFeatureInfo', SRS: 'EPSG:4326',
          LAYERS: WIND_LAYER, QUERY_LAYERS: WIND_LAYER, STYLES: style, INFO_FORMAT: 'application/json',
          BBOX: `${b.getWest()},${b.getSouth()},${b.getEast()},${b.getNorth()}`,
          WIDTH: String(canvas.clientWidth), HEIGHT: String(canvas.clientHeight),
          X: String(Math.round(e.point.x)), Y: String(Math.round(e.point.y)), FEATURE_COUNT: '1',
        });
        const response = await fetchGeoserver(`${GEOSERVER_BASE_URL}/wms?${params.toString()}`);
        if (!response.ok) return;
        const feature = (await response.json())?.features?.[0];
        if (!feature || !mapInstance.getLayer('report-wind-speed-layer')) return;
        if (!Object.keys(processWindSpeedProperties(feature.properties || {})).length) return;
        new BasePopup({ feature, lngLat: e.lngLat, map: mapInstance, title: 'Basic Wind Speed (ASCE 7-22)',
          processProperties: processWindSpeedProperties });
      } catch (err) {
        console.warn('Wind speed lookup failed:', err);
      }
    };
    mapInstance.on('click', onClick);
    hoverCleanupsRef.current.push(() => { try { mapInstance.off('click', onClick); } catch { /* map already removed */ } });

    const request = ++windRequestRef.current;
    mapInstance.fire(PENDING_EVENT, { delta: 1 });
    api.get('/geoprocessing/asce-wind-regions', { params: { category, west, south, east, north } })
      .then(({ data: fc }) => {
        if (request !== windRequestRef.current || !isStyleReady(mapInstance) || !mapInstance.getLayer('report-wind-speed-layer')) return;
        mapInstance.addSource('report-wind-regions', { type: 'geojson', data: fc });
        const bySource = (source: string) => ['==', ['get', 'source'], source];
        mapInstance.addLayer({ id: 'report-wind-regions-fill', type: 'fill', source: 'report-wind-regions',
          filter: bySource('special_wind_region'), paint: { 'fill-color': '#7E57C2', 'fill-opacity': 0.35 } }, beforeId);
        mapInstance.addLayer({ id: 'report-wind-regions-line', type: 'line', source: 'report-wind-regions',
          filter: bySource('special_wind_region'), paint: { 'line-color': '#7E57C2', 'line-width': 1.5 } }, beforeId);
        mapInstance.addLayer({ id: 'report-wind-hurricane-line', type: 'line', source: 'report-wind-regions',
          filter: bySource('hurricane_prone_region'),
          paint: { 'line-color': '#00838F', 'line-width': 3, 'line-dasharray': [3, 2] } }, beforeId);
        mapInstance.addLayer({ id: 'report-wind-contours-line', type: 'line', source: 'report-wind-regions',
          filter: bySource('wind_contour_vmph'),
          paint: { 'line-color': '#263238', 'line-width': 1, 'line-opacity': 0.7 } }, beforeId);
        mapInstance.addLayer({ id: 'report-wind-contours-label', type: 'symbol', source: 'report-wind-regions',
          filter: bySource('wind_contour_vmph'),
          layout: { 'symbol-placement': 'line', 'text-field': ['get', 'label'], 'text-size': 10 },
          paint: { 'text-color': '#263238', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1 } });
      })
      .catch((err) => console.warn('Special wind regions unavailable:', err))
      .finally(() => mapInstance.fire(PENDING_EVENT, { delta: -1 }));
  };

  // Display layers for a specific tab
  const displayTabLayers = (mapInstance: any, sectionId: string, tabId: string, data: any) => {
    
    // Clear existing layers first
    clearAllLayers(mapInstance);

    // Handle different section types based on sectionId and tabId
    if (sectionId === 'electrical') {
              displayElectricalTabLayers(mapInstance, tabId, data, aoiFeatures);
    } else if (sectionId === 'environmental_due_diligence') {
      displayEnvironmentalTabLayers(mapInstance, tabId, data);
    } else if (sectionId === 'soil_survey') {
      displaySoilTabLayers(mapInstance, tabId, data);
    } else if (sectionId === 'financial_incentives') {
      displayFinancialIncentivesTabLayers(mapInstance, tabId, data);
    } else if (sectionId === 'power_plants') {
      displayPowerPlantsLayers(mapInstance, data, aoiFeatures);
    } else if (sectionId === 'existing_datacenters') {
      displayExistingDatacentersLayers(mapInstance, data, aoiFeatures);
    } else if (sectionId === 'gas_pipelines') {
      displayGasPipelinesLayers(mapInstance, data, aoiFeatures);
    } else if (sectionId === 'water_wells') {
      // Wells (water_wells_analysis) are drawn like the env dataset tabs.
      displayEnvironmentalTabLayers(mapInstance, tabId, data);
    } else if (sectionId === 'waterbodies') {
      displayWaterBodiesLayers(mapInstance, data, aoiFeatures);
    } else if (sectionId === 'fiber_optics') {
    displayFiberOpticsLayers(mapInstance, data);
    } else if (sectionId === 'quality_of_life') {
      displayQualityOfLifeLayers(mapInstance, data);
    } else if (sectionId === 'protected_species_analysis') {
      displayProtectedSpeciesAnalysisLayers(mapInstance, tabId, data, aoiFeatures);
    } else if (sectionId === 'meteorology_assessment') {
      if (tabId === 'wind-zone' || tabId === 'wind-zone-alt') {
        displayWindZoneLayers(mapInstance, tabId, data);
      } else {
        fitMapToAOI(mapInstance, aoiFeatures);
      }
    } else if (sectionId === 'aviation_communication_compliance') {
      if (tabId === 'fcc') {
        // Get FCC data from separate section
        const fccSectionData = reportSections['fcc'];
        const fccData = fccSectionData?.data;
        if (fccData) {
          displayFccTvStationsLayers(mapInstance, fccData, aoiFeatures);
        }
      } else if (tabId === 'faa-notice-criteria') {
        displayNoticeCriteriaLayers(mapInstance, data, aoiFeatures);
      } else {
        displayFaaObstaclesLayers(mapInstance, data, aoiFeatures);
      }
    }

    // Restore original AOI color for all tabbed sections
    restoreAOIColor(mapInstance);

    // Fit map to tab-specific data instead of just AOI
    fitMapToTabData(mapInstance, sectionId, tabId, data);
  };

  // Display power plants layers
  const displayPowerPlantsLayers = (mapInstance: any, data: any, aoiFeatures?: any[]) => {
    const features = data?.powerplants?.features || [];
    const radius = data?.search_radius_miles || 0;

    if (radius > 0 && aoiFeatures && aoiFeatures.length > 0) {
      const aoiFC = { type: 'FeatureCollection', features: aoiFeatures };
      const centerPt = turf.centerOfMass(aoiFC).geometry;
      const circle = turf.circle(centerPt, radius, { steps: 64, units: 'miles' });
      mapInstance.addSource('power-plants-circle', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [circle] }
      });
      mapInstance.addLayer({
        id: 'power-plants-circle-line',
        type: 'line',
        source: 'power-plants-circle',
        paint: {
          'line-color': '#FF0000',
          'line-width': 2.5,
          'line-opacity': 0.8,
          'line-dasharray': [5, 5]
        }
      });
    }

    if (features.length > 0) {
      mapInstance.addSource('power-plants-source', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features }
      });

      mapInstance.addLayer({
        id: 'power-plants-circles',
        type: 'circle',
        source: 'power-plants-source',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            8, 5, 12, 7, 16, 9
          ],
          'circle-color': '#1E90FF',
          'circle-opacity': 0.9,
          'circle-stroke-color': '#000000',
          'circle-stroke-width': 1.5
        }
      });
      // Hover tooltip for plants
      hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance as any, 'power-plants-circles'));

      mapInstance.addLayer({
        id: 'power-plants-labels',
        type: 'symbol',
        source: 'power-plants-source',
        filter: ['==', ['geometry-type'], 'Point'],
        layout: {
          'text-field': [
            'concat',
            ['coalesce', ['get', 'name'], 'Unnamed'],
            ' — ',
            ['coalesce', ['get', 'capacity_mw'], '0'],
            ' MW'
          ],
          'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            8, 10, 12, 12, 16, 14
          ],
          'text-anchor': 'top',
          'text-offset': [0, 1.2],
          'text-allow-overlap': false,
          'text-ignore-placement': false
        },
        paint: {
          'text-color': '#000000',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 2
        }
      });
    }

    addWindTurbinesInBuffer(mapInstance, data?.wind_turbines?.features || [], (map) => {
      hoverCleanupsRef.current.push(attachHoverTooltip(map as any, 'wind-turbines-in-buffer'));
    });
  };

  // Display gas pipelines layers
  const displayGasPipelinesLayers = (mapInstance: any, data: any, aoiFeatures?: any[]) => {
    const features = data?.pipelines?.features || [];
    const radius = data?.search_radius_miles || 0;

    if (radius > 0 && aoiFeatures && aoiFeatures.length > 0) {
      const aoiFC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: aoiFeatures } as any;
      const centerPt = turf.centerOfMass(aoiFC).geometry;
      const circle = turf.circle(centerPt, radius, { steps: 64, units: 'miles' });
      mapInstance.addSource('gas-pipelines-circle', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [circle] }
      });
      mapInstance.addLayer({
        id: 'gas-pipelines-circle-line',
        type: 'line',
        source: 'gas-pipelines-circle',
        paint: {
          'line-color': '#FF0000',
          'line-width': 2.5,
          'line-opacity': 0.8,
          'line-dasharray': [5, 5]
        }
      });
    }

    if (features.length > 0) {
      mapInstance.addSource('gas-pipelines-source', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features }
      });

      // Pipeline lines layer - color by typepipe (Interstate vs Intrastate)
      mapInstance.addLayer({
        id: 'gas-pipelines-lines',
        type: 'line',
        source: 'gas-pipelines-source',
        filter: ['==', ['geometry-type'], 'LineString'],
        paint: {
          'line-color': [
            'case',
            ['==', ['get', 'typepipe'], 'Interstate'], '#1E3A8A', // Dark blue for Interstate
            ['==', ['get', 'typepipe'], 'Intrastate'], '#3B82F6', // Lighter blue for Intrastate
            ['==', ['downcase', ['get', 'typepipe']], 'interstate'], '#1E3A8A', // Handle lowercase
            ['==', ['downcase', ['get', 'typepipe']], 'intrastate'], '#3B82F6', // Handle lowercase
            '#808080' // Default gray if typepipe is null or unknown
          ],
          'line-width': [
            'interpolate', ['linear'], ['zoom'],
            8, 2, 12, 3, 16, 4
          ],
          'line-opacity': 0.9
        }
      });
      hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance as any, 'gas-pipelines-lines'));

      // Pipeline labels
      mapInstance.addLayer({
        id: 'gas-pipelines-labels',
        type: 'symbol',
        source: 'gas-pipelines-source',
        filter: ['==', ['geometry-type'], 'LineString'],
        layout: {
          'text-field': [
            'concat',
            ['coalesce', ['get', 'operator'], 'Unknown'],
            ' — ',
            ['coalesce', ['get', 'typepipe'], ''],
            ''
          ],
          'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            8, 10, 12, 12, 16, 14
          ],
          'text-anchor': 'center',
          'text-offset': [0, 0],
          'text-allow-overlap': false,
          'text-ignore-placement': false,
          'text-optional': true,
          'symbol-placement': 'line',
          'text-rotation-alignment': 'map'
        },
        paint: {
          'text-color': '#000000',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 2
        }
      });
    }
  };

  // Display water bodies layers
  const displayWaterBodiesLayers = (mapInstance: any, data: any, aoiFeatures?: any[]) => {
    const features = data?.waterbodies?.features || [];
    const radius = data?.search_radius_miles || 0;

    if (radius > 0 && aoiFeatures && aoiFeatures.length > 0) {
      const aoiFC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: aoiFeatures } as any;
      const centerPt = turf.centerOfMass(aoiFC).geometry;
      const circle = turf.circle(centerPt, radius, { steps: 64, units: 'miles' });
      mapInstance.addSource('waterbodies-circle', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [circle] }
      });
      mapInstance.addLayer({
        id: 'waterbodies-circle-line',
        type: 'line',
        source: 'waterbodies-circle',
        paint: {
          'line-color': '#0066CC',
          'line-width': 2.5,
          'line-opacity': 0.8,
          'line-dasharray': [5, 5]
        }
      });
    }

    if (features.length > 0) {
      mapInstance.addSource('waterbodies-source', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features }
      });

      // Water bodies fill layer
      mapInstance.addLayer({
        id: 'waterbodies-fill',
        type: 'fill',
        source: 'waterbodies-source',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: {
          'fill-color': '#0066CC',
          'fill-opacity': 0.6
        }
      });

      // Water bodies outline
      mapInstance.addLayer({
        id: 'waterbodies-outline',
        type: 'line',
        source: 'waterbodies-source',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: {
          'line-color': '#004499',
          'line-width': 2,
          'line-opacity': 0.9
        }
      });

      hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance as any, 'waterbodies-fill'));

      // Water bodies labels
      mapInstance.addLayer({
        id: 'waterbodies-labels',
        type: 'symbol',
        source: 'waterbodies-source',
        filter: ['==', ['geometry-type'], 'Polygon'],
        layout: {
          'text-field': [
            'coalesce',
            ['get', 'featuretypelabel'],
            ['get', 'id3dhp'],
            'Water Body'
          ],
          'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            8, 10, 12, 12, 16, 14
          ],
          'text-anchor': 'center',
          'text-allow-overlap': false,
          'text-ignore-placement': false
        },
        paint: {
          'text-color': '#000000',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 2
        }
      });
    }
  };

  // Quality of Life: the AHJ AreaVibes rates (purple) and the unrated AHJ containing or nearest to the
  // site (teal), as in the screenshot.
  const displayQualityOfLifeLayers = (mapInstance: any, data: any) => {
    const features = data?.places_geojson?.features || [];
    if (!features.length) return;
    const color = ['match', ['get', 'role'], 'evaluated', '#8E24AA', '#00897B'];
    mapInstance.addSource('quality-of-life-source', { type: 'geojson', data: { type: 'FeatureCollection', features } });
    mapInstance.addLayer({ id: 'quality-of-life-fill', type: 'fill', source: 'quality-of-life-source',
      paint: { 'fill-color': color, 'fill-opacity': 0.25 } });
    mapInstance.addLayer({ id: 'quality-of-life-outline', type: 'line', source: 'quality-of-life-source',
      paint: { 'line-color': color, 'line-width': 2.5 } });
    mapInstance.addLayer({ id: 'quality-of-life-labels', type: 'symbol', source: 'quality-of-life-source',
      layout: { 'text-field': ['get', 'name'], 'text-size': 13 },
      paint: { 'text-color': '#000000', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 } });
  };

  // Display fiber optics layers
  const displayFiberOpticsLayers = (mapInstance: any, data: any) => {
    const features = data?.fiber_optics?.features || [];

    if (features.length > 0) {
      mapInstance.addSource('fiber-optics-source', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features }
      });

      // Handle different geometry types - Point, LineString, or Polygon
      const hasPoints = features.some((f: any) => f.geometry?.type === 'Point');
      const hasLines = features.some((f: any) => f.geometry?.type === 'LineString' || f.geometry?.type === 'MultiLineString');
      const hasPolygons = features.some((f: any) => f.geometry?.type === 'Polygon' || f.geometry?.type === 'MultiPolygon');

      // Circle markers for Point geometries
      if (hasPoints) {
        mapInstance.addLayer({
          id: 'fiber-optics-circles',
          type: 'circle',
          source: 'fiber-optics-source',
          filter: ['==', ['geometry-type'], 'Point'],
          paint: {
            'circle-radius': [
              'interpolate', ['linear'], ['zoom'],
              5, 5, 10, 7, 15, 9
            ],
            'circle-color': '#0066CC',
            'circle-opacity': 0.9,
            'circle-stroke-color': '#000000',
            'circle-stroke-width': 1.5
          }
        });
        hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance as any, 'fiber-optics-circles'));
      }

      // Line layer for LineString geometries
      if (hasLines) {
        mapInstance.addLayer({
          id: 'fiber-optics-lines',
          type: 'line',
          source: 'fiber-optics-source',
          filter: ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString']]],
          paint: {
            'line-color': '#0066CC',
            'line-width': [
              'interpolate', ['linear'], ['zoom'],
              5, 2, 10, 3, 15, 4
            ],
            'line-opacity': 0.9
          }
        });
        hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance as any, 'fiber-optics-lines'));
      }

      // Fill layer for Polygon geometries
      if (hasPolygons) {
        mapInstance.addLayer({
          id: 'fiber-optics-fill',
          type: 'fill',
          source: 'fiber-optics-source',
          filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
          paint: {
            'fill-color': '#0066CC',
            'fill-opacity': 0.5
          }
        });
        mapInstance.addLayer({
          id: 'fiber-optics-outline',
          type: 'line',
          source: 'fiber-optics-source',
          filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
          paint: {
            'line-color': '#0066CC',
            'line-width': 2,
            'line-opacity': 0.9
          }
        });
        hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance as any, 'fiber-optics-fill'));
      }

      // Labels: Brand Name and Technology (for all geometry types)
      mapInstance.addLayer({
        id: 'fiber-optics-labels',
        type: 'symbol',
        source: 'fiber-optics-source',
        layout: {
          'text-field': [
            'concat',
            ['coalesce', ['get', 'brand_name'], ['get', 'provider_id'], 'Fiber Location'],
            ' — ',
            ['coalesce', ['get', 'technology'], '']
          ],
          'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            8, 10, 12, 12, 16, 14
          ],
          'text-anchor': 'top',
          'text-offset': [0, 1.2],
          'text-allow-overlap': false,
          'text-ignore-placement': false
        },
        paint: {
          'text-color': '#000000',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 2
        }
      });
    }
  };

    /// Display protected species analysis layers
  // Display protected species analysis layers
  const displayProtectedSpeciesAnalysisLayers = (mapInstance: any, _tabId: string, data: any, aoiFeatures?: any[]) => {
    const speciesArray = data?.species || [];
    
    // Filter features with geometry and calculate area for sorting (smaller on top)
    const featuresWithArea = speciesArray
      .filter((species: any) => species?.geometry)
      .map((species: any) => {
        const geom = turf.area(species.geometry);
        return {
          ...species,
          calculatedArea: geom
        };
      })
      .sort((a: any, b: any) => b.calculatedArea - a.calculatedArea); // Largest first, smallest last
    
    // Extract unique species names (prefer common_name, fallback to scientific_name)
    const uniqueSpecies: any[] = [...new Set(
      featuresWithArea.map((species: any) => 
        species.properties?.common_name || 
        species.properties?.scientific_name || 
        'Unknown Species'
      )
    )].sort();
    
    // Define color palette for species (extended palette for many species)
    const speciesColors = [
      '#FF0000', // Red
      '#00FF00', // Green
      '#0000FF', // Blue
      '#FF00FF', // Magenta
      '#00FFFF', // Cyan
      '#FFFF00', // Yellow
      '#FF8800', // Orange
      '#8800FF', // Purple
      '#00FF88', // Teal
      '#FF0088', // Pink
      '#88FF00', // Lime
      '#0088FF', // Sky Blue
      '#FF4444', // Light Red
      '#44FF44', // Light Green
      '#4444FF'  // Light Blue
    ];
    
    // Map each species to a color
    const speciesColorMap: { [key: string]: string } = {};
    uniqueSpecies.forEach((speciesName: string, index: number) => {
      speciesColorMap[speciesName] = speciesColors[index % speciesColors.length];
    });
    
    // Enhance features with assigned colors
    const enhancedFeatures = featuresWithArea.map((species: any) => {
      const speciesIdentifier = species.properties?.common_name || 
                         species.properties?.scientific_name || 
                         'Unknown Species';
      const assignedColor = speciesColorMap[speciesIdentifier] || '#CCCCCC';
      
      return {
        type: "Feature",
        geometry: species.geometry || null,
        properties: {
          ...species.properties,
          speciesIdentifier: speciesIdentifier,
          assignedColor: assignedColor,
          fillColor: assignedColor,
          strokeColor: assignedColor
        },
      };
    });

    const bufferMiles = 25.0; // Default buffer from backend API

    // Add buffer circle around AOI centroid using 25-mile radius
    if (bufferMiles > 0 && aoiFeatures && aoiFeatures.length > 0) {
      const aoiFC: GeoJSON.FeatureCollection = { 
        type: 'FeatureCollection', 
        features: aoiFeatures 
      } as any;
      const centerPt = turf.centerOfMass(aoiFC).geometry;
      const circle = turf.circle(centerPt, bufferMiles, { steps: 64, units: 'miles' });
      
      // Check if source exists before adding
      if (!mapInstance.getSource('protected-species-analysis-circle')) {
        mapInstance.addSource('protected-species-analysis-circle', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [circle] }
        });
      } else {
        // Update existing source
        (mapInstance.getSource('protected-species-analysis-circle') as any).setData({ 
          type: 'FeatureCollection', 
          features: [circle] 
        });
      }
      
      // Check if layer exists before adding
      if (!mapInstance.getLayer('protected-species-analysis-buffer')) {
        mapInstance.addLayer({
          id: 'protected-species-analysis-buffer',
          type: 'line',
          source: 'protected-species-analysis-circle',
          paint: {
            'line-color': '#FF0000',
            'line-width': 4,
            'line-dasharray': [2, 2],
            'line-opacity': 0.8
          }
        });
      }
    }

    if (enhancedFeatures.length > 0) {
      // Check if source exists before adding
      if (!mapInstance.getSource('protected-species-analysis-source')) {
        mapInstance.addSource('protected-species-analysis-source', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: enhancedFeatures }
        });
      } else {
        // Update existing source
        (mapInstance.getSource('protected-species-analysis-source') as any).setData({ 
          type: 'FeatureCollection', 
          features: enhancedFeatures 
        });
      }
      
      // Build color expression for dynamic species coloring
      const colorExpression: any = ['case'];
      
      // First, try matching by common_name
      uniqueSpecies.forEach(speciesName => {
        colorExpression.push(
          ['==', ['get', 'speciesIdentifier'], speciesName],
          speciesColorMap[speciesName]
        );
      });
      
      colorExpression.push('#CCCCCC'); // Default fallback color
      
      // Add species fill layer with dynamic color coding
      if (!mapInstance.getLayer('protected-species-analysis-fill')) {
        mapInstance.addLayer({
          id: 'protected-species-analysis-fill',
          type: 'fill',
          source: 'protected-species-analysis-source',
          paint: {
            'fill-color': colorExpression as any,
            'fill-opacity': 0.6
          }
        });
      } else {
        // Update existing layer paint property
        mapInstance.setPaintProperty('protected-species-analysis-fill', 'fill-color', colorExpression);
      }
      
      // Add species outline layer with dynamic color coding
      if (!mapInstance.getLayer('protected-species-analysis-outline')) {
        mapInstance.addLayer({
          id: 'protected-species-analysis-outline',
          type: 'line',
          source: 'protected-species-analysis-source',
          paint: {
            'line-color': ['get', 'assignedColor'],
            'line-width': 2
          }
        });
      } else {
        // Update existing layer paint property
        mapInstance.setPaintProperty('protected-species-analysis-outline', 'line-color', ['get', 'assignedColor']);
      }
      
      // Add species labels layer (matching electrical label style)
      if (!mapInstance.getLayer('protected-species-analysis-labels')) {
        mapInstance.addLayer({
          id: 'protected-species-analysis-labels',
          type: 'symbol',
          source: 'protected-species-analysis-source',
          layout: {
            'text-field': [
              'coalesce',
              ['get', 'common_name'],
              ['get', 'scientific_name'],
              'Unknown Species'
            ],
            'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
            'text-size': [
              'interpolate', ['linear'], ['zoom'],
              8, 11,   // At zoom 8, size 11 (matching electrical)
              12, 14,  // At zoom 12, size 14 (matching electrical)
              16, 18   // At zoom 16, size 18 (matching electrical)
            ],
            'text-anchor': 'center',
            'text-justify': 'center',
            'text-allow-overlap': false,
            'text-ignore-placement': false,
            'symbol-placement': 'point',  // CRITICAL: Places labels at polygon centroids
            'text-max-width': 12  // Wrap long species names
          },
          paint: {
            'text-color': '#000000',  // Black text for better readability
            'text-halo-color': '#FFFFFF',  // White halo for strong contrast
            'text-halo-width': 3,  // Larger halo for better visibility (matching electrical)
            'text-halo-blur': 1  // Slight blur (matching electrical)
          }
        });
      }
      
    }
  };

  // Display existing datacenters layers
  const displayExistingDatacentersLayers = (mapInstance: any, data: any, aoiFeatures?: any[]) => {
    const features = data?.datacenters?.features || [];
    const radius = data?.search_radius_miles || 0;

    if (radius > 0 && aoiFeatures && aoiFeatures.length > 0) {
      const aoiFC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: aoiFeatures } as any;
      const centerPt = turf.centerOfMass(aoiFC).geometry;
      const circle = turf.circle(centerPt, radius, { steps: 64, units: 'miles' });
      
      // Check if source exists before adding
      if (!mapInstance.getSource('existing-datacenters-circle')) {
        mapInstance.addSource('existing-datacenters-circle', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [circle] }
        });
      } else {
        // Update existing source
        (mapInstance.getSource('existing-datacenters-circle') as any).setData({ type: 'FeatureCollection', features: [circle] });
      }
      
      // Check if layer exists before adding
      if (!mapInstance.getLayer('existing-datacenters-circle-line')) {
        mapInstance.addLayer({
          id: 'existing-datacenters-circle-line',
          type: 'line',
          source: 'existing-datacenters-circle',
          paint: {
            'line-color': '#9B59B6',
            'line-width': 2.5,
            'line-opacity': 0.8,
            'line-dasharray': [5, 5]
          }
        });
      }
    }

    if (features.length > 0) {
      // Check if source exists before adding
      if (!mapInstance.getSource('existing-datacenters-source')) {
        mapInstance.addSource('existing-datacenters-source', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features }
        });
      } else {
        // Update existing source
        (mapInstance.getSource('existing-datacenters-source') as any).setData({ type: 'FeatureCollection', features });
      }

      // Check if layer exists before adding
      if (!mapInstance.getLayer('existing-datacenters-circles')) {
        mapInstance.addLayer({
          id: 'existing-datacenters-circles',
          type: 'circle',
          source: 'existing-datacenters-source',
          filter: ['==', ['geometry-type'], 'Point'],
          paint: {
            'circle-radius': [
              'interpolate', ['linear'], ['zoom'],
              8, 5, 12, 7, 16, 9
            ],
            'circle-color': '#9B59B6',
            'circle-opacity': 0.9,
            'circle-stroke-color': '#000000',
            'circle-stroke-width': 1.5
          }
        });
        // Hover tooltip for datacenters
        hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance as any, 'existing-datacenters-circles'));
      }

      // Check if layer exists before adding
      if (!mapInstance.getLayer('existing-datacenters-labels')) {
        mapInstance.addLayer({
          id: 'existing-datacenters-labels',
          type: 'symbol',
          source: 'existing-datacenters-source',
          filter: ['==', ['geometry-type'], 'Point'],
          layout: {
            'text-field': [
              'concat',
              ['coalesce', ['get', 'name'], 'Unnamed'],
              ' — ',
              ['coalesce', ['get', 'companyname'], ''],
              ''
            ],
            'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
            'text-size': [
              'interpolate', ['linear'], ['zoom'],
              8, 10, 12, 12, 16, 14
            ],
            'text-anchor': 'top',
            'text-offset': [0, 1.2],
            'text-allow-overlap': false,
            'text-ignore-placement': false
          },
          paint: {
            'text-color': '#000000',
            'text-halo-color': '#FFFFFF',
            'text-halo-width': 2
          }
        });
      }
    }
  };

  // Display FCC TV and FM stations layers
  const displayFccTvStationsLayers = (mapInstance: any, data: any, aoiFeatures?: any[]) => {
    const tvFeatures = data?.tv_stations?.features || [];
    const fmFeatures = data?.fm_stations?.features || [];
    const radius = data?.search_radius_miles || 0;

    if (radius > 0 && aoiFeatures && aoiFeatures.length > 0) {
      const aoiFC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: aoiFeatures } as any;
      const centerPt = turf.centerOfMass(aoiFC).geometry;
      const circle = turf.circle(centerPt, radius, { steps: 64, units: 'miles' });
      mapInstance.addSource('fcc-tv-stations-circle', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [circle] }
      });
      mapInstance.addLayer({
        id: 'fcc-tv-stations-circle-line',
        type: 'line',
        source: 'fcc-tv-stations-circle',
        paint: {
          'line-color': '#FF0000',
          'line-width': 2.5,
          'line-opacity': 0.8,
          'line-dasharray': [5, 5]
        }
      });
    }

    // TV Stations
    if (tvFeatures.length > 0) {
      mapInstance.addSource('fcc-tv-stations-source', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: tvFeatures }
      });

      mapInstance.addLayer({
        id: 'fcc-tv-stations-circles',
        type: 'circle',
        source: 'fcc-tv-stations-source',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            8, 5, 12, 7, 16, 9
          ],
          'circle-color': '#9B59B6',
          'circle-opacity': 0.9,
          'circle-stroke-color': '#000000',
          'circle-stroke-width': 1.5
        }
      });
      // Hover tooltip for TV stations
      hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance as any, 'fcc-tv-stations-circles'));

      mapInstance.addLayer({
        id: 'fcc-tv-stations-labels',
        type: 'symbol',
        source: 'fcc-tv-stations-source',
        filter: ['==', ['geometry-type'], 'Point'],
        layout: {
          'text-field': [
            'concat',
            ['coalesce', ['get', 'name'], 'Unnamed'],
            ' — ',
            ['coalesce', ['get', 'call_sign'], ''],
            ' Ch.',
            ['coalesce', ['to-string', ['get', 'channel_number']], '']
          ],
          'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            8, 10, 12, 12, 16, 14
          ],
          'text-anchor': 'top',
          'text-offset': [0, 1.2],
          'text-allow-overlap': false,
          'text-ignore-placement': false
        },
        paint: {
          'text-color': '#000000',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 2
        }
      });
    }

    // FM Stations
    if (fmFeatures.length > 0) {
      mapInstance.addSource('fcc-fm-stations-source', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: fmFeatures }
      });

      mapInstance.addLayer({
        id: 'fcc-fm-stations-circles',
        type: 'circle',
        source: 'fcc-fm-stations-source',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            8, 5, 12, 7, 16, 9
          ],
          'circle-color': '#42F5B3',
          'circle-opacity': 0.9,
          'circle-stroke-color': '#000000',
          'circle-stroke-width': 1.5
        }
      });
      // Hover tooltip for FM stations
      hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance as any, 'fcc-fm-stations-circles'));

      mapInstance.addLayer({
        id: 'fcc-fm-stations-labels',
        type: 'symbol',
        source: 'fcc-fm-stations-source',
        filter: ['==', ['geometry-type'], 'Point'],
        layout: {
          'text-field': [
            'concat',
            ['coalesce', ['get', 'name'], 'Unnamed'],
            ' — ',
            ['coalesce', ['get', 'call_sign'], ''],
            ' ',
            ['coalesce', ['to-string', ['get', 'frequency_mhz']], ''],
            ' MHz'
          ],
          'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            8, 10, 12, 12, 16, 14
          ],
          'text-anchor': 'top',
          'text-offset': [0, 1.2],
          'text-allow-overlap': false,
          'text-ignore-placement': false
        },
        paint: {
          'text-color': '#000000',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 2
        }
      });
    }

    // AM Stations
    const amFeatures = data?.am_stations?.features || [];
    if (amFeatures.length > 0) {
      mapInstance.addSource('fcc-am-stations-source', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: amFeatures }
      });

      mapInstance.addLayer({
        id: 'fcc-am-stations-circles',
        type: 'circle',
        source: 'fcc-am-stations-source',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            8, 5, 12, 7, 16, 9
          ],
          'circle-color': '#FFA500',
          'circle-opacity': 0.9,
          'circle-stroke-color': '#000000',
          'circle-stroke-width': 1.5
        }
      });
      // Hover tooltip for AM stations
      hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance as any, 'fcc-am-stations-circles'));

      mapInstance.addLayer({
        id: 'fcc-am-stations-labels',
        type: 'symbol',
        source: 'fcc-am-stations-source',
        filter: ['==', ['geometry-type'], 'Point'],
        layout: {
          'text-field': [
            'concat',
            ['coalesce', ['get', 'name'], 'Unnamed'],
            ' — ',
            ['coalesce', ['get', 'call_sign'], ''],
            ' ',
            ['coalesce', ['to-string', ['get', 'frequency_khz']], ''],
            ' kHz'
          ],
          'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            8, 10, 12, 12, 16, 14
          ],
          'text-anchor': 'top',
          'text-offset': [0, 1.2],
          'text-allow-overlap': false,
          'text-ignore-placement': false
        },
        paint: {
          'text-color': '#000000',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 2
        }
      });
    }

    // ASR Towers
    const asrFeatures = data?.asr_towers?.features || [];
    if (asrFeatures.length > 0) {
      mapInstance.addSource('fcc-asr-towers-source', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: asrFeatures }
      });

      mapInstance.addLayer({
        id: 'fcc-asr-towers-circles',
        type: 'circle',
        source: 'fcc-asr-towers-source',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            8, 5, 12, 7, 16, 9
          ],
          'circle-color': '#FF1493',
          'circle-opacity': 0.9,
          'circle-stroke-color': '#000000',
          'circle-stroke-width': 1.5
        }
      });
      // Hover tooltip for ASR towers
      hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance as any, 'fcc-asr-towers-circles'));

      mapInstance.addLayer({
        id: 'fcc-asr-towers-labels',
        type: 'symbol',
        source: 'fcc-asr-towers-source',
        filter: ['==', ['geometry-type'], 'Point'],
        layout: {
          'text-field': [
            'concat',
            ['coalesce', ['get', 'asr_id'], 'ASR Tower'],
            ' — ',
            ['coalesce', ['get', 'registration_number'], ''],
            ' ',
            ['coalesce', ['to-string', ['get', 'overall_height_agl_m']], ''],
            ' m AGL'
          ],
          'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            8, 10, 12, 12, 16, 14
          ],
          'text-anchor': 'top',
          'text-offset': [0, 1.2],
          'text-allow-overlap': false,
          'text-ignore-placement': false
        },
        paint: {
          'text-color': '#000000',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 2
        }
      });
    }
  };

  // FAA notice criteria: screened boundary points by result, nearby airports and their runways,
  // and the 10 NM search radius (same features as the backend screenshot).
  const displayNoticeCriteriaLayers = (mapInstance: any, data: any, aoiFeatures?: any[]) => {
    const notice = data?.notice_criteria;
    if (!notice) return;
    const radiusMiles = ((notice.context_radius_nm ?? 10) * 1852) / 1609.344;
    if (aoiFeatures && aoiFeatures.length > 0) {
      const centre = turf.centerOfMass({ type: 'FeatureCollection', features: aoiFeatures } as any).geometry;
      mapInstance.addSource('notice-ring', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [turf.circle(centre, radiusMiles, { steps: 96, units: 'miles' })] },
      });
      mapInstance.addLayer({
        id: 'notice-ring-line', type: 'line', source: 'notice-ring',
        paint: { 'line-color': '#FFD700', 'line-width': 3, 'line-dasharray': [2, 2], 'line-opacity': 0.8 },
      });
    }
    const airports = (notice.nearby_airports || []) as any[];
    const runways = airports
      .filter((a) => a.runways)
      .map((a) => ({ type: 'Feature', geometry: a.runways, properties: { id: a.id } }));
    if (runways.length) {
      mapInstance.addSource('notice-runways', { type: 'geojson', data: { type: 'FeatureCollection', features: runways } });
      mapInstance.addLayer({
        id: 'notice-runways-line', type: 'line', source: 'notice-runways',
        paint: { 'line-color': '#263238', 'line-width': 4 },
      });
    }
    const airportPoints = airports
      .filter((a) => a.lat != null && a.lon != null)
      .map((a) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [a.lon, a.lat] },
        properties: { label: a.id, name: a.name, type: a.type, use: a.use, distance_mi: a.distance_mi },
      }));
    if (airportPoints.length) {
      mapInstance.addSource('notice-airports', { type: 'geojson', data: { type: 'FeatureCollection', features: airportPoints } });
      mapInstance.addLayer({
        id: 'notice-airports-circle', type: 'circle', source: 'notice-airports',
        paint: { 'circle-color': '#1565C0', 'circle-radius': 7, 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 2 },
      });
      mapInstance.addLayer({
        id: 'notice-airports-label', type: 'symbol', source: 'notice-airports',
        layout: { 'text-field': ['get', 'label'], 'text-size': 12, 'text-offset': [0, 1.4], 'text-anchor': 'top' },
        paint: { 'text-color': '#0D47A1', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 },
      });
    }
    const points = ((notice.screened_points || []) as any[]).map((p) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      properties: { label: p.label, site_elev_ft: p.site_elev_ft, exceeds: Boolean(p.exceeds) },
    }));
    if (points.length) {
      mapInstance.addSource('notice-points', { type: 'geojson', data: { type: 'FeatureCollection', features: points } });
      mapInstance.addLayer({
        id: 'notice-points-circle', type: 'circle', source: 'notice-points',
        paint: {
          'circle-color': ['case', ['get', 'exceeds'], '#C62828', '#2E7D32'],
          'circle-radius': 5, 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1.5,
        },
      });
    }
  };

  // Display FAA obstacles layers
  const displayFaaObstaclesLayers = (mapInstance: any, data: any, aoiFeatures?: any[]) => {
    const features = data?.obstacles?.features || [];
    const radius = data?.search_radius_miles || 0;

    if (radius > 0 && aoiFeatures && aoiFeatures.length > 0) {
      const aoiFC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: aoiFeatures } as any;
      const centerPt = turf.centerOfMass(aoiFC).geometry;
      const circle = turf.circle(centerPt, radius, { steps: 64, units: 'miles' });
      mapInstance.addSource('faa-obstacles-circle', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [circle] }
      });
      mapInstance.addLayer({
        id: 'faa-obstacles-circle-line',
        type: 'line',
        source: 'faa-obstacles-circle',
        paint: {
          'line-color': '#FF0000',
          'line-width': 2.5,
          'line-opacity': 0.8,
          'line-dasharray': [5, 5]
        }
      });
    }

    if (features.length > 0) {
      mapInstance.addSource('faa-obstacles-source', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features }
      });

      mapInstance.addLayer({
        id: 'faa-obstacles-circles',
        type: 'circle',
        source: 'faa-obstacles-source',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            8, 5, 12, 7, 16, 9
          ],
          'circle-color': '#FF6B6B',
          'circle-opacity': 0.9,
          'circle-stroke-color': '#000000',
          'circle-stroke-width': 1.5
        }
      });
      // Hover tooltip for obstacles
      hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance as any, 'faa-obstacles-circles'));

      mapInstance.addLayer({
        id: 'faa-obstacles-labels',
        type: 'symbol',
        source: 'faa-obstacles-source',
        filter: ['==', ['geometry-type'], 'Point'],
        layout: {
          'text-field': [
            'concat',
            ['coalesce', ['get', 'name'], ['coalesce', ['get', 'study_number'], 'Obstacle']],
            ' — ',
            ['coalesce', ['get', 'agl_height_ft'], '0'],
            ' ft AGL'
          ],
          'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            8, 10, 12, 12, 16, 14
          ],
          'text-anchor': 'top',
          'text-offset': [0, 1.2],
          'text-allow-overlap': false,
          'text-ignore-placement': false
        },
        paint: {
          'text-color': '#000000',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 2
        }
      });
    }
  };

  // Display electrical infrastructure tab layers
  const displayElectricalTabLayers = (mapInstance: any, tabId: string, data: any, aoiFeatures?: any[]) => {
    const electricalData = data;
    
    // Clear existing electrical layers and sources before adding new ones
    const electricalLayers = [
      'service-territories-fill', 'service-territories-outline', 'service-territories-labels',
      'infra-distribution-1mi-line', 'infra-distribution-1mi-points', 'infra-distribution-1mi-fill',
      'infra-distribution-1mi-line-labels', 'infra-distribution-1mi-point-labels', 'infra-distribution-1mi-polygon-labels',
      'distribution-circle-1mi-line',
      // Legacy BESS ids + category-suffixed ids (charging / discharging)
      'infra-bess-distribution-1mi-line', 'infra-bess-distribution-1mi-fill', 'infra-bess-distribution-1mi-outline',
      'bess-distribution-circle-1mi-line',
      'infra-bess-distribution-1mi-charging-line', 'infra-bess-distribution-1mi-charging-fill',
      'infra-bess-distribution-1mi-discharging-line', 'infra-bess-distribution-1mi-discharging-fill',
      'bess-distribution-circle-1mi-charging-line', 'bess-distribution-circle-1mi-discharging-line',
      'infra-transmission-5mi-line', 'infra-transmission-5mi-labels', 'transmission-circle-5mi-line',
      'infra-substations-5mi-circle', 'infra-substations-5mi-labels', 'substations-circle-5mi-line', 'substations-buffer'
    ];
    const electricalSources = [
      'service-territories-source', 'infra-distribution-1mi', 'distribution-circle-1mi',
      // Legacy BESS ids + category-suffixed ids (charging / discharging)
      'infra-bess-distribution-1mi', 'bess-distribution-circle-1mi',
      'infra-bess-distribution-1mi-charging', 'infra-bess-distribution-1mi-discharging',
      'bess-distribution-circle-1mi-charging', 'bess-distribution-circle-1mi-discharging',
      'infra-transmission-5mi', 'transmission-circle-5mi', 'infra-substations-5mi', 'substations-circle-5mi', 'substations-buffer-source'
    ];

    // Remove all electrical layers
    electricalLayers.forEach(layerId => {
      if (mapInstance.getLayer(layerId)) {
        mapInstance.removeLayer(layerId);
      }
    });

    // Remove all electrical sources
    electricalSources.forEach(sourceId => {
      if (mapInstance.getSource(sourceId)) {
        mapInstance.removeSource(sourceId);
      }
    });
    
    switch (tabId) {
      case 'service-territory':
        if (electricalData?.service_territories?.features) {
          const features = electricalData.service_territories.features;
          
          // Calculate area for each territory and sort by area (largest first, smallest last)
          // This ensures smaller territories render on top of larger ones
          const featuresWithArea = features.map((feature: any) => {
            const geom = turf.area(feature.geometry);
            return {
              ...feature,
              calculatedArea: geom
            };
          }).sort((a: any, b: any) => b.calculatedArea - a.calculatedArea); // Largest first
          
          // Assign simple red, green, blue colors for up to 3 territories
          const territoryNames: string[] = [...new Set(featuresWithArea.map((f: any) => f.properties?.service_territory_name || 'Unknown'))] as string[];
          const simpleColors = ['#FF0000', '#00FF00', '#0000FF']; // Red, Green, Blue
          
          const territoryColors: { [key: string]: string } = {};
          territoryNames.forEach((name: string, index: number) => {
            territoryColors[name] = simpleColors[index % simpleColors.length];
          });

          // Add enhanced features with color assignments for legend (sorted by area)
          const enhancedFeatures = featuresWithArea.map((feature: any) => ({
            ...feature,
            properties: {
              ...feature.properties,
              assignedColor: territoryColors[feature.properties?.service_territory_name || 'Unknown'] || '#CCCCCC'
            }
          }));
          
          mapInstance.addSource('service-territories-source', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: enhancedFeatures }
          });

          // Add service territories layers with dynamic color coding
          const colorExpression: any = ['case'];
          territoryNames.forEach(territoryName => {
            colorExpression.push(
              ['==', ['get', 'service_territory_name'], territoryName],
              territoryColors[territoryName]
            );
          });
          colorExpression.push('#CCCCCC'); // Default fallback color

          mapInstance.addLayer({
            id: 'service-territories-fill',
            type: 'fill',
            source: 'service-territories-source',
            paint: {
              'fill-color': colorExpression as any,
              'fill-opacity': 0.4  // Reduced opacity for better overlap visibility
            }
          });

          mapInstance.addLayer({
            id: 'service-territories-outline',
            type: 'line',
            source: 'service-territories-source',
            paint: { 
              'line-color': ['get', 'assignedColor'], // Use territory color for outline
              'line-width': [
                'interpolate', ['linear'], ['zoom'],
                8, 3,   // At zoom 8, width 3px
                12, 4,  // At zoom 12, width 4px
                16, 6   // At zoom 16, width 6px
              ],
              'line-opacity': 1.0  // Full opacity for clear boundaries
            }
          });

          // Add territory name labels
          mapInstance.addLayer({
            id: 'service-territories-labels',
            type: 'symbol',
            source: 'service-territories-source',
            layout: {
              'text-field': ['get', 'service_territory_name'],
              'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
              'text-size': [
                'interpolate', ['linear'], ['zoom'],
                8, 11,
                12, 14,
                16, 18
              ],
              'text-anchor': 'center',
              'text-justify': 'center',
              'text-allow-overlap': false,  // Allow overlap for better visibility
              'text-ignore-placement': false,
              'symbol-placement': 'point',
              'text-max-width': 12  // Wrap long territory names
            },
            paint: {
              'text-color': '#000000',  // Black text for better readability
              'text-halo-color': '#FFFFFF',  // White halo for strong contrast
              'text-halo-width': 3,  // Larger halo for better visibility
              'text-halo-blur': 1
            }
          });
        }
        break;

      case 'electricity-price':
        // No map layers needed for electricity price tab (table only)
        break;

      case 'distribution':
        // Distribution lines: show when data is available (1-mile search radius)
        if (electricalData?.distribution_1mi) {
          const { displayFeatures: distDisplayFeatures } = limitFeaturesForDisplay(
            electricalData.distribution_1mi.features || [],
          );
          mapInstance.addSource('infra-distribution-1mi', {
            type: 'geojson',
            data: {
              type: 'FeatureCollection',
              features: distDisplayFeatures,
            },
          });

          // Line layer (≤ 1 mi) - color by hosting capacity
          mapInstance.addLayer({
            id: 'infra-distribution-1mi-line',
            type: 'line',
            source: 'infra-distribution-1mi',
            filter: ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString']]],
            paint: {
              'line-color': [
                'case',
                ['>', ['coalesce', ['get', 'hosting_capacity_kw'], 0], 0], '#00FF00', // Green for capacity > 0
                '#FF0000'  // Red for no capacity
              ],
              'line-width': [
                'interpolate', ['linear'], ['zoom'],
                8, 2, 12, 3, 16, 4
              ],
              'line-opacity': 1
            }
          });
          hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance, 'infra-distribution-1mi-line'));

          // Point layer (≤ 1 mi) - color by hosting capacity
          mapInstance.addLayer({
            id: 'infra-distribution-1mi-points',
            type: 'circle',
            source: 'infra-distribution-1mi',
            filter: ['==', '$type', 'Point'],
            paint: {
              'circle-radius': [
                'interpolate', ['linear'], ['zoom'],
                8, 4, 12, 6, 16, 8
              ],
              'circle-stroke-color': '#000000',
              'circle-stroke-width': 1,
              'circle-color': [
                'case',
                ['>', ['coalesce', ['get', 'hosting_capacity_kw'], 0], 0], '#00FF00', // Green for capacity > 0
                '#FF0000'  // Red for no capacity
              ]
            }
          });
          hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance, 'infra-distribution-1mi-points'));

          // Polygon fill layer (≤ 1 mi) - color by hosting capacity
          mapInstance.addLayer({
            id: 'infra-distribution-1mi-fill',
            type: 'fill',
            source: 'infra-distribution-1mi',
            filter: ['==', '$type', 'Polygon'],
            paint: {
              'fill-color': [
                'case',
                ['>', ['coalesce', ['get', 'hosting_capacity_kw'], 0], 0], '#00FF00', // Green for capacity > 0
                '#FF0000'  // Red for no capacity
              ],
              'fill-opacity': 0.5,
              'fill-outline-color': '#000000'
            }
          });
          hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance, 'infra-distribution-1mi-fill'));

          // Add distribution labels for lines
          mapInstance.addLayer({
            id: 'infra-distribution-1mi-line-labels',
            type: 'symbol',
            source: 'infra-distribution-1mi',
            filter: ['==', '$type', 'LineString'],
            layout: {
              'text-field': [
                'coalesce',
                ['to-string', ['get', 'feeder_id']],
                ['get', 'feeder_name'],
                ''
              ],
              'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
              'text-size': [
                'interpolate', ['linear'], ['zoom'],
                8, 9, 12, 11, 16, 13
              ],
              'text-anchor': 'center',
              'text-offset': [0, 0],
              'text-allow-overlap': false,
              'text-ignore-placement': false,
              'text-optional': true,
              'symbol-placement': 'line',
              'text-rotation-alignment': 'map'
            },
            paint: {
              'text-color': '#000000',
              'text-halo-color': '#FFFFFF',
              'text-halo-width': 2
            }
          });
          
          // Add distribution labels for points
          mapInstance.addLayer({
            id: 'infra-distribution-1mi-point-labels',
            type: 'symbol',
            source: 'infra-distribution-1mi',
            filter: ['==', '$type', 'Point'],
            layout: {
              'text-field': [
                'coalesce',
                ['to-string', ['get', 'feeder_id']],
                ['get', 'feeder_name'],
                ''
              ],
              'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
              'text-size': [
                'interpolate', ['linear'], ['zoom'],
                8, 9, 12, 11, 16, 13
              ],
              'text-anchor': 'top',
              'text-offset': [0, 1.5],
              'text-allow-overlap': false,
              'text-ignore-placement': false,
              'text-optional': true
            },
            paint: {
              'text-color': '#000000',
              'text-halo-color': '#FFFFFF',
              'text-halo-width': 2
            }
          });
   
          // Add distribution labels for polygons
          mapInstance.addLayer({
            id: 'infra-distribution-1mi-polygon-labels',
            type: 'symbol',
            source: 'infra-distribution-1mi',
            filter: ['==', '$type', 'Polygon'],
            layout: {
              'text-field': [
                'coalesce',
                ['to-string', ['get', 'feeder_id']],
                ['get', 'feeder_name'],
                ''
              ],
              'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
              'text-size': [
                'interpolate', ['linear'], ['zoom'],
                8, 9, 12, 11, 16, 13
              ],
              'text-anchor': 'center',
              'text-offset': [0, 0],
              'text-allow-overlap': false,
              'text-ignore-placement': false,
              'text-optional': true
            },
            paint: {
              'text-color': '#000000',
              'text-halo-color': '#FFFFFF',
              'text-halo-width': 2
            }
          });

          // 1-mile AOI buffer (matches backend distribution clip)
          if (aoiFeatures && aoiFeatures.length > 0) {
            mapInstance.addSource('distribution-circle-1mi', {
              type: 'geojson',
              data: oneMileAoiBufferCollection(aoiFeatures),
            });
            
            mapInstance.addLayer({
              id: 'distribution-circle-1mi-line',
              type: 'line',
              source: 'distribution-circle-1mi',
              paint: {
                // Match screenshot / legend: gold dashed 1-mi AOI buffer (#FFD700)
                'line-color': '#FFD700',
                'line-width': 2.5,
                'line-opacity': 0.8,
                'line-dasharray': [5, 5]
              }
            });
          }
        }
        break;

      case 'distribution-bess':
      case 'distribution-bess-charging':
      case 'distribution-bess-discharging': {
        // Option B: one purple layer for all BESS geometries (lines + soft-fill polygons).
        const lineColor = BESS_DISTRIBUTION_LINE_COLOR;
        const sourceId = 'infra-bess-distribution-1mi';
        if (electricalData?.bess_distribution_1mi) {
          const allFeatures = allBessDistributionFeatures(electricalData.bess_distribution_1mi);
          const bessDisplayFeatures = isJoinedBessLineSet(allFeatures)
            ? allFeatures
            : limitBessFeaturesForDisplay(allFeatures).displayFeatures;
          const filteredFc: GeoJSON.FeatureCollection = {
            type: 'FeatureCollection',
            features: bessDisplayFeatures,
          };
          for (const layerSuffix of ['-line', '-fill', '-outline'] as const) {
            const layerId = `${sourceId}${layerSuffix}`;
            if (mapInstance.getLayer(layerId)) mapInstance.removeLayer(layerId);
          }
          // Also remove legacy per-category layers if present
          for (const legacy of ['charging', 'discharging'] as const) {
            for (const layerSuffix of ['-line', '-fill'] as const) {
              const layerId = `infra-bess-distribution-1mi-${legacy}${layerSuffix}`;
              if (mapInstance.getLayer(layerId)) mapInstance.removeLayer(layerId);
            }
            if (mapInstance.getSource(`infra-bess-distribution-1mi-${legacy}`)) {
              mapInstance.removeSource(`infra-bess-distribution-1mi-${legacy}`);
            }
          }
          if (mapInstance.getSource(sourceId)) mapInstance.removeSource(sourceId);
          mapInstance.addSource(sourceId, {
            type: 'geojson',
            data: filteredFc,
          });
          mapInstance.addLayer({
            id: `${sourceId}-line`,
            type: 'line',
            source: sourceId,
            filter: ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString']]],
            paint: {
              'line-color': lineColor,
              'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2, 12, 3, 16, 4],
              'line-opacity': 1,
            },
          });
          mapInstance.addLayer({
            id: `${sourceId}-fill`,
            type: 'fill',
            source: sourceId,
            filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
            paint: {
              'fill-color': lineColor,
              'fill-opacity': BESS_DISTRIBUTION_FILL_OPACITY,
            },
          });
          mapInstance.addLayer({
            id: `${sourceId}-outline`,
            type: 'line',
            source: sourceId,
            filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
            paint: {
              'line-color': lineColor,
              'line-width': 0.8,
              'line-opacity': 0.45,
            },
          });
          // One hover for all BESS layers: Charging + Discharging + Other at the pointer.
          hoverCleanupsRef.current.push(attachBessHoverTooltip(mapInstance));
          if (aoiFeatures && aoiFeatures.length > 0) {
            const circleSourceId = 'bess-distribution-circle-1mi';
            const circleLayerId = `${circleSourceId}-line`;
            if (mapInstance.getLayer(circleLayerId)) mapInstance.removeLayer(circleLayerId);
            for (const legacy of ['charging', 'discharging'] as const) {
              const legacyCircle = `bess-distribution-circle-1mi-${legacy}-line`;
              if (mapInstance.getLayer(legacyCircle)) mapInstance.removeLayer(legacyCircle);
              if (mapInstance.getSource(`bess-distribution-circle-1mi-${legacy}`)) {
                mapInstance.removeSource(`bess-distribution-circle-1mi-${legacy}`);
              }
            }
            if (mapInstance.getSource(circleSourceId)) mapInstance.removeSource(circleSourceId);
            mapInstance.addSource(circleSourceId, {
              type: 'geojson',
              data: oneMileAoiBufferCollection(aoiFeatures),
            });
            mapInstance.addLayer({
              id: circleLayerId,
              type: 'line',
              source: circleSourceId,
              paint: {
                // Match screenshot / legend: gold dashed 1-mi AOI buffer (#FFD700)
                'line-color': '#FFD700',
                'line-width': 2.5,
                'line-opacity': 0.8,
                'line-dasharray': [5, 5],
              },
            });
          }
        }
        break;
      }

      case 'transmission':
        // Always use 5-mile radius for transmission lines (both project types)
        let allTransmissionData: any[] = [];
        
        if (electricalData?.transmission_5mi?.features) {
          allTransmissionData = electricalData.transmission_5mi.features;
        }
        
        if (allTransmissionData.length > 0) {
          mapInstance.addSource('infra-transmission-5mi', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: allTransmissionData }
          });

          // Transmission lines layer - simplified single color
          mapInstance.addLayer({
            id: 'infra-transmission-5mi-line',
            type: 'line',
            source: 'infra-transmission-5mi',
            paint: {
              'line-color': '#00FF00', // Single green color for all transmission lines
              'line-width': [
                'interpolate', ['linear'], ['zoom'],
                8, 2, 12, 3, 16, 4
              ],
              'line-opacity': 1
            }
          });
          hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance, 'infra-transmission-5mi-line'));

          // Add transmission line labels with owner_voltage format
          mapInstance.addLayer({
            id: 'infra-transmission-5mi-labels',
            type: 'symbol',
            source: 'infra-transmission-5mi',
            layout: {
              'text-field': [
                'concat',
                ['coalesce', ['get', 'owner'], ['get', 'owner_name'], 'Unknown'],
                '_',
                ['coalesce', ['get', 'voltage'], ['get', 'volt_class'], '0'],
                'kV'
              ],
              'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
              'text-size': [
                'interpolate', ['linear'], ['zoom'],
                8, 9, 12, 11, 16, 13
              ],
              'text-anchor': 'center',
              'text-offset': [0, 0],
              'text-allow-overlap': false,
              'text-ignore-placement': false,
              'text-optional': true,
              'symbol-placement': 'line',
              'text-rotation-alignment': 'map'
            },
            paint: {
              'text-color': '#000000',
              'text-halo-color': '#FFFFFF',
              'text-halo-width': 2
            }
          });

          // Add 5-mile buffer circle for transmission
          if (aoiFeatures && aoiFeatures.length > 0) {
            const aoiFC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: aoiFeatures };
            const centerPt = turf.centerOfMass(aoiFC).geometry;
            const circle5 = turf.circle(centerPt, 5, { steps: 64, units: 'miles' });
            
            mapInstance.addSource('transmission-circle-5mi', {
              type: 'geojson',
              data: { type: 'FeatureCollection', features: [circle5] }
            });
            
            mapInstance.addLayer({
              id: 'transmission-circle-5mi-line',
              type: 'line',
              source: 'transmission-circle-5mi',
              paint: {
                // Match screenshot / legend: gold dashed 5-mi buffer (#FFD700)
                'line-color': '#FFD700',
                'line-width': 2.5,
                'line-opacity': 0.8,
                'line-dasharray': [5, 5]
              }
            });
          }
        }
        break;

      case 'substations':
        if (electricalData?.substations_5mi?.features) {
          // Create buffer from AOI centroid
          if (aoiFeatures && aoiFeatures.length > 0) {
            const aoiCentroid = turf.centroid(turf.featureCollection(aoiFeatures));
            const bufferFeature = turf.buffer(aoiCentroid, 5, { units: 'miles' });
            
            if (bufferFeature) {
              // Add buffer-only source
              mapInstance.addSource('substations-buffer-source', {
                type: 'geojson',
                data: { 
                  type: 'FeatureCollection', 
                  features: [{
                    ...bufferFeature,
                    properties: {
                      ...bufferFeature.properties,
                      isBuffer: true
                    }
                  }]
                }
              });

              // Add buffer layer only
              // Match screenshot / legend: gold dashed 5-mi buffer (#FFD700)
              mapInstance.addLayer({
                id: 'substations-buffer',
                type: 'line',
                source: 'substations-buffer-source',
                paint: {
                  'line-color': '#FFD700',
                  'line-width': 2.5,
                  'line-opacity': 0.8,
                  'line-dasharray': [5, 5]
                }
              });
            }
          }
          
          mapInstance.addSource('infra-substations-5mi', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: electricalData.substations_5mi.features }
          });

          // Substations are polygons - use fill + outline layers
          mapInstance.addLayer({
            id: 'infra-substations-5mi-fill',
            type: 'fill',
            source: 'infra-substations-5mi',
            paint: {
              'fill-color': '#FFD700',
              'fill-opacity': 0.6,
              'fill-outline-color': '#000000'
            }
          });
          mapInstance.addLayer({
            id: 'infra-substations-5mi-outline',
            type: 'line',
            source: 'infra-substations-5mi',
            paint: {
              'line-color': '#000000',
              'line-width': 1.5,
              'line-opacity': 0.9
            }
          });
          // Add centroid point marker for visibility at far zooms
          mapInstance.addLayer({
            id: 'infra-substations-5mi-centroid',
            type: 'symbol',
            source: 'infra-substations-5mi',
            layout: {
              'text-field': '●',
              'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
              'text-size': [
                'interpolate', ['linear'], ['zoom'],
                5, 10,
                10, 12,
                16, 14
              ],
              'text-allow-overlap': true,
              'text-ignore-placement': true
            },
            paint: {
              'text-color': '#FFD700',
              'text-halo-color': '#000000',
              'text-halo-width': 1
            }
          });
          hoverCleanupsRef.current.push(attachHoverTooltip(mapInstance, 'infra-substations-5mi-fill'));

          // Add substation name labels (below the centroid marker)
          mapInstance.addLayer({
            id: 'infra-substations-5mi-labels',
            type: 'symbol',
            source: 'infra-substations-5mi',
            layout: {
              'text-field': ['coalesce', ['get', 'name'], ['get', 'sub_name'], 'Unnamed'],
              'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
              'text-size': [
                'interpolate', ['linear'], ['zoom'],
                8, 10, 12, 12, 16, 14
              ],
              'text-anchor': 'top',
              'text-offset': [0, 0.4],
              'text-allow-overlap': false,
              'text-ignore-placement': false
            },
            paint: {
              'text-color': '#000000',
              'text-halo-color': '#FFFFFF',
              'text-halo-width': 2
            }
          });
        }
        break;
    }
  };

  // Display environmental due diligence tab layers
  const displayEnvironmentalTabLayers = (mapInstance: any, tabId: string, data: any) => {
    switch (tabId) {
      case 'federal-wetlands':
        if (data?.federal_wetlands_analysis?.features?.length > 0) {
          const features = data.federal_wetlands_analysis.features;
          
          if (!mapInstance.getSource('federal-wetlands-source')) {
            mapInstance.addSource('federal-wetlands-source', {
              type: 'geojson',
              data: { type: 'FeatureCollection', features }
            });
          }

          if (!mapInstance.getLayer('federal-wetlands-fill')) {
            mapInstance.addLayer({
              id: 'federal-wetlands-fill',
              type: 'fill',
              source: 'federal-wetlands-source',
              paint: {
                'fill-color': [
                  'case',
                  ['==', ['get', 'wetland_type'], 'Estuarine and Marine Deepwater'], '#007C88',
                  ['==', ['get', 'wetland_type'], 'Estuarine and Marine Wetland'], '#66C2A5',
                  ['==', ['get', 'wetland_type'], 'Freshwater Emergent Wetland'], '#7FC31C',
                  ['==', ['get', 'wetland_type'], 'Freshwater Forested/Shrub Wetland'], '#008837',
                  ['==', ['get', 'wetland_type'], 'Freshwater Pond'], '#688CC0',
                  ['==', ['get', 'wetland_type'], 'Lake'], '#13007C',
                  ['==', ['get', 'wetland_type'], 'Other'], '#B28653',
                  ['==', ['get', 'wetland_type'], 'Riverine'], '#0190BF',
                  '#0066CC'  // Default federal wetlands color
                ],
                'fill-opacity': 0.8
              }
            });
            
            // Add labels for federal wetlands
            addEnvironmentalLabels(mapInstance, 'environmental-due-diligence-federal-wetlands', data);
          }
        }
        break;

      case 'state-wetlands':
        if (data?.state_wetlands_analysis?.features?.length > 0) {
          const features = data.state_wetlands_analysis.features;
          
          if (!mapInstance.getSource('state-wetlands-source')) {
            mapInstance.addSource('state-wetlands-source', {
              type: 'geojson',
              data: { type: 'FeatureCollection', features }
            });
          }

          if (!mapInstance.getLayer('state-wetlands-fill')) {
            mapInstance.addLayer({
              id: 'state-wetlands-fill',
              type: 'fill',
              source: 'state-wetlands-source',
              paint: {
                'fill-color': [
                  'case',
                  ['==', ['get', 'wetland_type'], 'Estuarine and Marine Deepwater'], '#007C88',
                  ['==', ['get', 'wetland_type'], 'Estuarine and Marine Wetland'], '#66C2A5',
                  ['==', ['get', 'wetland_type'], 'Freshwater Emergent Wetland'], '#7FC31C',
                  ['==', ['get', 'wetland_type'], 'Freshwater Forested/Shrub Wetland'], '#008837',
                  ['==', ['get', 'wetland_type'], 'Freshwater Pond'], '#688CC0',
                  ['==', ['get', 'wetland_type'], 'Lake'], '#13007C',
                  ['==', ['get', 'wetland_type'], 'Other'], '#B28653',
                  ['==', ['get', 'wetland_type'], 'Riverine'], '#0190BF',
                  '#66B2FF'  // Default state wetlands color (lighter blue)
                ],
                'fill-opacity': 0.8
              }
            });
            
            // Add labels for state wetlands
            addEnvironmentalLabels(mapInstance, 'environmental-due-diligence-state-wetlands', data);
          }
        }
        break;

      case 'wetlands':
        if (data?.wetlands_analysis?.features?.length > 0) {
          const features = data.wetlands_analysis.features;
          
          if (!mapInstance.getSource('wetlands-source')) {
            mapInstance.addSource('wetlands-source', {
              type: 'geojson',
              data: { type: 'FeatureCollection', features }
            });
          }

          if (!mapInstance.getLayer('wetlands-fill')) {
            mapInstance.addLayer({
              id: 'wetlands-fill',
              type: 'fill',
              source: 'wetlands-source',
              paint: {
                'fill-color': ['get', 'fillColor'],
                'fill-opacity': 1
              }
            });
          }
        }
        break;

      case 'fema':
        if (data?.fema_analysis?.features?.length > 0) {
          // Colour each zone by its floodland SLD rule, not the constraint map's single flood colour.
          const features = data.fema_analysis.features.map((feature: any) => ({
            ...feature,
            properties: {
              ...feature.properties,
              fillColor: floodZoneReportColor(feature.properties?.fld_zone, feature.properties?.zone_subty)
            }
          }));
          
          mapInstance.addSource('fema-source', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features }
          });

          mapInstance.addLayer({
            id: 'fema-fill',
            type: 'fill',
            source: 'fema-source',
            paint: {
              'fill-color': ['get', 'fillColor'],
              'fill-opacity': FLOOD_ZONE_FILL_OPACITY
            }
          });
          
          // Add labels for FEMA flood zones
          addEnvironmentalLabels(mapInstance, 'environmental-due-diligence-fema', data);
        }
        break;

      case 'te-species':
        const aoiCentroid = turf.centroid(turf.featureCollection(aoiFeatures));
        const bufferFeature = turf.buffer(aoiCentroid, 5, { units: 'miles' });
        
        if (data?.te_species_analysis?.critical_habitats?.length > 0) {
          const features = data.te_species_analysis.critical_habitats;
          const bufferedFeatures = features.map(() => ({
            ...turf.buffer(aoiCentroid, 5, { units: 'miles' }),
            properties: { isBuffer: true }
          }));
          const allFeatures = [...features, ...bufferedFeatures];
          
          mapInstance.addSource('te-species-source', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: allFeatures }
          });

          mapInstance.addLayer({
            id: 'te-species-buffer',
            type: 'line',
            source: 'te-species-source',
            filter: ['==', ['get', 'isBuffer'], true],
            paint: {
              'line-color': '#FFD700',
              'line-width': 3,
              'line-dasharray': [2, 2],
              'line-opacity': 0.8
            }
          });

          mapInstance.addLayer({
            id: 'te-species-fill',
            type: 'fill',
            source: 'te-species-source',
            filter: ['!=', ['get', 'isBuffer'], true],
            paint: {
              'fill-color': '#FF4444',
              'fill-opacity': 0.6,
            }
          });

          mapInstance.addLayer({
            id: 'te-species-outline',
            type: 'line',
            source: 'te-species-source',
            filter: ['!=', ['get', 'isBuffer'], true],
            paint: { 'line-color': '#AA0000', 'line-width': 2 }
          });
        } else if (bufferFeature) {
          mapInstance.addSource('te-species-source', {
            type: 'geojson',
            data: { 
              type: 'FeatureCollection', 
              features: [{
                ...bufferFeature,
                properties: { isBuffer: true }
              }]
            }
          });

          mapInstance.addLayer({
            id: 'te-species-buffer',
            type: 'line',
            source: 'te-species-source',
            paint: {
              'line-color': '#FFD700',
              'line-width': 3,
              'line-dasharray': [2, 2],
              'line-opacity': 0.8
            }
          });
        }
        break;

      case 'archaeological':
        const archaeologicalCentroid = turf.centroid(turf.featureCollection(aoiFeatures));
        const archaeologicalBuffer = turf.buffer(archaeologicalCentroid, 2, { units: 'miles' });
        
        if (data?.archaeological_analysis?.site_features?.length > 0) {
          // Features are available - show both features and buffer
          const features = data.archaeological_analysis.site_features;
          const bufferedFeatures = features.map(() => ({
            ...turf.buffer(archaeologicalCentroid, 2, { units: 'miles' }),
            properties: { isBuffer: true }
          }));
          const allFeatures = [...features, ...bufferedFeatures];
          
          mapInstance.addSource('archaeological-source', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: allFeatures }
          });

          mapInstance.addLayer({
            id: 'archaeological-buffer',
            type: 'line',
            source: 'archaeological-source',
            filter: ['==', ['get', 'isBuffer'], true],
            paint: {
              'line-color': '#FFD700',
              'line-width': 3,
              'line-dasharray': [2, 2],
              'line-opacity': 0.8
            }
          });

          mapInstance.addLayer({
            id: 'archaeological-fill',
            type: 'fill',
            source: 'archaeological-source',
            filter: ['all', ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false], ['!=', ['get', 'isBuffer'], true]],
            paint: {
              // State sites in the state map's red, national ones orange (as in the two screenshots).
              'fill-color': ['case', ['==', ['get', 'constraintType'], 'state_historic_site'], '#E53935', '#FF8C00'],
              'fill-opacity': 0.6
            }
          });

          mapInstance.addLayer({
            id: 'archaeological-outline',
            type: 'line',
            source: 'archaeological-source',
            filter: ['all', ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false], ['!=', ['get', 'isBuffer'], true]],
            paint: {
              'line-color': ['case', ['==', ['get', 'constraintType'], 'state_historic_site'], '#E53935', '#FF8C00'],
              'line-width': 2
            }
          });

          mapInstance.addLayer({
            id: 'archaeological-points',
            type: 'circle',
            source: 'archaeological-source',
            filter: ['all', ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false], ['!=', ['get', 'isBuffer'], true]],
            paint: {
              'circle-color': ['case', ['==', ['get', 'constraintType'], 'state_historic_site'], '#E53935', '#FF8C00'],
              'circle-radius': 8,
              'circle-stroke-color': ['case', ['==', ['get', 'constraintType'], 'state_historic_site'], '#E53935', '#FF8C00'],
              'circle-stroke-width': 2,
              'circle-opacity': 0.8,
              'circle-stroke-opacity': 1
            }
          });
        } else if (archaeologicalBuffer) {
          // No features available - show only buffer
          mapInstance.addSource('archaeological-source', {
            type: 'geojson',
            data: { 
              type: 'FeatureCollection', 
              features: [{
                ...archaeologicalBuffer,
                properties: { isBuffer: true }
              }]
            }
          });

          mapInstance.addLayer({
            id: 'archaeological-buffer',
            type: 'line',
            source: 'archaeological-source',
            paint: {
              'line-color': '#FFD700',
              'line-width': 3,
              'line-dasharray': [2, 2],
              'line-opacity': 0.8
            }
          });
        }
        break;

      case 'conservation':
        const conservationCentroid = turf.centroid(turf.featureCollection(aoiFeatures));
        const conservationBuffer = turf.buffer(conservationCentroid, 2, { units: 'miles' });
        
        if (data?.conservation_analysis?.conservation_features?.length > 0) {
          // Features are available - show both features and buffer
          const features = data.conservation_analysis.conservation_features;
          const bufferedFeatures = features.map(() => ({
            ...turf.buffer(conservationCentroid, 2, { units: 'miles' }),
            properties: { isBuffer: true }
          }));
          const allFeatures = [...features, ...bufferedFeatures];
          
          mapInstance.addSource('conservation-source', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: allFeatures }
          });

          mapInstance.addLayer({
            id: 'conservation-buffer',
            type: 'line',
            source: 'conservation-source',
            filter: ['==', ['get', 'isBuffer'], true],
            paint: {
              'line-color': '#FFD700',
              'line-width': 3,
              'line-dasharray': [2, 2],
              'line-opacity': 0.8
            }
          });

          mapInstance.addLayer({
            id: 'conservation-fill',
            type: 'fill',
            source: 'conservation-source',
            filter: ['all', ['==', ['geometry-type'], 'Polygon'], ['!=', ['get', 'isBuffer'], true]],
            paint: {
              'fill-color': '#4A90E2',
              'fill-opacity': 0.6
            }
          });

          mapInstance.addLayer({
            id: 'conservation-outline',
            type: 'line',
            source: 'conservation-source',
            filter: ['all', ['==', ['geometry-type'], 'Polygon'], ['!=', ['get', 'isBuffer'], true]],
            paint: {
              'line-color': '#2E5BB8',
              'line-width': 2
            }
          });

          mapInstance.addLayer({
            id: 'conservation-points',
            type: 'circle',
            source: 'conservation-source',
            filter: ['all', ['==', ['geometry-type'], 'Point'], ['!=', ['get', 'isBuffer'], true]],
            paint: {
              'circle-color': '#4A90E2',
              'circle-radius': 8,
              'circle-stroke-color': '#2E5BB8',
              'circle-stroke-width': 2,
              'circle-opacity': 0.8,
              'circle-stroke-opacity': 1
            }
          });
        } else if (conservationBuffer) {
          // No features available - show only buffer
          mapInstance.addSource('conservation-source', {
            type: 'geojson',
            data: { 
              type: 'FeatureCollection', 
              features: [{
                ...conservationBuffer,
                properties: { isBuffer: true }
              }]
            }
          });

          mapInstance.addLayer({
            id: 'conservation-buffer',
            type: 'line',
            source: 'conservation-source',
            paint: {
              'line-color': '#FFD700',
              'line-width': 3,
              'line-dasharray': [2, 2],
              'line-opacity': 0.8
            }
          });
        }
        break;

      case 'state-species':
      case 'mining':
      case 'oil-gas-wells':
      case 'water-wells': {
        // DDR dataset tabs: search radius plus features colored by dataset.
        const tab = datasetTabById(tabId);
        if (!tab) break;
        const bufferMiles = data?.[tab.block]?.datasets?.[0]?.buffer_miles ?? tab.defaultBufferMiles;
        const datasetCentroid = turf.centerOfMass(turf.featureCollection(aoiFeatures));
        const datasetBuffer = {
          ...turf.buffer(datasetCentroid, bufferMiles, { units: 'miles' }),
          properties: { isBuffer: true },
        };
        const colorMatch: any[] = ['match', ['get', 'constraintType']];
        Object.entries(tab.colors).forEach(([constraint, { color }]) => colorMatch.push(constraint, color));
        colorMatch.push('#9E9E9E');

        mapInstance.addSource('env-dataset-source', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [...datasetTabFeatures(data, tab), datasetBuffer] },
        });
        mapInstance.addLayer({
          id: 'env-dataset-buffer',
          type: 'line',
          source: 'env-dataset-source',
          filter: ['==', ['get', 'isBuffer'], true],
          paint: { 'line-color': '#FFD700', 'line-width': 3, 'line-dasharray': [2, 2], 'line-opacity': 0.8 },
        });
        mapInstance.addLayer({
          id: 'env-dataset-fill',
          type: 'fill',
          source: 'env-dataset-source',
          filter: ['all', ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false], ['!=', ['get', 'isBuffer'], true]],
          paint: { 'fill-color': colorMatch, 'fill-opacity': 0.45 },
        });
        mapInstance.addLayer({
          id: 'env-dataset-outline',
          type: 'line',
          source: 'env-dataset-source',
          filter: ['all', ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false], ['!=', ['get', 'isBuffer'], true]],
          paint: { 'line-color': colorMatch, 'line-width': 2 },
        });
        // Dark halo under the white ring keeps points readable on satellite imagery.
        mapInstance.addLayer({
          id: 'env-dataset-points-halo',
          type: 'circle',
          source: 'env-dataset-source',
          filter: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false],
          paint: { 'circle-color': '#1A1A1A', 'circle-radius': 10, 'circle-opacity': 0.9 },
        });
        mapInstance.addLayer({
          id: 'env-dataset-points',
          type: 'circle',
          source: 'env-dataset-source',
          filter: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false],
          paint: { 'circle-color': colorMatch, 'circle-radius': 7.5, 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1.5 },
        });
        break;
      }

      case 'land-cover':
        if (data?.land_cover_analysis?.features?.length > 0) {
          const features = data.land_cover_analysis.features;
          mapInstance.addSource('land-cover-source', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features }
          });
          mapInstance.addLayer({
            id: 'land-cover-fill',
            type: 'fill',
            source: 'land-cover-source',
            paint: {
              'fill-color': ['coalesce', ['get', 'fillColor'], '#808080'],
              'fill-opacity': ['coalesce', ['get', 'fillOpacity'], 0.85]
            }
          });
        }
        break;
    }
  };

  // Display soil survey tab layers
  const displaySoilTabLayers = (mapInstance: any, tabId: string, data: any) => {
    if (!data?.geojson?.features) return;

    const features = data.geojson.features;
    
    switch (tabId) {
      case 'soil-analysis':
        mapInstance.addSource('soil-source', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features }
        });

        mapInstance.addLayer({
          id: 'soil-fill',
          type: 'fill',
          source: 'soil-source',
          paint: {
            'fill-color': '#FFA500',
            'fill-opacity': 0.0
          }
        });

        mapInstance.addLayer({
          id: 'soil-outline',
          type: 'line',
          source: 'soil-source',
          paint: {
            'line-color': '#FFA500',
            'line-width': 2
          }
        });

        mapInstance.addLayer({
          id: 'soil-labels',
          type: 'symbol',
          source: 'soil-source',
          layout: {
            'text-field': ['get', 'musym'],
            'text-size': 14,
            'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
            'text-offset': [0, 0.6],
            'text-anchor': 'top',
            'text-allow-overlap': true
          },
          paint: {
            'text-color': '#000000',
            'text-halo-color': '#ffffff',
            'text-halo-width': 1.5
          }
        });
        break;

      case 'corrosivity':
      case 'ph':
      case 'hydric':
      case 'kfactor':
      case 'flooding':
      case 'hydrologic_group':
      case 'water_table':
      case 'bedrock_depth':
      case 'farmland_classification':
        const processedFeatures = features.map((feature: any) => ({
          ...feature,
          properties: {
            ...feature.properties,
            fillColor: getSoilColor(feature, tabId),
            fillOpacity: 0.5,
            strokeColor: '#000000',
            strokeWidth: 1
          }
        }));

        mapInstance.addSource('soil-source', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: processedFeatures }
        });

        mapInstance.addLayer({
          id: 'soil-fill',
          type: 'fill',
          source: 'soil-source',
          paint: {
            'fill-color': ['get', 'fillColor'],
            'fill-opacity': ['get', 'fillOpacity']
          }
        });

        mapInstance.addLayer({
          id: 'soil-outline',
          type: 'line',
          source: 'soil-source',
          paint: {
            'line-color': ['get', 'strokeColor'],
            'line-width': ['get', 'strokeWidth']
          }
        });

        mapInstance.addLayer({
          id: 'soil-labels',
          type: 'symbol',
          source: 'soil-source',
          layout: {
            'text-field': ['get', 'musym'],
            'text-size': 14,
            'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
            'text-offset': [0, 0.6],
            'text-anchor': 'top',
            'text-allow-overlap': true
          },
          paint: {
            'text-color': '#000000',
            'text-halo-color': '#ffffff',
            'text-halo-width': 1.5
          }
        });
        break;
    }
  };

  // Display financial incentives tab layers
  const displayFinancialIncentivesTabLayers = (mapInstance: any, tabId: string, data: any) => {
    if (!data) return;

    switch (tabId) {
      case 'low-income':
        // Use split payload if available; fallback to legacy single collection
        const lowIncomeFC = data.lowIncome?.features || data.features || [];
        if (lowIncomeFC.length > 0) {
          // Color mapping for low-income layers
          const lowIncomeColorMap: Record<string, string> = {
            "Additional Selection Criteria  Geographic Option 2  Persistent Poverty County": "#814b94", // deep lavender
            "Additional Selection Criteria  Geographic Option 1  CEJST Energy": "#d3c3dd", // light lavender
            "Category_1_Eligibility_from_20240901_through": "#84b69a", // sage green
          };
          
          // Process features with color assignments
          const processedFeatures = lowIncomeFC
            .filter((feature: any) => feature?.properties?.layer_name in lowIncomeColorMap)
            .map((feature: any) => ({
            ...feature,
            properties: {
              ...feature.properties,
              fillColor: lowIncomeColorMap[feature.properties.layer_name] || "#CCCCCC",
              fillOpacity: 0.7,
              strokeColor: "#000000",
              strokeWidth: 1
            }
          }));

          if (processedFeatures.length > 0) {
          mapInstance.addSource('financial-incentives-source', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: processedFeatures }
          });
          
          mapInstance.addLayer({
            id: 'financial-incentives-fill',
            type: 'fill',
            source: 'financial-incentives-source',
            paint: {
              'fill-color': ['get', 'fillColor'],
              'fill-opacity': ['get', 'fillOpacity']
            }
          });
          
          mapInstance.addLayer({
            id: 'financial-incentives-outline',
            type: 'line',
            source: 'financial-incentives-source',
            paint: {
              'line-color': ['get', 'strokeColor'],
              'line-width': ['get', 'strokeWidth']
            }
          });
          }
        }
        break;

      case 'energy-community':
        // Use split payload if available; fallback to legacy single collection
        const ecFC = data.energyCommunity?.features || data.features || [];
        if (ecFC.length > 0) {
          const processedFeatures = ecFC.map((feature: any) => ({
            ...feature,
            properties: {
              ...feature.properties,
              fillColor: energyCommunityFillColor(
                feature.properties?.symbology || feature.properties?.status,
                feature.properties?.fillColor,
              ),
              fillOpacity: feature.properties?.fillOpacity ?? 0.7,
              strokeColor: feature.properties?.strokeColor || "#000000",
              strokeWidth: feature.properties?.strokeWidth ?? 1,
            },
          }));
          
          mapInstance.addSource('financial-incentives-source', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: processedFeatures }
          });
          
          mapInstance.addLayer({
            id: 'financial-incentives-fill',
            type: 'fill',
            source: 'financial-incentives-source',
            paint: {
              'fill-color': ['get', 'fillColor'],
              'fill-opacity': ['get', 'fillOpacity']
            }
          });
          
          mapInstance.addLayer({
            id: 'financial-incentives-outline',
            type: 'line',
            source: 'financial-incentives-source',
            paint: {
              'line-color': ['get', 'strokeColor'],
              'line-width': ['get', 'strokeWidth']
            }
          });
        }
        break;

      case 'opportunity-zones':
        // Use split payload if available; fallback to legacy single collection
        const ozFC = data.opportunityZones?.features || data.features || [];
        if (ozFC.length > 0) {
          // Process features with opportunity zones styling
          const processedFeatures = ozFC.map((feature: any) => ({
            ...feature,
            properties: {
              ...feature.properties,
              fillColor: feature.properties?.fillColor || "#6DE1D2",
              fillOpacity: feature.properties?.fillOpacity ?? 0.6,
              strokeColor: feature.properties?.strokeColor || "#000000",
              strokeWidth: feature.properties?.strokeWidth ?? 2,
            },
          }));
          
          mapInstance.addSource('financial-incentives-source', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: processedFeatures }
          });
          
          mapInstance.addLayer({
            id: 'financial-incentives-fill',
            type: 'fill',
            source: 'financial-incentives-source',
            paint: {
              'fill-color': ['get', 'fillColor'],
              'fill-opacity': ['get', 'fillOpacity']
            }
          });
          
          mapInstance.addLayer({
            id: 'financial-incentives-outline',
            type: 'line',
            source: 'financial-incentives-source',
            paint: {
              'line-color': ['get', 'strokeColor'],
              'line-width': ['get', 'strokeWidth']
            }
          });
        }
        break;
    }
  };

  // Main effect to handle section and tab changes
  useEffect(() => {
    const mapInstance = mapRef.current?.getMapInstance();
    if (!mapInstance || !aoiFeatures?.length) {
      return;
    }
    if (!isStyleReady(mapInstance)) {
      // Style not parsed yet: run again once it is, for whichever section is active by then.
      const rerun = () => setStyleReadyTick((tick) => tick + 1);
      mapInstance.once('style.load', rerun);
      return () => mapInstance.off('style.load', rerun);
    }

    // Convert section ID format (e.g., "electrical" from "electrical")
    // Special mapping for sections that don't follow the hyphen-to-underscore pattern
    const sectionIdMap: Record<string, string> = {
      'nearby-water-body': 'waterbodies',
      'fiber-optics': 'fiber_optics',
    };
    const sectionId = sectionIdMap[activeSection] || activeSection.replace(/-/g, '_');
    
    const sectionChanged = activeSection !== previousSectionRef.current;
    previousSectionRef.current = activeSection;

    if (sectionId === 'county_sentiment_analysis') {
      if (sectionChanged) {
        clearAllLayers(mapInstance);
      }

      const countySectionData = reportSections[sectionId];
      if (countySectionData?.data) {
        try {
          applyCountySentimentAOIFill(mapInstance, currentTab, countySectionData);
        } catch (err) {
          console.warn('Failed applying county sentiment AOI fill:', err);
        }
      }
      return;
    }

    if (addedPopupHoverRef.current?.map !== mapInstance) {
      addedPopupHoverRef.current?.cleanup();
      addedPopupHoverRef.current = { map: mapInstance, cleanup: attachQueryHoverTooltip(mapInstance, ADDED_POPUP_LAYERS) };
    }

    // Check if this is a tabbed section and we have a current tab
    const sectionConfig = SECTION_CONFIGS.find(config => config.id === sectionId);
    if (sectionConfig?.sectionType === 'tabbed-screenshots') {
      // For tabbed sections, validate the current tab against the section's tabs.
      const sectionData = reportSections[sectionId];
      const tabs = sectionConfig.tabs || [];
      const isTab = (id?: string) => !!id && tabs.some(t => t.id === id);
      // On a section switch the shared tab still belongs to the previous section.
      const remembered = lastTabBySectionRef.current[sectionId];
      const tabIdToUse = !sectionChanged && isTab(currentTab)
        ? currentTab
        : (isTab(remembered) ? remembered : (tabs[0]?.id ?? ''));
      lastTabBySectionRef.current[sectionId] = tabIdToUse;

      if (sectionChanged) {
        clearAllLayers(mapInstance);
      }
      if (sectionData?.data && tabIdToUse) {
        displayTabLayers(mapInstance, sectionId, tabIdToUse, sectionData.data);
      }
    } else {
      // For non-tabbed sections: always call displaySectionLayers which handles
      // both clearing old layers and adding new ones (if data is available)
      displaySectionLayers(mapInstance, sectionId);
    }
    
    // Always restore AOI color when switching sections (except for land ownership)
    if (sectionId !== 'land_ownership_details') {
      setTimeout(() => {
        restoreAOIColor(mapInstance);
      }, 100);
    }
  }, [activeSection, currentTab, mapRef, aoiFeatures, reportSections, styleReadyTick]);

  useEffect(() => () => {
    addedPopupHoverRef.current?.cleanup();
    addedPopupHoverRef.current = null;
  }, []);

  // Highlight the selected parcel on the live land-ownership map. Updates paint
  // in place (no refit) so navigating parcels in the UI emphasizes that parcel.
  const applyParcelHighlight = (mapInstance: any, parcelNumber: number | null) => {
    if (!isStyleReady(mapInstance)) return;
    const hasFill = !!mapInstance.getLayer?.('parcel-boundaries-fill');
    const hasLine = !!mapInstance.getLayer?.('parcel-boundaries-line');
    if (!hasFill && !hasLine) return;

    const HL = '#E11D48';
    if (parcelNumber == null) {
      // Reset to default orange styling (matches sectionConfigs).
      if (hasFill) {
        mapInstance.setPaintProperty('parcel-boundaries-fill', 'fill-color', '#FF8C00');
        mapInstance.setPaintProperty('parcel-boundaries-fill', 'fill-opacity', 0.2);
      }
      if (hasLine) {
        mapInstance.setPaintProperty('parcel-boundaries-line', 'line-color', '#FF8C00');
        mapInstance.setPaintProperty('parcel-boundaries-line', 'line-width', 3);
        mapInstance.setPaintProperty('parcel-boundaries-line', 'line-opacity', 0.8);
      }
      return;
    }

    const isTarget = ['==', ['get', 'parcel_number'], parcelNumber];
    if (hasFill) {
      mapInstance.setPaintProperty('parcel-boundaries-fill', 'fill-color', ['case', isTarget, HL, '#FF8C00']);
      mapInstance.setPaintProperty('parcel-boundaries-fill', 'fill-opacity', ['case', isTarget, 0.4, 0.1]);
    }
    if (hasLine) {
      mapInstance.setPaintProperty('parcel-boundaries-line', 'line-color', ['case', isTarget, HL, '#FF8C00']);
      mapInstance.setPaintProperty('parcel-boundaries-line', 'line-width', ['case', isTarget, 5, 1.5]);
      mapInstance.setPaintProperty('parcel-boundaries-line', 'line-opacity', ['case', isTarget, 1, 0.45]);
    }
  };

  // React to parcel selection changes (runs after the main effect adds the layers).
  useEffect(() => {
    const mapInstance = mapRef.current?.getMapInstance();
    if (!mapInstance) return;
    const sectionIdMap: Record<string, string> = {
      'nearby-water-body': 'waterbodies',
      'fiber-optics': 'fiber_optics',
    };
    const sectionId = sectionIdMap[activeSection] || activeSection.replace(/-/g, '_');
    if (sectionId !== 'land_ownership_details') return;
    applyParcelHighlight(mapInstance, selectedParcelNumber);
  }, [selectedParcelNumber, activeSection, mapRef, reportSections, aoiFeatures]);

  // Return functions for external use
  return {
    displaySectionLayers: (sectionId: string) => {
      const mapInstance = mapRef.current?.getMapInstance();
      if (mapInstance) {
        displaySectionLayers(mapInstance, sectionId);
      }
    },
    displayTabLayers: (sectionId: string, tabId: string) => {
      const mapInstance = mapRef.current?.getMapInstance();
      if (mapInstance) {
        const sectionData = reportSections[sectionId];
        if (sectionData?.data) {
          displayTabLayers(mapInstance, sectionId, tabId, sectionData.data);
        }
      }
    },
    clearAllLayers: () => {
      const mapInstance = mapRef.current?.getMapInstance();
      if (mapInstance) {
        clearAllLayers(mapInstance);
        fitMapToAOI(mapInstance, aoiFeatures);
      }
    },
    restoreAOIColor: () => {
      const mapInstance = mapRef.current?.getMapInstance();
      if (mapInstance) {
        restoreAOIColor(mapInstance);
      }
    }
  };
}; 