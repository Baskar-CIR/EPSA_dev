"""Layer packs: the Free/Explorer/Infrastructure/Market Intelligence split for Basic users.

Source of truth for the grouping and prices is
``Application-docs/Pricing-Layers-features/261006-LAYER PRICING.EPSA.INT.V5_GJ.xlsx``
(sheets "A3 Plan Matrix" and "A4 Layer Catalog").

Packs are exclusive to Basic organisations. Pro, Premium, Enterprise and Trial keep
full layer access and are never offered a pack.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Dict, Iterable, List, Mapping, Optional, Tuple
from urllib.parse import parse_qsl, urlsplit

FREE_PACK = "free"
EXPLORER_PACK = "explorer"
INFRASTRUCTURE_PACK = "infrastructure"
MARKET_INTELLIGENCE_PACK = "market_intelligence"

PAID_PACKS: Tuple[str, ...] = (EXPLORER_PACK, INFRASTRUCTURE_PACK, MARKET_INTELLIGENCE_PACK)

# Only Basic organisations are gated. Everything else keeps today's full access.
GATED_PLAN_TYPES = frozenset({"basic"})

# Gating goes live on release day, 16 October. The in-app notice keeps announcing
# 19 October (the first weekday after the release weekend); that date lives in the
# notice config, not here. Before this, Basic users keep full access.
ENFORCEMENT_START = datetime(2026, 10, 16, 0, 0, 0, tzinfo=timezone.utc)

PACK_NAMES: Dict[str, str] = {
    FREE_PACK: "Free",
    EXPLORER_PACK: "Explorer",
    INFRASTRUCTURE_PACK: "Infrastructure",
    MARKET_INTELLIGENCE_PACK: "Market Intelligence",
}

PACK_GROUP_IDS: Dict[str, str] = {
    FREE_PACK: "F0",
    EXPLORER_PACK: "G1",
    INFRASTRUCTURE_PACK: "G2",
    MARKET_INTELLIGENCE_PACK: "G3",
}

# Layers advertised per pack, as counted in the A3 Plan Matrix. Explorer counts 22
# against the 20 keys in PACK_LAYER_KEYS below: two of its catalog rows have no
# state key, so they ship with the pack but have no checkbox of their own.
PACK_LAYER_COUNTS: Dict[str, int] = {
    FREE_PACK: 3,
    EXPLORER_PACK: 22,
    INFRASTRUCTURE_PACK: 29,
    MARKET_INTELLIGENCE_PACK: 17,
}

# Billing options, straight from the A3 Plan Matrix columns.
MONTHLY_COMMITMENT = "monthly_commitment"  # billed monthly on a 12-month commitment
ANNUAL_UPFRONT = "annual_upfront"  # paid upfront for 12 months
MONTHLY_FLEXIBLE = "monthly_flexible"  # a single month, no commitment

BILLING_OPTIONS: Tuple[str, ...] = (MONTHLY_COMMITMENT, ANNUAL_UPFRONT, MONTHLY_FLEXIBLE)

BILLING_OPTION_LABELS: Dict[str, str] = {
    MONTHLY_COMMITMENT: "Monthly, 12-month commitment",
    ANNUAL_UPFRONT: "Annual, paid upfront",
    MONTHLY_FLEXIBLE: "One month only, no commitment",
}

# Stripe recurring interval per billing option.
BILLING_OPTION_INTERVALS: Dict[str, str] = {
    MONTHLY_COMMITMENT: "month",
    ANNUAL_UPFRONT: "year",
    MONTHLY_FLEXIBLE: "month",
}

# Months a monthly_commitment subscription is locked in for.
COMMITMENT_MONTHS = 12

# Suffix each billing option uses in its Stripe price-ID environment variable.
BILLING_OPTION_ENV_SUFFIX: Dict[str, str] = {
    MONTHLY_COMMITMENT: "MONTHLY",
    ANNUAL_UPFRONT: "ANNUAL",
    MONTHLY_FLEXIBLE: "FLEX",
}


def price_env_var(pack_id: str, billing_option: str, environment: str) -> Optional[str]:
    """Settings attribute holding the Stripe price ID for a pack/option/env.

    e.g. ("explorer", "annual_upfront", "live")
         -> "STRIPE_PACK_EXPLORER_ANNUAL_PRICE_ID_LIVE"
    """
    suffix = BILLING_OPTION_ENV_SUFFIX.get(billing_option)
    if pack_id not in PAID_PACKS or not suffix:
        return None
    env = "LIVE" if str(environment).lower() == "live" else "SANDBOX"
    return f"STRIPE_PACK_{pack_id.upper()}_{suffix}_PRICE_ID_{env}"

# Price in cents per pack per billing option (A3 Plan Matrix, columns E/F/G).
PACK_PRICES_CENTS: Dict[str, Dict[str, int]] = {
    EXPLORER_PACK: {
        MONTHLY_COMMITMENT: 900,
        ANNUAL_UPFRONT: 10800,
        MONTHLY_FLEXIBLE: 1200,
    },
    INFRASTRUCTURE_PACK: {
        MONTHLY_COMMITMENT: 9900,
        ANNUAL_UPFRONT: 118800,
        MONTHLY_FLEXIBLE: 11900,
    },
    MARKET_INTELLIGENCE_PACK: {
        MONTHLY_COMMITMENT: 11900,
        ANNUAL_UPFRONT: 142800,
        MONTHLY_FLEXIBLE: 14900,
    },
}

# Map-panel state keys (the argument to handleLayerToggle in LayerPanel.tsx),
# grouped by the "Layer plan" column of the A4 Layer Catalog.
#
# Two catalog rows carry no state key and so have no checkbox to gate:
# "Google Street View" and "Archaeological Places (State)", both Explorer.
PACK_LAYER_KEYS: Dict[str, Tuple[str, ...]] = {
    FREE_PACK: (
        "states",
        "counties",
        "parcels",
    ),
    EXPLORER_PACK: (
        "schoolDistrict",
        "authorityHavingJurisdiction",
        "wetland",
        "waterBodies",
        "flood",
        "hillshade",
        "contours",
        "slopeMap",
        "usgsTopo",
        "openInfraMap",
        "stateWetland",
        "stateWetlandCoverage",
        "nced",
        "archaeologicalPlaces",
        "criticalHabitat",
        "ipac",
        "stateEndangeredSpecies",
        "treeCanopyCover",
        "landCover",
        "soilData",
    ),
    INFRASTRUCTURE_PACK: (
        "brownfields",
        "transmissionLines",
        "distributionLines",
        "substations",
        "distributionNetworkCoverage",
        "retailServiceTerritories",
        "isoOperator",
        "biomass",
        "naturalGas",
        "hydroelectric",
        "solar",
        "batteryStorage",
        "petroleum",
        "nuclear",
        "coal",
        "wind",
        "windTurbine",
        "otherPower",
        "seiaData",
        "oilAndGasWells",
        "mines",
        "mineralResources",
        "waterWells",
        "naturalGasPipelines",
        "fccAmStations",
        "fccFmStations",
        "fccTvStations",
        "faaAsrTowers",
        "faaObstacles",
    ),
    MARKET_INTELLIGENCE_PACK: (
        "broadband",
        "fiberOpticCable",
        "dataCentre",
        "energyCommunity",
        "category1Eligibility",
        "cejstEnergy",
        "persistentPovertyCounty",
        "opportunityZones",
        "reapRuralAreaScreening",
        "csaBess",
        "csaDc",
        "csaSolar",
        "nationalRiskIndex",
        "earthquakeHazard",
        "hailRisk",
        "windSpeed",
        "zoning",
    ),
}

LAYER_KEY_PACK: Dict[str, str] = {
    key: pack for pack, keys in PACK_LAYER_KEYS.items() for key in keys
}

# GeoServer layer names (the epsa:<name> token in LAYERS / typeName / QUERY_LAYERS)
# that belong to a paid pack. Layers served from somewhere other than our GeoServer
# are absent here and are gated on the client only:
#   hillshade / contours / slopeMap / usgsTopo  -> live USGS National Map
#   openInfraMap                                -> public OpenInfraMap tiles
#   fccAmStations / fccFmStations / fccTvStations -> empty GeoJSON source, no WFS wiring
#   zoning                                      -> Zoneomics, gated on its tile endpoint
#   parcels / states / counties                 -> free
#
# "sentiment_analysis" is deliberately absent: it is not an A4 catalog layer and backs
# the standalone sentiment map page.
GEOSERVER_LAYER_PACK: Dict[str, str] = {
    # Explorer
    "school_district_boundary": EXPLORER_PACK,
    "us_places": EXPLORER_PACK,
    "wetland": EXPLORER_PACK,
    "waterbodies": EXPLORER_PACK,
    "floodland": EXPLORER_PACK,
    "state_wetlands": EXPLORER_PACK,
    "state_wetland_coverage": EXPLORER_PACK,
    "nced": EXPLORER_PACK,
    "nrhp": EXPLORER_PACK,
    "critical_habitat": EXPLORER_PACK,
    "endangered_species_range": EXPLORER_PACK,
    "us_s_critical_hab_threatened_species": EXPLORER_PACK,
    "Annual_NLCD_LndCov_2025_CU_C1V2": EXPLORER_PACK,
    "nlcd_tcc_conus_wgs84": EXPLORER_PACK,
    "soil_database": EXPLORER_PACK,
    # Infrastructure
    "brownfields": INFRASTRUCTURE_PACK,
    "transmission_lines": INFRASTRUCTURE_PACK,
    "us_distribution_lines": INFRASTRUCTURE_PACK,
    "us_substations": INFRASTRUCTURE_PACK,
    "utility_coverage": INFRASTRUCTURE_PACK,
    "electric_retail_service_territory": INFRASTRUCTURE_PACK,
    "independent_system_operators": INFRASTRUCTURE_PACK,
    "us_powerplant": INFRASTRUCTURE_PACK,
    "us_wind_turbines": INFRASTRUCTURE_PACK,
    "us_seia_data": INFRASTRUCTURE_PACK,
    "oil_and_gas_wells": INFRASTRUCTURE_PACK,
    "us_s_mining": INFRASTRUCTURE_PACK,
    "us_f_mineral_resource": INFRASTRUCTURE_PACK,
    "us_f_waterwells": INFRASTRUCTURE_PACK,
    "us_pipelines": INFRASTRUCTURE_PACK,
    "us_asr_towers": INFRASTRUCTURE_PACK,
    "us_faa_obstacles": INFRASTRUCTURE_PACK,
    # Market Intelligence
    "fiber_optics_data": MARKET_INTELLIGENCE_PACK,  # FCC fiber hexagons (replaced us_broadband_geom)
    "us_fiber_optic_cable": MARKET_INTELLIGENCE_PACK,
    "us_datacenters": MARKET_INTELLIGENCE_PACK,
    "energy_community": MARKET_INTELLIGENCE_PACK,
    "energy_community_symbology": MARKET_INTELLIGENCE_PACK,
    "ec_lic_Category_1_Eligibility_from_20240901_through": MARKET_INTELLIGENCE_PACK,
    "ec_lic_AdditionalSelectionCriteriaGeographicOption1": MARKET_INTELLIGENCE_PACK,
    "ec_lic_AdditionalSelectionCriteriaGeographicOption2": MARKET_INTELLIGENCE_PACK,
    "opportunity_zones": MARKET_INTELLIGENCE_PACK,
    "usda_reap_ineligible": MARKET_INTELLIGENCE_PACK,
    "csa_bess": MARKET_INTELLIGENCE_PACK,
    "csa_dc": MARKET_INTELLIGENCE_PACK,
    "csa_solar": MARKET_INTELLIGENCE_PACK,
    "us_national_risk_index": MARKET_INTELLIGENCE_PACK,
    "us_earthquake_hazard": MARKET_INTELLIGENCE_PACK,
    "us_hail_risk": MARKET_INTELLIGENCE_PACK,
    "ASCE722_Wind_RC_I_IV_Vmph": MARKET_INTELLIGENCE_PACK,
}


def is_gated_plan(plan_type: Optional[str]) -> bool:
    """True when this plan type is subject to layer packs."""
    return str(plan_type or "basic").strip().lower() in GATED_PLAN_TYPES


def is_enforcement_active(now: Optional[datetime] = None) -> bool:
    """True once the announced effective date has passed."""
    moment = now or datetime.now(timezone.utc)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment >= ENFORCEMENT_START


def pack_for_layer_key(layer_key: Optional[str]) -> Optional[str]:
    """Pack owning a map-panel state key, or None when the key is unknown."""
    return LAYER_KEY_PACK.get((layer_key or "").strip())


def pack_for_geoserver_layer(layer_name: Optional[str]) -> Optional[str]:
    """Paid pack owning a GeoServer layer name, or None when it is free or unknown.

    Accepts a bare name or a workspace-qualified one ("epsa:wetland").
    """
    name = (layer_name or "").strip()
    if not name:
        return None
    if ":" in name:
        name = name.split(":", 1)[1]
    return GEOSERVER_LAYER_PACK.get(name)


def pack_price_cents(pack_id: str, billing_option: str) -> Optional[int]:
    """Price in cents, or None for an unknown pack/option pair."""
    return PACK_PRICES_CENTS.get(pack_id, {}).get(billing_option)


# OGC parameters that name the layers a request is asking for. WMS uses LAYERS
# (and QUERY_LAYERS on GetFeatureInfo, LAYER on GetLegendGraphic); WFS 1.x uses
# typeName and WFS 2.0 typeNames. Parameter names are case-insensitive.
_LAYER_PARAMS = frozenset({"layers", "query_layers", "layer", "typename", "typenames"})

# WFS feature ids are "<typeName>.<fid>" (e.g. "wetland.42"), and GeoServer resolves
# the type from that prefix when FEATUREID (1.x) / RESOURCEID (2.0) is sent without
# a type name. The prefix is the layer being read, so it is checked like one.
_FEATURE_ID_PARAMS = frozenset({"featureid", "resourceid"})

# Parameters that can read a layer without naming it in any of the above: an SLD
# (inline or fetched by URL) carries its own NamedLayer list, and a stored query
# such as GetFeatureById takes a bare ID. The app never sends these, so they are
# refused outright rather than parsed.
_REFUSED_PARAMS = frozenset({"sld", "sld_body", "storedquery_id"})


def _layer_names(pairs: Iterable[Tuple[str, str]]) -> List[str]:
    names: List[str] = []
    seen = set()
    for key, raw in pairs:
        param = key.strip().lower()
        if param not in _LAYER_PARAMS and param not in _FEATURE_ID_PARAMS:
            continue
        for part in str(raw or "").split(","):
            name = part.strip()
            if param in _FEATURE_ID_PARAMS:
                name = name.rsplit(".", 1)[0] if "." in name else ""
            if name and name not in seen:
                seen.add(name)
                names.append(name)
    return names


def _refused_params(pairs: Iterable[Tuple[str, str]]) -> List[str]:
    pairs = list(pairs)
    keys = {key.strip().lower() for key, _ in pairs}
    refused = keys & _REFUSED_PARAMS
    # A FILTER, or a feature id with no type prefix, sent without any type name
    # leaves GeoServer to pick the layer, so nothing here could be checked.
    if not _layer_names(pairs):
        refused |= keys & ({"filter"} | _FEATURE_ID_PARAMS)
    return sorted(refused)


def _uri_pairs(uri: Optional[str]) -> List[Tuple[str, str]]:
    if not uri:
        return []
    return parse_qsl(urlsplit(uri).query, keep_blank_values=True)


def layer_names_from_params(params: Mapping[str, str]) -> List[str]:
    """Layer names named by an OGC query string, deduped and order-preserving."""
    return _layer_names(params.items())


def layer_names_from_uri(uri: Optional[str]) -> List[str]:
    """Same, for a raw request URI such as nginx's X-Original-URI."""
    return _layer_names(_uri_pairs(uri))


def refused_params_from_params(params: Mapping[str, str]) -> List[str]:
    """OGC parameters that could read a layer the pack check cannot see."""
    return _refused_params(params.items())


def refused_params_from_uri(uri: Optional[str]) -> List[str]:
    """Same, for a raw request URI such as nginx's X-Original-URI."""
    return _refused_params(_uri_pairs(uri))
