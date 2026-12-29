import { AnySourceData, AnyLayer } from 'mapbox-gl';

export interface LayerConfig {
  id: string;
  source: AnySourceData;
  layers: AnyLayer[];
}

export interface LayerState {
  parcels: boolean;
  wetland: boolean;
  stateWetland: boolean;
  flood: boolean;
  nced: boolean;
  archaeologicalPlaces: boolean;
  criticalHabitat: boolean;
  hillshade: boolean;
  contours: boolean;
  slopeMap: boolean;
  usgsTopo: boolean;
  treeCanopyCover: boolean;
  landCover: boolean;
  openInfraMap: boolean;
  transmissionLines: boolean;
  distributionLines: boolean;
  distributionNetworkCoverage: boolean;
  seiaData: boolean;
  retailServiceTerritories: boolean;
  soilData: boolean;
  states: boolean;
  substations: boolean;
  counties: boolean;
  naturalGasPipelines: boolean;
  zoning: boolean;
  biomass: boolean;
  naturalGas: boolean;
  hydroelectric: boolean;
  solar: boolean;
  batteryStorage: boolean;
  petroleum: boolean;
  nuclear: boolean;
  coal: boolean;
  wind: boolean;
  windTurbine: boolean;
  otherPower: boolean;
  energyCommunity: boolean,
  persistentPovertyCounty: boolean,
  cejstEnergy: boolean,
  category1Eligibility: boolean,
  schoolDistrict: boolean;
  isoOperator: boolean;
  oilAndGasWells: boolean;
  broadband: boolean;
  authorityHavingJurisdiction: boolean;
  brownfields: boolean;
  dataCentre: boolean;
  nationalRiskIndex: boolean;
  opportunityZones: boolean;
  sentimentAnalysis: boolean;
  csaBess: boolean;
  csaDc: boolean;
  csaSolar: boolean;
  earthquakeHazard: boolean;
  stateWetlandCoverage: boolean;
  waterBodies: boolean;
  // FCC Data Layers
  fccAmStations: boolean;
  fccFmStations: boolean;
  fccTvStations: boolean;
  // FAA Data Layers
  faaAsrTowers: boolean;
  faaObstacles: boolean;
  // Network & Connectivity Layers
  fiberOpticCable: boolean;
  ipac: boolean;
  hailRisk: boolean;
  stateEndangeredSpecies: boolean;
  mines: boolean;
  mineralResources: boolean;
  waterWells: boolean;
  windSpeed: boolean;
  reapRuralAreaScreening: boolean;
}

export interface LayerItemProps {
  icon: React.ReactNode;
  label: string;
  tooltipText: string;
  popoverContent: React.ReactNode | null;
  checked: boolean;
  onCheckedChange: () => void;
  showChevron?: boolean;
  onChevronClick?: () => void;
  chevronRotated?: boolean;
  hideCheckbox?: boolean;
  hideInfoBtn?: boolean;
}

export interface LayerInfoContentProps {
  title: string;
  legendItems: Array<{
    color?: string;
    image?: string;
    label: string;
  }>;
  dataSource: string;
} 