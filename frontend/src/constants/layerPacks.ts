/**
 * Layer packs: the Free/Explorer/Infrastructure/Market Intelligence split for Basic users.
 *
 * Mirrors `backend/app/core/layer_packs.py`. Prices are NOT duplicated here — the
 * backend owns them and serves them from `GET /layer-packs/me`, so checkout and the
 * UI can never disagree.
 *
 * Packs are exclusive to Basic organisations. Pro, Premium, Enterprise and Trial keep
 * full layer access and are never offered a pack.
 */

export const FREE_PACK = 'free';
export const EXPLORER_PACK = 'explorer';
export const INFRASTRUCTURE_PACK = 'infrastructure';
export const MARKET_INTELLIGENCE_PACK = 'market_intelligence';

export type PackId =
  | typeof FREE_PACK
  | typeof EXPLORER_PACK
  | typeof INFRASTRUCTURE_PACK
  | typeof MARKET_INTELLIGENCE_PACK;

export const PAID_PACKS: PackId[] = [EXPLORER_PACK, INFRASTRUCTURE_PACK, MARKET_INTELLIGENCE_PACK];

export const PACK_NAMES: Record<PackId, string> = {
  [FREE_PACK]: 'Free',
  [EXPLORER_PACK]: 'Explorer',
  [INFRASTRUCTURE_PACK]: 'Infrastructure',
  [MARKET_INTELLIGENCE_PACK]: 'Market Intelligence',
};

export type BillingOption = 'monthly_commitment' | 'annual_upfront' | 'monthly_flexible';

export const BILLING_OPTION_LABELS: Record<BillingOption, string> = {
  monthly_commitment: 'Monthly, 12-month commitment',
  annual_upfront: 'Annual, paid upfront',
  monthly_flexible: 'One month only, no commitment',
};

/** Only Basic organisations are gated. */
const GATED_PLAN_TYPES = new Set(['basic']);

/**
 * Gating goes live on release day, 16 October. The in-app notice keeps announcing
 * 19 October (its own effectiveAt); before this, Basic users keep full access.
 */
export const ENFORCEMENT_START = Date.parse('2026-10-16T00:00:00Z');

/**
 * Map-panel state keys (the argument to `handleLayerToggle`) grouped by pack.
 *
 * Two catalog rows carry no state key and so have no checkbox to gate:
 * "Google Street View" and "Archaeological Places (State)", both Explorer.
 */
export const PACK_LAYER_KEYS: Record<PackId, string[]> = {
  [FREE_PACK]: ['states', 'counties', 'parcels'],
  [EXPLORER_PACK]: [
    'schoolDistrict',
    'authorityHavingJurisdiction',
    'wetland',
    'waterBodies',
    'flood',
    'hillshade',
    'contours',
    'slopeMap',
    'usgsTopo',
    'openInfraMap',
    'stateWetland',
    'stateWetlandCoverage',
    'nced',
    'archaeologicalPlaces',
    'criticalHabitat',
    'ipac',
    'stateEndangeredSpecies',
    'treeCanopyCover',
    'landCover',
    'soilData',
  ],
  [INFRASTRUCTURE_PACK]: [
    'brownfields',
    'transmissionLines',
    'distributionLines',
    'bessDistributionLine',
    'substations',
    'distributionNetworkCoverage',
    'retailServiceTerritories',
    'isoOperator',
    'biomass',
    'naturalGas',
    'hydroelectric',
    'solar',
    'batteryStorage',
    'petroleum',
    'nuclear',
    'coal',
    'wind',
    'windTurbine',
    'otherPower',
    'seiaData',
    'oilAndGasWells',
    'mines',
    'mineralResources',
    'waterWells',
    'naturalGasPipelines',
    'fccAmStations',
    'fccFmStations',
    'fccTvStations',
    'faaAsrTowers',
    'faaObstacles',
  ],
  [MARKET_INTELLIGENCE_PACK]: [
    'broadband',
    'fiberOpticCable',
    'dataCentre',
    'energyCommunity',
    'category1Eligibility',
    'cejstEnergy',
    'persistentPovertyCounty',
    'opportunityZones',
    'csaBess',
    'csaDc',
    'csaSolar',
    'nationalRiskIndex',
    'earthquakeHazard',
    'hailRisk',
    'windSpeed',
    'zoning',
  ],
};


