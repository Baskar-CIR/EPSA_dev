import { useState, useEffect } from 'react';
import { LandPlot, X, MapPinHouse, Waves, Bird, Zap, Mountain, Map, Factory, Trees, Flame, Wifi, HandCoins, Server, Sun, Turtle, BatteryCharging, Database, Pickaxe, Gem, Droplet, Wind } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Slider } from "@/components/ui/slider";
import { LayerItem } from './LayerItem';
import { LayerInfoContent } from './LayerInfoContent';
import { useLayerManager } from './hooks/useLayerManager';
import { MyLayersPanel } from './MyLayersPanel';
import {Radio,Tv,TowerControl,AlertTriangle,Cable,} from "lucide-react";
import { FLOOD_ZONE_LEGEND } from '@/constants/floodZoneStyles';

interface LayerPanelProps {
  isOpen: boolean;
  onClose: () => void;
  map: mapboxgl.Map | null;
  layerStates?: any;
  handleLayerToggle?: (layerName: any) => void;
  projectId?: string;
}

export const LayerPanel = ({ isOpen, onClose, map, layerStates: propLayerStates, handleLayerToggle: propHandleLayerToggle, projectId }: LayerPanelProps) => {
  // Pack groups start collapsed: opened, the three together are a very long list.
  // Searching still forces them open, so filtering reaches every nested layer.
  const [showExplorerPack, setShowExplorerPack] = useState(false);
  const [showInfrastructurePack, setShowInfrastructurePack] = useState(false);
  const [showMarketIntelligencePack, setShowMarketIntelligencePack] = useState(false);
  const [showAdministrativeBoundariesSublist, setShowAdministrativeBoundariesSublist] = useState(false);
  const [showWetlandSublist, setShowWetlandSublist] = useState(false);
  const [showTerrainSublist, setShowTerrainSublist] = useState(false);
  const [showElectricalSublist, setShowElectricalSublist] = useState(false);
  const [showDistributionLinesSublist, setShowDistributionLinesSublist] = useState(false);
  const [showPowerPlantsSublist, setShowPowerPlantsSublist] = useState(false);
  const [showInfrastructureSublist, setShowInfrastructureSublist] = useState(false);
  const [showFccFaaSublist, setShowFccFaaSublist] = useState(false);
  const [showSentimentAnalysisSublist, setShowSentimentAnalysisSublist] = useState(false);
  const [showNetworkConnectivitySublist, setShowNetworkConnectivitySublist] = useState(false);
  const [showDataCentreSublist, setShowDataCentreSublist] = useState(false);
  const [globalOpacity, setGlobalOpacity] = useState(100);
  // Deprecated: EC sublist removed in favor of a single layer
  const [showLowIncomeCommunitySublist, setShowLowIncomeCommunitySublist] = useState(false);
  const [layerSearchQuery, setLayerSearchQuery] = useState("");

  // Use prop layer manager if provided, otherwise fallback to local hook
  const localLayerManager = useLayerManager(map);
  const layerStates = propLayerStates || localLayerManager.layerStates;
  const handleLayerToggle = propHandleLayerToggle || localLayerManager.handleLayerToggle;

  // Effect to update all layer opacities when global opacity changes
  useEffect(() => {
    if (!map || !map.getLayer) return;

    const opacityValue = globalOpacity / 100;

    // List of all possible layer IDs that might have opacity
    const layerIds = [
      'parcels-fill', 'parcels-line', 'parcels-label',
      'wetland-layer',
      'stateWetland-layer',
      'water-bodies-layer',
      'flood-layer',
      'us-earthquake-hazard-layer',
      'Energy_Community-data-layer',
      'nced-layer',
      'archaeological-places-layer',
      'final-critical-habitat-layer',
      'proposed-critical-habitat-layer',
      'tree-canopy-cover-layer',
      'land-cover-layer',
      'hillshade-layer',
      'contours-layer',
      'slope-map-layer',
      'power-substation', 'power-plant', 'power-line',
      'transmission-lines-layer',
      'oil-and-gas-wells-layer',
      'retail-territories-layer',
      'authority-having-jurisdiction-layer',
      'soilData-layer',
      'states-layer',
      'counties-layer',
      'naturalGasPipelines-layer',
      'opportunity-zones-data-layer',
      'national-risk-index-layer',
      'sentiment-analysis-layer',
      'state-wetland-coverage-layer'
    ];

    try {
      layerIds.forEach(layerId => {
        if (map.getLayer && map.getLayer(layerId)) {
          const layer = map.getLayer(layerId);
          if (layer) {
            if (layer.type === 'raster') {
              map.setPaintProperty(layerId, 'raster-opacity', opacityValue);
            } else if (layer.type === 'fill') {
              map.setPaintProperty(layerId, 'fill-opacity', opacityValue * 0.3); // Maintain relative opacity
            } else if (layer.type === 'line') {
              map.setPaintProperty(layerId, 'line-opacity', opacityValue);
            } else if (layer.type === 'symbol') {
              if (map.getPaintProperty(layerId, 'icon-opacity') !== undefined) {
                map.setPaintProperty(layerId, 'icon-opacity', opacityValue);
              }
              if (map.getPaintProperty(layerId, 'text-opacity') !== undefined) {
                map.setPaintProperty(layerId, 'text-opacity', opacityValue);
              }
            }
          }
        }
      });
    } catch (error) {
      console.error('Error updating layer opacities:', error);
    }
  }, [map, globalOpacity]);

  if (!map || !map.getLayer) {
    return null;
  }

  const mapInstance = map as mapboxgl.Map;
  const query = layerSearchQuery.trim().toLowerCase();
  const isSearching = query.length > 0;
  const labelMatches = (label: string) => label.toLowerCase().includes(query);

  return (
    <div
      className={`
        bg-background/70 backdrop-blur-md border-white/10
        fixed top-16 right-14 z-40
        w-[280px]
        rounded-lg
        shadow-lg
        border border-white/10
        transition-transform duration-200 ease-out
        ${isOpen ? 'translate-x-0' : 'translate-x-[360px]'}
      `}
    >
      {/* Header */}
      <div className="flex justify-between items-center px-4 py-2.5">
        <h2 className="text-sm">Layers</h2>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Opacity</span>
          <div className="w-16">
            <Slider
              value={[globalOpacity]}
              onValueChange={(value) => setGlobalOpacity(value[0])}
              max={100}
              min={0}
              step={1}
              className="w-full"
            />
          </div>
          <span className="text-xs text-muted-foreground w-8">{globalOpacity}%</span>
          <button
            onClick={onClose}
            className="transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
      <hr className="border-white/10" />

      {/* Tabs */}
      <Tabs defaultValue="map" className="w-full">
        <TabsList className="w-full justify-center bg-background/10 backdrop-blur-md border-white/10 rounded-lg">
          <TabsTrigger value="map" className="flex-1">Map Layers</TabsTrigger>
          <TabsTrigger value="myLayer" className="flex-1">My Layers</TabsTrigger>
        </TabsList>

        <TabsContent value="myLayer" className="mt-2">
          <MyLayersPanel map={mapInstance} projectId={projectId} />
        </TabsContent>

        <TabsContent value="map" className="mt-1">
          {/* Keep header visually identical but outside the scrollable viewport */}
          <div className="px-2 pt-1 pb-0">
            {/* Layer search input (no filtering yet) */}
            <div className="px-1 pb-1">
              <Input
                value={layerSearchQuery}
                onChange={(e) => setLayerSearchQuery(e.target.value)}
                placeholder="Search layers..."
                className="h-8 text-sm"
              />
            </div>
          </div>
          <ScrollArea className="h-[calc(60vh-40px)]">
            <div className="p-2 space-y-1">
              <ul className="w-full space-y-1">
              {(!isSearching || labelMatches("States")) && (
                  <LayerItem
                    icon={<Map className="w-4 h-4" />}
                    label="States"
                    tooltipText="State boundaries from US Census via ArcGIS FeatureServer."
                    popoverContent={
                        <LayerInfoContent
                          title="State Areas Layer Info"
                          legendItems={[
                            { color: '#D97706', label: 'State Boundary', isStroke: true, strokeWidth: 3 },
                          ]} 
                          dataSource="US Census"
                        />
                      }
                    checked={layerStates.states}
                    onCheckedChange={() => handleLayerToggle('states')}
                  />)}
              {(!isSearching || labelMatches("Counties")) && (
                  <LayerItem
                    icon={<Map className="w-4 h-4" />}
                    label="Counties"
                    tooltipText="County boundaries from US Census via ArcGIS FeatureServer."
                    popoverContent={
                      <LayerInfoContent
                          title="County Areas Layer Info"
                          legendItems={[
                            { color: '#0097b2', label: 'County Boundary', isStroke: true, strokeWidth: 3 }
                          ]} 
                          dataSource="US Census"
                        />
                    }
                    checked={layerStates.counties}
                    onCheckedChange={() => handleLayerToggle('counties')}
                  />)}

              {(!isSearching || labelMatches("Parcels")) && (
              <LayerItem
                icon={<MapPinHouse className="w-4 h-4" />}
                label="Parcels"
                tooltipText="Note: Parcel data is only visible when zoomed in closer than zoom level 13."
                popoverContent={
                  <LayerInfoContent
                    title="Parcel Layer Info"
                    legendItems={[
                      { color: '#FF8C00', label: 'Parcel Boundary' }
                    ]}
                    dataSource="Note: This layer requires zooming in closer than zoom level 13 to view the data."
                  />
                }
                checked={layerStates.parcels}
                onCheckedChange={() => handleLayerToggle('parcels')}
              />)}
              {!isSearching && (
              <LayerItem
                icon={<LandPlot className="w-4 h-4" />}
                label="Explorer"
                tooltipText="Boundaries, environment, terrain and soil - the Explorer pack."
                variant="pack"
                popoverContent={
                  <LayerInfoContent
                    title="Explorer Pack"
                    legendItems={[]}
                    dataSource="22 layers - Boundaries, environment, terrain and soil."
                  />
                }
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowExplorerPack(v => !v)}
                chevronRotated={showExplorerPack}
                hideCheckbox
              />
              )}

              {(showExplorerPack || isSearching) && (
                <ul className="ml-2 mb-2 space-y-1">
              {!isSearching && (
              <LayerItem
                icon={<Map className="w-4 h-4" />}
                label="Administrative Areas"
                tooltipText="Administrative areas including state and county borders."
                popoverContent={
                  <LayerInfoContent
                    title="Administrative Areas Layer Info"
                    legendItems={[
                      { color: '#D97706', label: 'State Boundary', isStroke: true, strokeWidth: 3 },
                      { color: '#0097b2', label: 'County Boundary', isStroke: true, strokeWidth: 3 },
                       { color: '#ffe6b3', label: 'School Districts', isStroke: true, strokeWidth: 3, dasharray: '10 6 1 6', strokeLinecap: 'round' }
                    ]} 
                    dataSource="US Census"
                  />
                }
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowAdministrativeBoundariesSublist(v => !v)}
                chevronRotated={showAdministrativeBoundariesSublist}
                hideCheckbox
              />
              )}

              {(showAdministrativeBoundariesSublist || isSearching) && (
                <ul className="ml-8 mb-2 space-y-1">
                  
                  
                  {(!isSearching || labelMatches("School Districts")) && (
                  <LayerItem
                  icon={null}
                  label="School Districts"
                  tooltipText="School districts are geographic entities and single purpose governmental units that operate schools and provide public educational services at the local level."
                  popoverContent={
                        <LayerInfoContent
                          title="Schools District Boundary Layer Info"
                        legendItems={[
                          { color: '#ffe6b3', label: 'School Districts', isStroke: true, strokeWidth: 3, dasharray: '10 6 1 6', strokeLinecap: 'round' }
                        ]}
                        dataSource="Education Demographic And Geographic Estimates (EDGE)"
                      />
                    }
                    checked={layerStates.schoolDistrict}
                    onCheckedChange={() => handleLayerToggle('schoolDistrict')}
                  />)}
                  {(!isSearching || labelMatches("Authority Having Jurisdiction")) && (
                  <LayerItem
                    icon={null}
                    label="Authority Having Jurisdiction"
                    tooltipText="Displays areas where the local authority has jurisdiction to approve projects."
                    popoverContent={
                      <LayerInfoContent
                        title="Authority Having Jurisdiction"
                        legendItems={[{ color: '#e6464b', label: 'AHJ-City/Township/Borough', isStroke: true, strokeWidth: 3 }]}
                        dataSource="US Census Data"
                      />
                    }
                    checked={layerStates.authorityHavingJurisdiction}
                    onCheckedChange={() => handleLayerToggle('authorityHavingJurisdiction')}
                  />)}
                </ul>
              )}

              {!isSearching && (
              <LayerItem
                icon={<Waves className="w-4 h-4" />}
                label="Wetlands"
                tooltipText="Wetlands data from USGS showing different types of wetland areas including freshwater, forested, and shrub/scrub wetlands."
                popoverContent={"Visit subsection for more details."}
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowWetlandSublist(v => !v)}
                chevronRotated={showWetlandSublist}
                hideCheckbox
              />
              )}

              {(showWetlandSublist || isSearching) && (
                <ul className="ml-8 mb-2 space-y-1">
                  {(!isSearching || labelMatches("Federal  Wetland") || labelMatches("Federal Wetland")) && (
                  <LayerItem
                    icon={null}
                    label="Federal  Wetland"
                    tooltipText=" Federal Wetlands Data (NWI) showing various wetland types."
                    popoverContent={
                        <LayerInfoContent
                        title="Wetlands Layer Info"
                        legendItems={[
                          { color: '#007C88', label: 'Estuarine and Marine Deepwater' },
                          { color: '#66C2A5', label: 'Estuarine and Marine Wetland' },
                          { color: '#7FC31C', label: 'Freshwater Emergent Wetland' },
                          { color: '#008837', label: 'Freshwater Forested/Shrub Wetland' },
                          { color: '#688CC0', label: 'Freshwater Pond' },
                          { color: '#13007C', label: 'Lake' },
                          { color: '#B28653', label: 'Other' },
                          { color: '#0190BF', label: 'Riverine' }
                        ]}
                        dataSource="National Wetlands Inventory & State Wetland Data"
                      />
                    }
                    checked={layerStates.wetland}
                    onCheckedChange={() => handleLayerToggle('wetland')}
                  />)}
                  {(!isSearching || labelMatches("State Wetland")) && (
                  <LayerItem
                    icon={null}
                    label="State Wetland"
                    tooltipText="State Wetlands Data showing various wetland types."
                    popoverContent={ <LayerInfoContent
                        title="State Wetlands Layer Info"
                        legendItems={[
                          { color: '#9ecae1', label: 'Pond' },
                          { color: '#08519c', label: 'Lake' },
                          { color: '#636363', label: 'River / Riverine' },
                          { color: '#6baed6', label: 'Estuarine / Marine' },
                          { color: '#31a354', label: 'Freshwater' },
                          { color: '#bdbdbd', label: 'Other' },
                        ]}
                        dataSource="State Wetlands Inventory & State Wetland Data"
                      />
                    }
                    checked={layerStates.stateWetland}
                    onCheckedChange={() => handleLayerToggle('stateWetland')}
                  />)}
                  {(!isSearching || labelMatches("State Wetland Coverage")) && (
                  <LayerItem
                    icon={null}
                    label="State Wetland Coverage"
                    tooltipText="Coverage of wetland areas within a state."
                    popoverContent={
                      <LayerInfoContent
                        title="State Wetland Coverage Layer Info"
                        legendItems={[{ color: '#33A1E0', label: 'State Wetland Coverage' }]}
                        dataSource="State Wetland Coverage"
                      />
                    }
                    checked={layerStates.stateWetlandCoverage}
                    onCheckedChange={() => handleLayerToggle('stateWetlandCoverage')}
                  />)}
                  {(!isSearching || labelMatches("Water Bodies")) && (
                  <LayerItem
                    icon={null}
                    label="Water Bodies"
                    tooltipText="Water bodies data showing lakes, rivers, and other water features."
                    popoverContent={
                      <LayerInfoContent
                        title="Water Bodies Layer Info"
                        legendItems={[{ color: '#008FBF', label: 'Water Bodies' }]}
                        dataSource="EPSA"
                      />
                    }
                    checked={layerStates.waterBodies}
                    onCheckedChange={() => handleLayerToggle('waterBodies')}
                  />)}
                </ul>
              )}

              {(!isSearching || labelMatches("Flood Hazard Zones")) && (
              <LayerItem
                icon={<Waves className="w-4 h-4 rotate-180" />}
                label="Flood Hazard Zones"
                tooltipText="FEMA National Flood Hazard Layer (NFHL) showing flood risk zones and boundaries."
                popoverContent={
                  <LayerInfoContent
                    title="Flood Hazard Zones Info"
                    legendItems={FLOOD_ZONE_LEGEND}
                    dataSource="FEMA National Flood Hazard Layer (NFHL)"
                  />
                }
                checked={layerStates.flood}
                onCheckedChange={() => handleLayerToggle('flood')}
              />)}

              {(!isSearching || labelMatches("Conservation Easement")) && (
              <LayerItem
                icon={<LandPlot className="w-4 h-4" />}
                label="Conservation Easement"
                tooltipText="National Conservation Easement Database (NCED) showing conservation easements and protected areas."
                popoverContent={
                  <LayerInfoContent
                    title="NCED Layer Info"
                    legendItems={[
                      { color: '#0070FF', label: 'Conservation Easement' },
                    ]}
                    dataSource="National Conservation Easement Database (NCED)"
                  />
                }
                checked={layerStates.nced}
                onCheckedChange={() => handleLayerToggle('nced')}
              />)}

              {(!isSearching || labelMatches("Archaeological Places")) && (
              <LayerItem
                icon={<LandPlot className="w-4 h-4" />}
                label="Archaeological Places"
                tooltipText="National Register of Historic Places showing historic properties and landmarks."
                popoverContent={
                  <LayerInfoContent
                    title="Archaeological Places Layer Info"
                    legendItems={[
                      { color: '#0000FF', label: 'Listed in National Historic Landmark (NHL)' },
                      { color: '#FFD600', label: 'Listed in National Record of Historic Places (NRHP)' },
                      { color: '#FF0000', label: 'Removed from National Record of Historic Places (NRHP)' },



                    ]}
                    dataSource="National Register of Historic Places (NRHP)"
                  />
                }
                checked={layerStates.archaeologicalPlaces}
                onCheckedChange={() => handleLayerToggle('archaeologicalPlaces')}
              />)}

              {(!isSearching || labelMatches("Critical Habitat")) && (
              <LayerItem
                icon={<Bird className="w-4 h-4" />}
                label="Critical Habitat"
                tooltipText="U.S. Fish and Wildlife Service Critical Habitat areas for threatened and endangered species."
                popoverContent={
                  <LayerInfoContent
                    title="Critical Habitat Layer Info"
                    legendItems={[
                      { color: '#A80000', label: 'Final Critical Habitat' },
                      { color: '#E600A9', label: 'Proposed Critical Habitat' }
                    ]}
                    dataSource="U.S. Fish and Wildlife Service Critical Habitat Database"
                  />
                }
                checked={layerStates.criticalHabitat}
                onCheckedChange={() => handleLayerToggle('criticalHabitat')}
              />)}

              {(!isSearching || labelMatches("Protected Species")) && (
              <LayerItem
                icon={<Turtle className="w-4 h-4" />}
                label="Protected Species"
                tooltipText="U.S. Protected Species areas for protected species."
                popoverContent={
                  <LayerInfoContent
                    title="Protected Species Layer Info"
                    legendItems={[
                      { color: '#0070FF', label: 'Candidate' },
                      { color: '#FF0000', label: 'Endangered' },
                      { color: '#8000FF', label: 'Experimental Population, Non Essential' },
                      { color: '#FF6666', label: 'Proposed Endangered' },
                      { color: '#FFD966', label: 'Proposed Threatened' },
                      { color: '#FFA500', label: 'Threatened' },
                    ]}
                    dataSource="U.S. Fish and Wildlife Service Protected Species Database"
                  />
                }
                checked={layerStates.ipac}
                onCheckedChange={() => handleLayerToggle('ipac')}
              />)}

              {(!isSearching || labelMatches("State Endangered Species")) && (
              <LayerItem
                icon={<Bird className="w-4 h-4" />}
                label="State Endangered Species"
                tooltipText="State-listed threatened and endangered species occurrences and habitat. Visible from zoom 6."
                popoverContent={
                  <LayerInfoContent
                    title="State Endangered Species"
                    legendItems={[
                      { image: '/icon/dataset/us_s_critical_hab_threatened_species/1.svg', label: 'State-Listed Species (point)' },
                      { color: '#AB47BC', label: 'State-Listed Habitat (area)' }
                    ]}
                    dataSource="State natural heritage programs"
                  />
                }
                checked={layerStates.stateEndangeredSpecies}
                onCheckedChange={() => handleLayerToggle('stateEndangeredSpecies')}
              />)}

              {(!isSearching || labelMatches("Tree Canopy Cover")) && (
              <LayerItem
                icon={<Trees className="w-4 h-4" />}
                label="Tree Canopy Cover"
                tooltipText="USDA Forest Service Tree Canopy Cover data showing percent tree canopy coverage across the United States."
                popoverContent={
                  <LayerInfoContent
                    title="Tree Canopy Cover Layer Info"
                    legendItems={[
                      { color: '#004225', label: '80-100% Canopy Cover' },
                      { color: '#006837', label: '60-80% Canopy Cover' },
                      { color: '#31a354', label: '40-60% Canopy Cover' },
                      { color: '#78c679', label: '20-40% Canopy Cover' },
                      { color: '#c2e699', label: '1-20% Canopy Cover' }
                    ]}
                    dataSource="USDA Forest Service - Science TCC CONUS v2021-4"
                  />
                }
                checked={layerStates.treeCanopyCover}
                onCheckedChange={() => handleLayerToggle('treeCanopyCover')}
              />)}

              {(!isSearching || labelMatches("Land Cover")) && (
              <LayerItem
                icon={<LandPlot className="w-4 h-4" />}
                label="Land Cover"
                tooltipText="Annual NLCD land cover classification showing water, developed, forest, shrub, grassland, crop and wetland classes."
                popoverContent={
                  <LayerInfoContent
                    title="Land Cover Layer Info"
                    legendItems={[
                      { color: '#466B9F', label: 'Open Water' },
                      { color: '#D1DEF8', label: 'Perennial Ice/Snow' },
                      { color: '#DEC5C5', label: 'Developed, Open Space' },
                      { color: '#D99282', label: 'Developed, Low Intensity' },
                      { color: '#EB0000', label: 'Developed, Medium Intensity' },
                      { color: '#AB0000', label: 'Developed, High Intensity' },
                      { color: '#B3AC9F', label: 'Barren Land' },
                      { color: '#68AB5F', label: 'Deciduous Forest' },
                      { color: '#1C5F2C', label: 'Evergreen Forest' },
                      { color: '#B5C58F', label: 'Mixed Forest' },
                      { color: '#CCB879', label: 'Shrub/Scrub' },
                      { color: '#DFDFC2', label: 'Grassland/Herbaceous' },
                      { color: '#DCD939', label: 'Pasture/Hay' },
                      { color: '#AB6C28', label: 'Cultivated Crops' },
                      { color: '#B8D9EB', label: 'Woody Wetlands' },
                      { color: '#6C9FB8', label: 'Emergent Herbaceous Wetlands' }
                    ]}
                    dataSource="USGS Annual NLCD Land Cover 2025 (CU C1V2)"
                  />
                }
                checked={layerStates.landCover}
                onCheckedChange={() => handleLayerToggle('landCover')}
              />)}

              {!isSearching && (
              <LayerItem
                icon={<Mountain className="w-4 h-4" />}
                label="Terrain & Elevation"
                tooltipText="Elevation data from USGS 3DEP showing terrain shading."
                popoverContent={
                  <LayerInfoContent
                    title="Terrain & Elevation Layer Info"
                    legendItems={[
                      { color: '#B4B4B4', label: 'USGS Hillshade' },
                      { color: '#000000', label: 'USGS Contours' },
                      { color: '#FFA500', label: 'USGS Slope' }
                    ]}
                    dataSource="USGS 3DEP"
                  />
                }
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowTerrainSublist(v => !v)}
                chevronRotated={showTerrainSublist}
                hideCheckbox
              />
              )}
              {(showTerrainSublist || isSearching) && (
                <ul className="ml-8 mb-2 space-y-1">
                  {(!isSearching || labelMatches("USGS Hillshade")) && (
                  <LayerItem
                    icon={null}
                    label="USGS Hillshade"
                    tooltipText="Hillshade imagery from USGS 3DEP showing terrain shading."
                    popoverContent={null}
                    checked={layerStates.hillshade}
                    hideInfoBtn
                    onCheckedChange={() => handleLayerToggle('hillshade')}
                  />)}
                  {(!isSearching || labelMatches("USGS Contours")) && (
                  <LayerItem
                    icon={null}
                    label="USGS Contours"
                    tooltipText="Contours from USGS 3DEP showing elevation lines."
                    popoverContent={null}
                    checked={layerStates.contours}
                    hideInfoBtn
                    onCheckedChange={() => handleLayerToggle('contours')}
                  />)}
                  {(!isSearching || labelMatches("USGS Slope")) && (
                  <LayerItem
                    icon={null}
                    label="USGS Slope"
                    tooltipText="Slope map from USGS 3DEP showing terrain slope characteristics."
                    popoverContent={null}
                    checked={layerStates.slopeMap}
                    hideInfoBtn
                    onCheckedChange={() => handleLayerToggle('slopeMap')}
                  />)}
                  {(!isSearching || labelMatches("USGS Topography")) && (
                  <LayerItem
                    icon={null}
                    label="USGS Topography"
                    tooltipText="Topographic map from USGS National Map showing contours and elevation data."
                    popoverContent={null}
                    checked={layerStates.usgsTopo}
                    hideInfoBtn
                    onCheckedChange={() => handleLayerToggle('usgsTopo')}
                  />)}
                </ul>
              )}
{(!isSearching || labelMatches("OpenInfraMap")) && (
                  <LayerItem
                    icon={null}
                    label="OpenInfraMap"
                    tooltipText="Power infrastructure data from OpenInfraMap showing power lines and substations."
                    popoverContent={ 
                      <LayerInfoContent
                        title="OpenInfraMap Layer"
                        legendItems={[
                          { color: '#1E90FF', label: '< 10 kV' },
                          { color: '#00FF00', label: '≥ 10 kV' },
                          { color: '#32CD32', label: '≥ 25 kV' },
                          { color: '#FFD700', label: '≥ 52 kV' },
                          { color: '#FFA500', label: '≥ 132 kV' },
                          { color: '#FF0000', label: '≥ 220 kV' },
                          { color: '#FF00FF', label: '≥ 310 kV' },
                          { color: '#00FFFF', label: '≥ 550 kV' }
                        ]}
                      dataSource="OpenInfraMap & EIA"
                      />
                    }
                    checked={layerStates.openInfraMap}
                    onCheckedChange={() => handleLayerToggle('openInfraMap')}
                  />)}
              {(!isSearching || labelMatches("Soil Data")) && (
              <LayerItem
                icon={<LandPlot className="w-4 h-4" />}
                label="Soil Data"
                tooltipText="Soil data"
                popoverContent={
                  <LayerInfoContent
                    title="Soil Data Layer Info"
                    legendItems={[
                      { color: '#FFA500', label: 'Soil Data' }
                    ]}
                    dataSource="EPSA Soil Database"
                  />
                }
                checked={layerStates.soilData}
                onCheckedChange={() => handleLayerToggle('soilData')}
              />)}
                </ul>
              )}

              {!isSearching && (
              <LayerItem
                icon={<Zap className="w-4 h-4" />}
                label="Infrastructure"
                tooltipText="The grid, generation and obstructions - the Infrastructure pack."
                variant="pack"
                popoverContent={
                  <LayerInfoContent
                    title="Infrastructure Pack"
                    legendItems={[]}
                    dataSource="30 layers - The grid, generation, wells, mines and obstructions."
                  />
                }
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowInfrastructurePack(v => !v)}
                chevronRotated={showInfrastructurePack}
                hideCheckbox
              />
              )}

              {(showInfrastructurePack || isSearching) && (
                <ul className="ml-2 mb-2 space-y-1">

              {!isSearching && (
              <LayerItem
                icon={<Zap className="w-4 h-4" />}
                label="Electrical Data"
                tooltipText="Electrical infrastructure data including power lines and substations."
                popoverContent={"Visit sub sections for more information"
                  // <LayerInfoContent
                  //   title="OpenInfraMap Layer"
                  //   legendItems={[
                  //     { color: '#1E90FF', label: '< 10 kV' },
                  //     { color: '#00FF00', label: '≥ 10 kV' },
                  //     { color: '#32CD32', label: '≥ 25 kV' },
                  //     { color: '#FFD700', label: '≥ 52 kV' },
                  //     { color: '#FFA500', label: '≥ 132 kV' },
                  //     { color: '#FF0000', label: '≥ 220 kV' },
                  //     { color: '#FF00FF', label: '≥ 310 kV' },
                  //     { color: '#00FFFF', label: '≥ 550 kV' }
                  //   ]}
                  //   dataSource="OpenInfraMap & EIA"
                  // />
                }
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowElectricalSublist(v => !v)}
                chevronRotated={showElectricalSublist}
                hideCheckbox
              />
              )}

              {(showElectricalSublist || isSearching) && (
                <ul className="ml-8 mb-2 space-y-1">
                  
                  {(!isSearching || labelMatches("Transmission Lines")) && (
                  <LayerItem
                    icon={null}
                    label="Transmission Lines"
                    tooltipText="High-voltage transmission lines data from EIA."
                    popoverContent={
                      <LayerInfoContent
                          title="Transmission Lines Layer"
                          legendItems={[
                            { color: '#1E90FF', label: '< 10 kV' },
                            { color: '#00FF00', label: '≥ 10 kV' },
                            { color: '#32CD32', label: '≥ 20 kV' },
                            { color: '#FFD700', label: '≥ 50 kV' },
                            { color: '#FFA500', label: '≥ 100 kV' },
                            { color: '#FF0000', label: '≥ 200 kV' },
                            { color: '#FF00FF', label: '≥ 300 kV' },
                            { color: '#00FFFF', label: '≥ 500 kV' }
                          ]}
                        dataSource="Transmission Lines from EIA"
                        />
                      }
                    checked={layerStates.transmissionLines}
                    onCheckedChange={() => handleLayerToggle('transmissionLines')}
                  />)}
                  {(!isSearching
                    || labelMatches('Distribution Lines')
                    || labelMatches('SOLAR')
                    || labelMatches('BESS')
                    || labelMatches('Charging')
                    || labelMatches('Discharging')) && (
                  <LayerItem
                    icon={null}
                    label="Distribution Lines"
                    tooltipText="Solar hosting-capacity distribution lines and BESS distribution lines."
                    popoverContent="Expand for Solar (hosting capacity) and BESS."
                    checked={false}
                    onCheckedChange={() => {}}
                    showChevron
                    onChevronClick={() => setShowDistributionLinesSublist(v => !v)}
                    chevronRotated={showDistributionLinesSublist}
                    hideCheckbox
                  />)}
                  {(showDistributionLinesSublist || isSearching) && (
                <ul className="ml-8 mb-2 space-y-1">
                  {(!isSearching || labelMatches('Distribution Lines') || labelMatches('SOLAR')) && (
                  <LayerItem
                    icon={null}
                    label="SOLAR"
                    tooltipText="Electric distribution lines with hosting capacity for solar interconnection."
                    popoverContent={
                      <LayerInfoContent
                        title="Distribution Lines — Solar"
                        legendItems={[
                          { color: '#00FF00', label: 'Hosting Capacity > 0 kW' },
                          { color: '#FF0000', label: 'Hosting Capacity <= 0 kW' },
                        ]}
                        dataSource="Distribution Lines from EIA"
                      />
                    }
                    checked={layerStates.distributionLines}
                    onCheckedChange={() => handleLayerToggle('distributionLines')}
                  />)}
                  {(!isSearching
                    || labelMatches('BESS')
                    || labelMatches('Charging')
                    || labelMatches('Discharging')) && (
                  <LayerItem
                    icon={null}
                    label="BESS"
                    tooltipText="BESS distribution lines and network areas (single purple style). Zoom to level 12 or closer. Click overlapping segments to cycle with ◀ ▶."
                    popoverContent={
                      <LayerInfoContent
                        title="Distribution Lines — BESS"
                        legendItems={[
                          { color: '#7C3AED', label: 'BESS (lines and areas)' },
                        ]}
                        dataSource="EPSA"
                      />
                    }
                    checked={layerStates.bessDistributionLine}
                    onCheckedChange={() => handleLayerToggle('bessDistributionLine')}
                  />)}
                </ul>
                  )}
                  {(!isSearching || labelMatches("Substations")) && (
                  <LayerItem
                    icon={null}
                    label="Substations"
                    tooltipText="USDA Substation data."
                    popoverContent={
                      <LayerInfoContent
                        title="Substations Layer"
                        legendItems={[
                          { color: '#B01514', label: 'Substation' }
                        ]}
                        dataSource="Substations from EIA"
                      />
                    }
                    checked={layerStates.substations}
                    onCheckedChange={() => handleLayerToggle('substations')}
                  />)}                 
                  {(!isSearching || labelMatches("Distribution Network Coverage")) && (
                  <LayerItem
                    icon={null}
                    label="Distribution Network Coverage"
                    tooltipText="Shows the distribution network coverage of the United States available through EPSA"
                    popoverContent={
                      <LayerInfoContent
                        title="Distribution Network Coverage Layer"
                        legendItems={[
                          { color: '#cd5f98', label: 'Distribution Network Coverage' }
                        ]}
                        dataSource="EPSA"
                      />
                    }
                    checked={layerStates.distributionNetworkCoverage}
                    onCheckedChange={() => handleLayerToggle('distributionNetworkCoverage')}
                  />)}
                  {(!isSearching || labelMatches("Retail Service Territories")) && (
                  <LayerItem
                    icon={null}
                    label="Retail Service Territories"
                    tooltipText="Areas serviced by electric power utilities responsible for the retail sale of electric power to local customers."
                    popoverContent={
                       <LayerInfoContent
                        title="Retail Service Territories Layer"
                        legendItems={[
                          { color: '#c7b8eb', label: 'Retail Service Territories' }
                        ]}
                        dataSource="U.S. Energy Information Administration (EIA)"
                      />
                    }
                    checked={layerStates.retailServiceTerritories}
                    onCheckedChange={() => handleLayerToggle('retailServiceTerritories')}
                  />)}
                  {(!isSearching || labelMatches("Independent System Operator")) && (
                  <LayerItem
                    icon={null}
                    label="Independent System Operator"
                    tooltipText="Areas serviced by Independent System Operators (ISOs) that manage the electricity grid."
                    popoverContent={
                       <LayerInfoContent
                        title="Independent System Operator Layer"
                        legendItems={[
                          { color: '#1565C0', label: 'Independent System Operator' }
                        ]}
                        dataSource="Homeland Infrastructure Foundation-Level Data (HIFLD)"
                      />
                    }
                    checked={layerStates.isoOperator}
                    onCheckedChange={() => handleLayerToggle('isoOperator')}
                  />)}

                </ul>
              )}

              {!isSearching && (
              <LayerItem
                icon={<Factory className="w-4 h-4" />}
                label="Power Plants"
                tooltipText="Power generation facilities including renewable and traditional energy sources."
                popoverContent={
                  <LayerInfoContent
                    title="Power Plants Layer Info"
                    legendItems={[
                      { image: '/icon/power plants/biomass.png', label: 'Biomass' },
                      { image: '/icon/power plants/natural gas.png', label: 'Natural Gas' },
                      { image: '/icon/power plants/hydroelectric.png', label: 'Hydroelectric' },
                      { image: '/icon/power plants/solar.png', label: 'Solar' },
                      { image: '/icon/power plants/battery storage.png', label: 'Battery Storage' },
                      { image: '/icon/power plants/petroleum.png', label: 'Petroleum' },
                      { image: '/icon/power plants/nuclear.png', label: 'Nuclear' },
                      { image: '/icon/power plants/coal.png', label: 'Coal' },
                      { image: '/icon/power plants/wind.png', label: 'Wind' },
                      { image: '/icon/power plants/wind turbine.png', label: 'Wind Turbine' },
                      { image: '/icon/power plants/other.png', label: 'Other' }
                    ]}
                    dataSource="EIA"
                  />
                }
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowPowerPlantsSublist(v => !v)}
                chevronRotated={showPowerPlantsSublist}
                hideCheckbox
              />
              )}

                             {(showPowerPlantsSublist || isSearching) && (
                 <ul className="ml-8 mb-2 space-y-1">
                   {(!isSearching || labelMatches("All")) && (
                   <LayerItem
                     icon={null}
                     label="All"
                     tooltipText="Toggle all power plant types on/off"
                     popoverContent={null}
                     checked={
                       layerStates.biomass && layerStates.naturalGas && layerStates.hydroelectric && 
                       layerStates.solar && layerStates.batteryStorage && layerStates.petroleum && 
                       layerStates.nuclear && layerStates.coal && 
                       layerStates.wind && layerStates.windTurbine && 
                       layerStates.otherPower
                     }
                     hideInfoBtn
                     onCheckedChange={() => {
                       const allOn = layerStates.biomass && layerStates.naturalGas && layerStates.hydroelectric && 
                         layerStates.solar && layerStates.batteryStorage && layerStates.petroleum && 
                         layerStates.nuclear && layerStates.coal && 
                         layerStates.wind && layerStates.windTurbine && 
                         layerStates.otherPower;
                       if (allOn) {
                         if (layerStates.biomass) handleLayerToggle('biomass');
                         if (layerStates.naturalGas) handleLayerToggle('naturalGas');
                         if (layerStates.hydroelectric) handleLayerToggle('hydroelectric');
                         if (layerStates.solar) handleLayerToggle('solar');
                         if (layerStates.batteryStorage) handleLayerToggle('batteryStorage');
                         if (layerStates.petroleum) handleLayerToggle('petroleum');
                         if (layerStates.nuclear) handleLayerToggle('nuclear');
                         if (layerStates.coal) handleLayerToggle('coal');
                         if (layerStates.wind) handleLayerToggle('wind');
                         if (layerStates.windTurbine) handleLayerToggle('windTurbine');
                         if (layerStates.otherPower) handleLayerToggle('otherPower');
                       } else {
                         if (!layerStates.biomass) handleLayerToggle('biomass');
                         if (!layerStates.naturalGas) handleLayerToggle('naturalGas');
                         if (!layerStates.hydroelectric) handleLayerToggle('hydroelectric');
                         if (!layerStates.solar) handleLayerToggle('solar');
                         if (!layerStates.batteryStorage) handleLayerToggle('batteryStorage');
                         if (!layerStates.petroleum) handleLayerToggle('petroleum');
                         if (!layerStates.nuclear) handleLayerToggle('nuclear');
                         if (!layerStates.coal) handleLayerToggle('coal');
                         if (!layerStates.wind) handleLayerToggle('wind');
                         if (!layerStates.windTurbine) handleLayerToggle('windTurbine');
                         if (!layerStates.otherPower) handleLayerToggle('otherPower');
                       }
                     }}
                   />)}
                   {(!isSearching || labelMatches("Biomass")) && (
                   <LayerItem
                     icon={null}
                     label="Biomass"
                     tooltipText="Biomass power generation facilities."
                     popoverContent={null}
                     checked={layerStates.biomass}
                     hideInfoBtn
                     onCheckedChange={() => handleLayerToggle('biomass')}
                   />)}
                   {(!isSearching || labelMatches("Natural Gas")) && (
                   <LayerItem
                     icon={null}
                     label="Natural Gas"
                     tooltipText="Natural gas power generation facilities."
                     popoverContent={null}
                     checked={layerStates.naturalGas}
                     hideInfoBtn
                     onCheckedChange={() => handleLayerToggle('naturalGas')}
                   />)}
                   {(!isSearching || labelMatches("Hydroelectric")) && (
                   <LayerItem
                     icon={null}
                     label="Hydroelectric"
                     tooltipText="Hydroelectric power generation facilities."
                     popoverContent={null}
                     checked={layerStates.hydroelectric}
                     hideInfoBtn
                     onCheckedChange={() => handleLayerToggle('hydroelectric')}
                   />)}
                   {(!isSearching || labelMatches("Solar")) && (
                   <LayerItem
                     icon={null}
                     label="Solar"
                     tooltipText="Solar power generation facilities."
                     popoverContent={null}
                     checked={layerStates.solar}
                     hideInfoBtn
                     onCheckedChange={() => handleLayerToggle('solar')}
                   />)}
                   {(!isSearching || labelMatches("Battery Storage")) && (
                   <LayerItem
                     icon={null}
                     label="Battery Storage"
                     tooltipText="Battery storage facilities for grid energy storage."
                     popoverContent={null}
                     checked={layerStates.batteryStorage}
                     hideInfoBtn
                     onCheckedChange={() => handleLayerToggle('batteryStorage')}
                   />)}
                   {(!isSearching || labelMatches("Petroleum")) && (
                   <LayerItem
                     icon={null}
                     label="Petroleum"
                     tooltipText="Petroleum-based power generation facilities."
                     popoverContent={null}
                     checked={layerStates.petroleum}
                     hideInfoBtn
                     onCheckedChange={() => handleLayerToggle('petroleum')}
                   />)}
                   {(!isSearching || labelMatches("Nuclear")) && (
                   <LayerItem
                     icon={null}
                     label="Nuclear"
                     tooltipText="Nuclear power generation facilities."
                     popoverContent={null}
                     checked={layerStates.nuclear}
                     hideInfoBtn
                     onCheckedChange={() => handleLayerToggle('nuclear')}
                   />)}
                  {(!isSearching || labelMatches("Coal")) && (
                   <LayerItem
                     icon={null}
                     label="Coal"
                     tooltipText="Coal-fired power generation facilities."
                     popoverContent={null}
                     checked={layerStates.coal}
                     hideInfoBtn
                     onCheckedChange={() => handleLayerToggle('coal')}
                   />)}
                  {(!isSearching || labelMatches("Wind")) && (
                   <LayerItem
                     icon={null}
                     label="Wind"
                     tooltipText="Wind power generation facilities."
                     popoverContent={null}
                     checked={layerStates.wind}
                     hideInfoBtn
                     onCheckedChange={() => handleLayerToggle('wind')}
                   />)}
                   {(!isSearching || labelMatches("Wind Turbine")) && (
                   <LayerItem
                     icon={null}
                     label="Wind Turbine"
                     tooltipText="Individual wind turbine installations."
                     popoverContent={null}
                     checked={layerStates.windTurbine}
                     hideInfoBtn
                     onCheckedChange={() => handleLayerToggle('windTurbine')}
                   />)}
                   {(!isSearching || labelMatches("Other")) && (
                   <LayerItem
                     icon={null}
                     label="Other"
                     tooltipText="Other types of power generation facilities."
                     popoverContent={null}
                     checked={layerStates.otherPower}
                     hideInfoBtn
                     onCheckedChange={() => handleLayerToggle('otherPower')}
                   />)}
                 </ul>
               )}

              {(!isSearching || labelMatches("SEIA Data")) && (
                <LayerItem
                  icon={<Sun className="w-4 h-4" />}
                  label="SEIA Data"
                  tooltipText="Solar Energy Industries Association (SEIA) data showing solar energy installations and projects."
                  popoverContent={
                    <LayerInfoContent
                      title="SEIA Data Layer"
                      legendItems={[
                        { color: '#FF6B35', label: 'SEIA Data Feature' }
                      ]}
                      dataSource="SEIA Data from EPSA"
                    />
                  }
                  checked={layerStates.seiaData}
                  onCheckedChange={() => handleLayerToggle('seiaData')}
                />)}

               {/* Standalone Oil & Gas Wells layer after Power Plants */}
               {(!isSearching || labelMatches("Oil & Gas Wells")) && (
               <LayerItem
                 icon={<Flame className="w-4 h-4" />}
                 label="Oil & Gas Wells"
                 tooltipText="Locations of oil and gas wells. Click to see details."
                 popoverContent={
                   <LayerInfoContent
                     title="Oil & Gas Wells"
                     legendItems={[{ image: '/icon/oilwell_icon.webp', label: 'Well' }]}
                     dataSource="EPSA Database"
                   />
                 }
                 checked={layerStates.oilAndGasWells}
                 onCheckedChange={() => handleLayerToggle('oilAndGasWells')}
               />)}

               {(!isSearching || labelMatches("Mines")) && (
               <LayerItem
                 icon={<Pickaxe className="w-4 h-4" />}
                 label="Mines"
                 tooltipText="Mine locations by operating status. Visible from zoom 7."
                 popoverContent={
                   <LayerInfoContent
                     title="Mines"
                     legendItems={[
                       { image: '/icon/dataset/us_s_mining/1.svg', label: 'Active Mine' },
                       { image: '/icon/dataset/us_s_mining/2.svg', label: 'Inactive / Idle Mine' },
                       { image: '/icon/dataset/us_s_mining/3.svg', label: 'Closed / Abandoned / Reclaimed Mine' },
                       { image: '/icon/dataset/us_s_mining/4.svg', label: 'Mine (status not reported)' }
                     ]}
                     dataSource="State mining agencies"
                   />
                 }
                 checked={layerStates.mines}
                 onCheckedChange={() => handleLayerToggle('mines')}
               />)}

               {(!isSearching || labelMatches("Mineral Resources")) && (
               <LayerItem
                 icon={<Gem className="w-4 h-4" />}
                 label="Mineral Resources"
                 tooltipText="USGS Mineral Resources Data System sites by development status. Visible from zoom 7."
                 popoverContent={
                   <LayerInfoContent
                     title="Mineral Resources"
                     legendItems={[
                       { image: '/icon/dataset/us_f_mineral_resource/1.svg', label: 'Producer' },
                       { image: '/icon/dataset/us_f_mineral_resource/2.svg', label: 'Past Producer' },
                       { image: '/icon/dataset/us_f_mineral_resource/3.svg', label: 'Prospect' },
                       { image: '/icon/dataset/us_f_mineral_resource/4.svg', label: 'Occurrence' },
                       { image: '/icon/dataset/us_f_mineral_resource/5.svg', label: 'Processing Plant' },
                       { image: '/icon/dataset/us_f_mineral_resource/6.svg', label: 'Unknown' }
                     ]}
                     dataSource="USGS Mineral Resources Data System (MRDS)"
                   />
                 }
                 checked={layerStates.mineralResources}
                 onCheckedChange={() => handleLayerToggle('mineralResources')}
               />)}

               {(!isSearching || labelMatches("Water Wells")) && (
               <LayerItem
                 icon={<Droplet className="w-4 h-4" />}
                 label="Water Wells"
                 tooltipText="Groundwater wells and springs. Visible from zoom 9."
                 popoverContent={
                   <LayerInfoContent
                     title="Water Wells"
                     legendItems={[
                       { image: '/icon/dataset/us_f_waterwells/1.svg', label: 'Spring' },
                       { image: '/icon/dataset/us_f_waterwells/2.svg', label: 'Well - Unconfined Aquifer' },
                       { image: '/icon/dataset/us_f_waterwells/3.svg', label: 'Well - Confined Aquifer' },
                       { image: '/icon/dataset/us_f_waterwells/4.svg', label: 'Well - Aquifer Type Not Recorded' }
                     ]}
                     dataSource="State water well databases"
                   />
                 }
                 checked={layerStates.waterWells}
                 onCheckedChange={() => handleLayerToggle('waterWells')}
               />)}

               {/* Standalone Brownfield layer  */}
              {(!isSearching || labelMatches("Brownfields")) && (
              <LayerItem
                icon={<Factory className="w-4 h-4" />}
                label='Brownfields'
                tooltipText='Brownfield sites'
                popoverContent={
                  <LayerInfoContent
                    title="Brownfields Layer Info"
                    legendItems={[{ image: '/icon/brownfield.png', label: 'Brownfields Sites' },{ color: '#5E3023', label: 'Brownfields Clusters' }]
                    
                  }
                    dataSource="EPSA Brownfield Database"
                  />
                }
                checked={layerStates.brownfields}
                onCheckedChange={() => handleLayerToggle('brownfields')}
              />)}

              {!isSearching && (
              <LayerItem
                icon={<MapPinHouse className="w-4 h-4" />}
                label="Infrastructure"
                tooltipText="Infrastructure and utility layers including natural gas pipelines."
                popoverContent={
                  <LayerInfoContent
                    title="Infrastructure Layer Info"
                    legendItems={[
                      { color: '#004B8C', label: 'Interstate' },
                      { color: '#5FABED', label: 'Intrastate' }
                    ]} 
                    dataSource="EIA / Pipeline and Hazardous Materials Safety Administration"
                  />
                }
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowInfrastructureSublist(v => !v)}
                chevronRotated={showInfrastructureSublist}
                hideCheckbox
              />
              )}

              {(showInfrastructureSublist || isSearching) && (
                <ul className="ml-8 mb-2 space-y-1">
                  {(!isSearching || labelMatches("Natural Gas Interstate and Intrastate Pipelines")) && (
                  <LayerItem
                    icon={null}
                    label="Natural Gas Interstate and Intrastate Pipelines"
                    tooltipText="Combined interstate & intrastate natural gas pipelines."
                    popoverContent={null}
                    checked={layerStates.naturalGasPipelines}
                    onCheckedChange={() => handleLayerToggle('naturalGasPipelines')}
                    hideInfoBtn
                  />)}
                </ul>
              )}

              {!isSearching && (
                <LayerItem
                  icon={<TowerControl className="w-4 h-4" />}
                  label="FCC & FAA"
                  tooltipText="FCC and FAA layers including broadcast stations, towers, and aviation obstacles."
                  popoverContent={
                    <LayerInfoContent
                      title="FCC & FAA Layer Info"
                      legendItems={[
                        { color: '#7A42F4', label: 'AM Stations' },
                        { color: '#42f5b3', label: 'FM Stations' },
                        { color: '#FF0000', label: 'TV Stations' },
                        { color: '#FF7F00', label: 'ASR Towers' },
                        { image: '/icon/Triangle.png', label: 'FAA Obstacles' }
                      ]}
                      dataSource="FCC & FAA"
                    />
                  }
                  checked={false}
                  onCheckedChange={() => {}}
                  showChevron
                  onChevronClick={() => setShowFccFaaSublist(v => !v)}
                  chevronRotated={showFccFaaSublist}
                  hideCheckbox
                />
              )}

              {(showFccFaaSublist || isSearching) && (
                <ul className="ml-8 mb-2 space-y-1">
                  {(!isSearching || labelMatches("AM Stations")) && (
                    <LayerItem
                      icon={<Radio className="w-4 h-4" />}
                      label="AM Stations"
                      tooltipText="FCC registered AM radio broadcast towers across the United States."
                      popoverContent={
                        <LayerInfoContent
                          title="AM Stations Layer Info"
                          legendItems={[
                            { color: '#7A42F4', label: 'AM Stations' }
                          ]}
                          dataSource="FCC AM Broadcast Database"
                        />
                      }
                      checked={layerStates.fccAmStations}
                      onCheckedChange={() => handleLayerToggle('fccAmStations')}
                    />
                  )}

                  {(!isSearching || labelMatches("FM Stations")) && (
                    <LayerItem
                      icon={<Radio className="w-4 h-4" />}
                      label="FM Stations"
                      tooltipText="FCC registered FM radio broadcast towers across the United States."
                      popoverContent={
                        <LayerInfoContent
                          title="FM Stations Layer Info"
                          legendItems={[
                            { color: '#42f5b3', label: 'FM Stations' }
                          ]}
                          dataSource="FCC FM Broadcast Database"
                        />
                      }
                      checked={layerStates.fccFmStations}
                      onCheckedChange={() => handleLayerToggle('fccFmStations')}
                    />
                  )}

                  {(!isSearching || labelMatches("TV Stations")) && (
                    <LayerItem
                      icon={<Tv className="w-4 h-4" />}
                      label="TV Stations"
                      tooltipText="FCC licensed television broadcast stations across the United States."
                      popoverContent={
                        <LayerInfoContent
                          title="TV Stations Layer Info"
                          legendItems={[
                            { color: '#FF0000', label: 'TV Stations' }
                          ]}
                          dataSource="FCC TV Broadcast Database"
                        />
                      }
                      checked={layerStates.fccTvStations}
                      onCheckedChange={() => handleLayerToggle('fccTvStations')}
                    />
                  )}

                  {(!isSearching || labelMatches("ASR Towers")) && (
                    <LayerItem
                      icon={<TowerControl className="w-4 h-4" />}
                      label="ASR Towers"
                      tooltipText="FCC Antenna Structure Registration (ASR) towers across the United States."
                      popoverContent={
                        <LayerInfoContent
                          title="ASR Towers Layer Info"
                          legendItems={[
                            { color: '#FF7F00', label: 'ASR Towers' }
                          ]}
                          dataSource="FCC Antenna Structure Registration Database"
                        />
                      }
                      checked={layerStates.faaAsrTowers}
                      onCheckedChange={() => handleLayerToggle('faaAsrTowers')}
                    />
                  )}

                  {(!isSearching || labelMatches("FAA Obstacles")) && (
                    <LayerItem
                      icon={<AlertTriangle className="w-4 h-4" />}
                      label="FAA Obstacles"
                      tooltipText="FAA obstacle data identifying tall structures or obstructions to aviation."
                      popoverContent={
                        <LayerInfoContent
                          title="FAA Obstacles Layer Info"
                          legendItems={[
                            { image: '/icon/Triangle.png', label: 'FAA Obstacles' }
                          ]}
                          dataSource="Federal Aviation Administration Obstacle Database"
                        />
                      }
                      checked={layerStates.faaObstacles}
                      onCheckedChange={() => handleLayerToggle('faaObstacles')}
                    />
                  )}
                </ul>
              )}
                </ul>
              )}

              {!isSearching && (
              <LayerItem
                icon={<Database className="w-4 h-4" />}
                label="Market Intelligence"
                tooltipText="Demand, risk, incentives and sentiment - the Market Intelligence pack."
                variant="pack"
                popoverContent={
                  <LayerInfoContent
                    title="Market Intelligence Pack"
                    legendItems={[]}
                    dataSource="16 layers - Demand, risk, incentives and sentiment."
                  />
                }
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowMarketIntelligencePack(v => !v)}
                chevronRotated={showMarketIntelligencePack}
                hideCheckbox
              />
              )}

              {(showMarketIntelligencePack || isSearching) && (
                <ul className="ml-2 mb-2 space-y-1">
              {!isSearching && (
              <LayerItem
                icon={<Wifi className="w-4 h-4" />}
                label="Network & Connectivity"
                tooltipText="Network and connectivity layers including broadband and fiber optic cable infrastructure."
                popoverContent={
                  <LayerInfoContent
                    title="Network & Connectivity Layer Info"
                    legendItems={[
                      { color: '#2f6f91', label: 'Fiber Broadband Coverage' },
                      { color: '#B5258F', label: 'Fiber Optic Cable' }
                    ]}
                    dataSource="EPSA Database"
                  />
                }
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowNetworkConnectivitySublist(v => !v)}
                chevronRotated={showNetworkConnectivitySublist}
                hideCheckbox
              />
              )}

              {(showNetworkConnectivitySublist || isSearching) && (
                <ul className="ml-8 mb-2 space-y-1">
                  {(!isSearching || labelMatches("Fiber Broadband")) && (
                  <LayerItem
                    icon={<Wifi className="w-4 h-4" />}
                    label="Fiber Broadband"
                    tooltipText="FCC fiber-to-the-premises broadband coverage by H3 hexagon, the data the report's Fiber Optics section uses. Click to see details."
                    popoverContent={
                      <LayerInfoContent
                        title="Fiber Broadband"
                        legendItems={[{ color: '#2f6f91', label: 'Fiber Broadband Coverage' }]}
                        dataSource="EPSA Database"
                      />
                    }
                    checked={layerStates.broadband}
                    onCheckedChange={() => handleLayerToggle('broadband')}
                  />)}

                  {(!isSearching || labelMatches("Fiber Optic Cable")) && (
                  <LayerItem
                    icon={<Cable className="w-4 h-4" />}
                    label="Fiber Optic Cable"
                    tooltipText="Fiber optic cable infrastructure across the United States."
                    popoverContent={
                      <LayerInfoContent
                        title="Fiber Optic Cable Layer Info"
                        legendItems={[
                          { color: '#B5258F', label: 'Fiber Optic Cable' }
                        ]}
                        dataSource="EPSA Database"
                      />
                    }
                    checked={layerStates.fiberOpticCable}
                    onCheckedChange={() => handleLayerToggle('fiberOpticCable')}
                  />)}
                </ul>
              )}

      {(!isSearching || labelMatches("US National Risk Index")) && (
      <LayerItem
        icon={<Map className="w-4 h-4" />}
        label="US National Risk Index"
        tooltipText="FEMA National Risk Index composite risk visualization."
        popoverContent={
          <LayerInfoContent
            title="US National Risk Index"
            legendItems={[
              { color: '#7487c7', label: 'Very Low' },
              { color: '#7aacd0', label: 'Relatively Low' },
              { color: '#efdd80', label: 'Relatively Moderate' },
              { color: '#e08d86', label: 'Relatively High' },
              { color: '#cb6b7c', label: 'Very High' },
              { color: '#d3d3d3', label: 'Insufficient Data' }
            ]}
            dataSource="FEMA National Risk Index"
          />
        }
        checked={layerStates.nationalRiskIndex}
        onCheckedChange={() => handleLayerToggle('nationalRiskIndex')}
      />)}

              {(!isSearching || labelMatches("US Earthquake Hazard")) && (
              <LayerItem
                icon={<Map className="w-4 h-4" />}
                label="US Earthquake Hazard"
                tooltipText="US Earthquake hazard visualization from GeoServer."
                popoverContent={
                  <LayerInfoContent
                    title="US Earthquake Hazard"
                    legendItems={[
                      { color: '#f2f2f2', label: 'Lowest' },
                      { color: '#8cd3e5', label: 'Very Low' },
                      { color: '#5ab864', label: 'Low' },
                      { color: '#fffe42', label: 'Moderate' },
                      { color: '#ffa722', label: 'High' },
                      { color: '#fc3839', label: 'Very High' },
                      { color: '#b2004c', label: 'Highest' }
                    ]}
                    dataSource="US Earthquake Hazard"
                  />
                }
                checked={layerStates.earthquakeHazard}
                onCheckedChange={() => handleLayerToggle('earthquakeHazard')}
              />)}

              {(!isSearching || labelMatches("US Hail Risk")) && (
              <LayerItem
                icon={<Map className="w-4 h-4" />}
                label="US Hail Risk"
                tooltipText="US Hail risk based on Probability , Consequence and Impact."
                popoverContent={
                  <LayerInfoContent
                    title="US Hail Risk"
                    legendItems={[
                      { color: '#FFFFFF', label: 'Very Low Risk'},
                      { color: '#E6F3FF', label: 'Low Risk' },
                      { color: '#99D6FF', label: 'Moderate Risk' },
                      { color: '#3399FF', label: 'High Risk' },
                      { color: '#0066CC', label: 'Very High Risk' }
                    ]}
                    dataSource="ESRI"
                  />
                }
                checked={layerStates.hailRisk}
                onCheckedChange={() => handleLayerToggle('hailRisk')}
              />)}

              {(!isSearching || labelMatches("ASCE 7-22 Wind Speed")) && (
              <LayerItem
                icon={<Wind className="w-4 h-4" />}
                label="ASCE 7-22 Wind Speed"
                tooltipText="ASCE 7-22 basic wind speed for Risk Category II (700-year MRI). Click a location for Risk Categories I-IV."
                popoverContent={
                  <LayerInfoContent
                    title="ASCE 7-22 Wind Speed"
                    legendItems={[
                      { color: '#FFFFE5', label: '< 90 mph' },
                      { color: '#FEDF83', label: '105 - 110 mph' },
                      { color: '#FEA446', label: '120 - 125 mph' },
                      { color: '#FA4B29', label: '140 - 145 mph' },
                      { color: '#C60624', label: '160 - 170 mph' },
                      { color: '#6A001F', label: '180 - 200 mph' },
                      { color: '#33000F', label: '> 250 mph' }
                    ]}
                    dataSource="ASCE 7-22 Hazard Tool (Risk Category II)"
                  />
                }
                checked={layerStates.windSpeed}
                onCheckedChange={() => handleLayerToggle('windSpeed')}
              />)}
              {!isSearching && (
              <LayerItem
                icon={<Server className="w-4 h-4" />}
                label="Data Center"
                tooltipText="Data center layers including standard and BI data centers."
                popoverContent={
                  <LayerInfoContent
                    title="Data Center Layer Info"
                    legendItems={[
                      { image: '/img/datacentre.svg', label: 'Data Center Locations' },
                      { color: '#257FC4', label: 'Data Center Clusters' }
                    ]}
                    dataSource="EPSA Data Center Database"
                  />
                }
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowDataCentreSublist(v => !v)}
                chevronRotated={showDataCentreSublist}
                hideCheckbox
              />
              )}

              {(showDataCentreSublist || isSearching) && (
                <ul className="ml-8 mb-2 space-y-1">
                  {(!isSearching || labelMatches("Data Center")) && (
                  <LayerItem
                    icon={null}
                    label="Data Center USA"
                    tooltipText="Data centre locations"
                    popoverContent={
                      <LayerInfoContent
                        title="Data Centre Layer Info"
                        legendItems={[{ image: '/img/datacentre.svg', label: 'Data Centre Locations' },{ color: '#257FC4', label: 'Data Centre Clusters' }]}
                        dataSource="EPSA Data Centre Database"
                      />
                    }
                    checked={layerStates.dataCentre}
                    onCheckedChange={() => handleLayerToggle('dataCentre')}
                  />)}
                </ul>
              )}

              {(!isSearching || labelMatches("Zoning")) && (
              <LayerItem
                icon={<Map className="w-4 h-4" />}
                label="Zoning"
                tooltipText="Zoning information showing land use designations and restrictions. Displays zone codes, names, types, and subtypes."
                popoverContent={
                  <LayerInfoContent
                    title="Zoning Layer Info"
                    legendItems={[
                      { color: '#FF0000', label: 'Residential' },
                      { color: '#0000FF', label: 'Commercial' },
                      { color: '#00FF00', label: 'Industrial' },
                      { color: '#FFA500', label: 'Mixed Use' },
                      { color: '#800080', label: 'Open Space' },
                      { color: '#3388FF', label: 'Other' }
                    ]}
                    dataSource="Zoneomics"
                  />
                }
                checked={layerStates.zoning}
                onCheckedChange={() => handleLayerToggle('zoning')}
              />)}
              {/* Energy Community (single layer) */}
              {(!isSearching || labelMatches("Energy Community")) && (
              <LayerItem
                icon={<Zap className="w-4 h-4" />}
                label="Energy Community"
                tooltipText="Designated Energy Community areas rendered by GeoServer style."
                popoverContent={
                  <LayerInfoContent
                    title="Energy Community Layer Info"
                    legendItems={[
                      { color: '#99E2C1', label: 'Likely Qualifies' },
                      { color: '#F9E39A', label: 'Potentially Qualifies' },
                      { color: '#FF0000', label: 'Unlikely to Qualify' },
                    ]}
                    dataSource="IRS"
                  />
                }
                checked={layerStates.energyCommunity}
                onCheckedChange={() => handleLayerToggle('energyCommunity')}
              />)}
              {/* Low Income Communities */}
              {!isSearching && (
              <LayerItem
                icon={<Zap className="w-4 h-4" />}
                label="Low Income Communities"
                tooltipText="Low Income Communities."
                popoverContent={"Visit sub sections for more information"
                }
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowLowIncomeCommunitySublist(v => !v)}
                chevronRotated={showLowIncomeCommunitySublist}
                hideCheckbox
              />
              )}

              {(showLowIncomeCommunitySublist || isSearching) && (
                <ul className="ml-8 mb-2 space-y-1">
                  {(!isSearching || labelMatches("Category 1 Eligibility")) && (
                  <LayerItem
                    icon={null}
                    label="Category 1 Eligibility"
                    tooltipText="Areas identified as Category 1 Eligibility."
                    popoverContent={ 
                        <LayerInfoContent
                        title="Category 1 Layer Info"
                        legendItems={[
                          { color: '#7FC39B', label: 'Category 1 Eligibility' },
                        ]}
                        dataSource="Energy Community"
                      />
                    }
                    checked={layerStates.category1Eligibility}
                    onCheckedChange={() => handleLayerToggle('category1Eligibility')}
                    
                  />)}
                 
                  {(!isSearching || labelMatches("Geographic Option 1 CEJST Energy")) && (
                  <LayerItem
                    icon={null}
                    label="Geographic Option 1 CEJST Energy"
                    tooltipText="Areas identified as Additional Selection Criteria | Geographic Option 1 | CEJST Energy."
                    popoverContent={
                      <LayerInfoContent
                        title="Geographic Option 1 Layer Info"
                        legendItems={[
                          { color: '#D7C4E0', label: 'Geographic Option 1 CEJST Energy' }
                        ]}
                        dataSource="Energy Community"
                      />
                    }
                    checked={layerStates.cejstEnergy}
                    onCheckedChange={() => handleLayerToggle('cejstEnergy')}
                  />)}

                   {(!isSearching || labelMatches("Geographic Option 2 Persistent Poverty")) && (
                   <LayerItem
                    icon={null}
                    label="Geographic Option 2 Persistent Poverty"
                    tooltipText="Areas identified as Additional Selection Criteria | Geographic Option 2 | Persistent Poverty County."
                    popoverContent={
                      <LayerInfoContent
                        title="Geographic Option 2 Layer Info"
                        legendItems={[
                          { color: '#9A63AC', label: 'Geographic Option 2 Persistent Poverty' }
                        ]}
                        dataSource="Energy Community"
                      />
                    }
                    checked={layerStates.persistentPovertyCounty}
                    onCheckedChange={() => handleLayerToggle('persistentPovertyCounty')}
                    
                  />)}
                  
                </ul>                
              )}
              {(!isSearching || labelMatches("Opportunity Zones")) && (
                <LayerItem
                icon={<HandCoins className="w-4 h-4" />}
                label='Opportunity Zones'
                tooltipText='Opportunity Zone program is a federal incentive that encourages long-term private investments in designated low-income communities by giving investors tax benefits.'
                popoverContent={
                  <LayerInfoContent
                    title="Opportunity Zones Layer Info"
                    legendItems={[{ color: '#6DE1D2', label: 'Opportunity Zones' }]
                    
                  }
                    dataSource="EPSA Opportunity Zones Database"
                  />
                }
                checked={layerStates.opportunityZones}
                onCheckedChange={() => handleLayerToggle('opportunityZones')}
              />)}

              {!isSearching && (
                <LayerItem
                  icon={<HandCoins className="w-4 h-4" />}
                  label="Sentiment Analysis"
                  tooltipText="County-Level Sentiment Analysis for BESS, DC, and Solar Community Solar Assessments"
                  popoverContent={"Visit sub sections for more information"}
                checked={false}
                onCheckedChange={() => {}}
                showChevron
                onChevronClick={() => setShowSentimentAnalysisSublist(v => !v)}
                chevronRotated={showSentimentAnalysisSublist}
                hideCheckbox
              />
              )}

              {(showSentimentAnalysisSublist || isSearching) && (
                <ul className="ml-8 mb-2 space-y-1">
                  {(!isSearching || labelMatches("CSA BESS")) && (
                    <LayerItem
                      icon={<BatteryCharging className="w-4 h-4" />}
                      label="BESS"
                      tooltipText="Community Solar Assessment - Battery Energy Storage Systems"
                      popoverContent={
                        <LayerInfoContent
                          title="County Sentiment Analysis for BESS"
                          legendItems={[
                            { color: '#159F49', label: 'Supportive' },
                            { color: '#E7B103', label: 'Neutral/Mixed' },
                            { color: '#F50707', label: 'Restrictive' },
                            { color: '#808080', label: 'Limited Data' } ]}
                          dataSource="EPSA Sentiment Analysis Database"
                        />
                      }
                      checked={layerStates.csaBess}
                      onCheckedChange={() => handleLayerToggle('csaBess')}
                    />
                  )}

                  {(!isSearching || labelMatches("Data Center")) && (
                    <LayerItem
                      icon={<Database className="w-4 h-4" />}
                      label="Data Center"
                      tooltipText="Community Solar Assessment - Data Centers"
                      popoverContent={
                        <LayerInfoContent
                          title="County Sentiment Analysis for Data Centers"
                          legendItems={[
                            { color: '#159F49', label: 'Supportive' },
                            { color: '#E7B103', label: 'Neutral/Mixed' },
                            { color: '#F50707', label: 'Restrictive' },
                            { color: '#808080', label: 'Limited Data' } ]}
                          dataSource="EPSA Sentiment Analysis Database"
                        />
                      }
                      checked={layerStates.csaDc}
                      onCheckedChange={() => handleLayerToggle('csaDc')}
                    />
                  )}

                  {(!isSearching || labelMatches("CSA Solar")) && (
                    <LayerItem
                      icon={<Sun className="w-4 h-4" />}
                      label="Solar"
                      tooltipText="Community Solar Assessment - Solar Projects"
                      popoverContent={
                        <LayerInfoContent
                          title="County Sentiment Analysis for Solar"
                          legendItems={[
                            { color: '#159F49', label: 'Supportive' },
                            { color: '#E7B103', label: 'Neutral/Mixed' },
                            { color: '#F50707', label: 'Restrictive' },
                            { color: '#808080', label: 'Limited Data' } ]}
                          dataSource="EPSA Sentiment Analysis Database"
                        />
                      }
                      checked={layerStates.csaSolar}
                      onCheckedChange={() => handleLayerToggle('csaSolar')}
                    />
                  )}
                </ul>
              )}
                </ul>
              )}

            </ul>
          </div>
          </ScrollArea>
        </TabsContent>
      </Tabs>
    </div>
  );
}; 