/**
 * Display names, taken verbatim from the "Layer" column of the A4 Layer Catalog.
 * Used where only the state key is in hand, such as the locked-layer dialog.
 */
export const LAYER_LABELS: Record<string, string> = {
  // F0
  counties: 'Counties',
  parcels: 'Parcels',
  states: 'States',
  // G1
  archaeologicalPlaces: 'Archaeological Places (National)',
  authorityHavingJurisdiction: 'Authority Having Jurisdiction',
  contours: 'USGS Contours',
  criticalHabitat: 'Critical Habitat',
  flood: 'Flood Hazard Zones',
  hillshade: 'USGS Hillshade',
  ipac: 'Protected Species',
  landCover: 'Land Cover',
  stateEndangeredSpecies: 'State Endangered Species',
  windSpeed: 'ASCE 7-22 Wind Speed',
  nced: 'Conservation Easement',
  openInfraMap: 'OpenInfraMap',
  schoolDistrict: 'School Districts',
  slopeMap: 'USGS Slope',
  soilData: 'Soil Data',
  stateWetland: 'State Wetland',
  stateWetlandCoverage: 'State Wetland Coverage',
  treeCanopyCover: 'Tree Canopy Cover',
  usgsTopo: 'USGS Topography',
  waterBodies: 'Water Bodies',
  wetland: 'Federal Wetland',
  // G2
  batteryStorage: 'Battery Storage',
  biomass: 'Biomass',
  brownfields: 'Brownfields',
  coal: 'Coal',
  distributionLines: 'Distribution Lines — Solar',
  bessDistributionLine: 'BESS Distribution Lines',
  distributionNetworkCoverage: 'Distribution Network Coverage',
  faaAsrTowers: 'ASR Towers',
  faaObstacles: 'FAA Obstacles',
  fccAmStations: 'AM Stations',
  fccFmStations: 'FM Stations',
  fccTvStations: 'TV Stations',
  hydroelectric: 'Hydroelectric',
  isoOperator: 'Independent System Operator',
  naturalGas: 'Natural Gas',
  naturalGasPipelines: 'Natural Gas Interstate and Intrastate Pipelines',
  nuclear: 'Nuclear',
  oilAndGasWells: 'Oil & Gas Wells',
  mines: 'Mines',
  mineralResources: 'Mineral Resources',
  waterWells: 'Water Wells',
  otherPower: 'Other',
  petroleum: 'Petroleum',
  retailServiceTerritories: 'Retail Service Territories',
  seiaData: 'SEIA Data',
  solar: 'Solar',
  substations: 'Substations',
  transmissionLines: 'Transmission Lines',
  wind: 'Wind',
  windTurbine: 'Wind Turbine',
  // G3
  broadband: 'Broadband',
  category1Eligibility: 'Category 1 Eligibility',
  cejstEnergy: 'Geographic Option 1 CEJST Energy',
  csaBess: 'BESS',
  csaDc: 'Data Center',
  csaSolar: 'Solar',
  dataCentre: 'Data Center USA',
  earthquakeHazard: 'US Earthquake Hazard',
  energyCommunity: 'Energy Community',
  fiberOpticCable: 'Fiber Optic Cable',
  hailRisk: 'US Hail Risk',
  nationalRiskIndex: 'US National Risk Index',
  opportunityZones: 'Opportunity Zones',
  persistentPovertyCounty: 'Geographic Option 2 Persistent Poverty',
  zoning: 'Zoning',
};

export const LAYER_KEY_PACK: Record<string, PackId> = Object.entries(PACK_LAYER_KEYS).reduce(
  (acc, [pack, keys]) => {
    keys.forEach((key) => {
      acc[key] = pack as PackId;
    });
    return acc;
  },
  {} as Record<string, PackId>
);

/**
 * Catalog layers that ship with a pack but have no map-panel checkbox of their own,
 * so they have no state key and never appear in PACK_LAYER_KEYS. Listed on the packs
 * page so the layers shown add up to the advertised layer count.
 */
export const PACK_UNGATED_LAYERS: Partial<Record<PackId, string[]>> = {
  [EXPLORER_PACK]: ['Google Street View', 'Archaeological Places (State)'],
};

/**
 * Layers the product treats as one. The map panel nests each set under a single
 * parent, so listing the children separately made one layer look like three.
 */
export const LAYER_DISPLAY_GROUPS: { name: string; keys: string[] }[] = [
  {
    name: 'Power Plants',
    keys: [
      'biomass',
      'naturalGas',
      'hydroelectric',
      'solar',
      'batteryStorage',
      'petroleum',
      'nuclear',
      'coal',
      'wind',
      'windTurbine',
      'otherPower',
    ],
  },
  {
    name: 'FCC & FAA',
    keys: [
      'fccAmStations',
      'fccFmStations',
      'fccTvStations',
      'faaAsrTowers',
      'faaObstacles',
    ],
  },
  { name: 'County Sentiment Analysis', keys: ['csaBess', 'csaDc', 'csaSolar'] },
  {
    name: 'Low Income Communities',
    keys: ['category1Eligibility', 'cejstEnergy', 'persistentPovertyCounty'],
  },
];

export type PackLayerEntry = {
  name: string;
  /** Map layers this row stands for; greater than 1 for a grouped row. */
  count: number;
  /** The layers behind a grouped row, so it can be expanded. */
  children?: string[];
};

/**
 * What a pack lists on the packs page, in catalog order, with grouped layers
 * collapsed to one row. The counts still add up to the pack's layer count.
 */
export function packLayerEntries(packId: PackId): PackLayerEntry[] {
  const keys = PACK_LAYER_KEYS[packId];
  const entries: PackLayerEntry[] = [];
  const seen = new Set<string>();

  for (const key of keys) {
    const group = LAYER_DISPLAY_GROUPS.find((g) => g.keys.includes(key));
    if (!group) {
      entries.push({ name: layerLabel(key), count: 1 });
      continue;
    }
    if (seen.has(group.name)) continue;
    seen.add(group.name);
    // Only the group's members that this pack actually holds.
    const members = group.keys.filter((k) => keys.includes(k));
    entries.push({ name: group.name, count: members.length, children: members.map(layerLabel) });
  }

  for (const extra of PACK_UNGATED_LAYERS[packId] ?? []) {
    entries.push({ name: extra, count: 1 });
  }

  return entries;
}

/**
 * Layer pack checkout ships with the 16 October release. Until then the packs page
 * is informational and the locked-layer dialog points at it rather than Stripe.
 *
 * This must be true by the time gating starts (ENFORCEMENT_START), otherwise Basic
 * users lose layers with no way to buy them back.
 */
export const LAYER_PACK_CHECKOUT_ENABLED = true;

/** Display name for a layer key, falling back to the key itself. */
export function layerLabel(layerKey: string): string {
  return LAYER_LABELS[layerKey] ?? layerKey;
}

/** Pack owning a map-panel state key, or null when the key is unknown. */
export function packForLayerKey(layerKey: string): PackId | null {
  return LAYER_KEY_PACK[layerKey] ?? null;
}

export function isGatedPlan(planType: string | null | undefined): boolean {
  return GATED_PLAN_TYPES.has(String(planType ?? 'basic').trim().toLowerCase());
}

export function isEnforcementActive(now: number = Date.now()): boolean {
  return now >= ENFORCEMENT_START;
}

/**
 * Whether a layer checkbox should open the upgrade modal instead of toggling.
 *
 * Unknown keys stay open: a newly added layer is never locked by accident.
 */
export function isLayerLocked(
  layerKey: string,
  options: { planType: string | null | undefined; ownedPacks: string[]; now?: number }
): boolean {
  const pack = packForLayerKey(layerKey);
  if (!pack || pack === FREE_PACK) return false;
  if (!isGatedPlan(options.planType)) return false;
  if (!isEnforcementActive(options.now)) return false;
  return !options.ownedPacks.includes(pack);
}
