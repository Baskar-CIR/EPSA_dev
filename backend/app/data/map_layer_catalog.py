"""
Map layer panel catalog and GeoServer references per country.
Served via CountryPublicConfig.mapLayers and CountryPrivateConfig.geoserverLayers.
"""

from typing import Dict, List

from app.models.map_layers import (
    GeoServerLayerRef,
    MapLayerCatalogNode,
    MapLayerLegendItem,
    MapLayersPublicConfig,
)

US_PANEL_GROUP_IDS = [
    "administrativeAreas",
    "parcels",
    "wetlands",
    "floodHazardZones",
    "conservationEasement",
    "archaeologicalPlaces",
    "criticalHabitat",
    "protectedSpecies",
    "treeCanopyCover",
    "landCover",
    "terrainElevation",
    "electricalData",
    "powerPlants",
    "seiaData",
    "networkConnectivity",
    "nationalRiskIndex",
    "earthquakeHazard",
    "hailRisk",
    "oilAndGasWells",
    "brownfields",
    "dataCenter",
    "soilData",
    "infrastructure",
    "zoning",
    "energyCommunity",
    "lowIncomeCommunities",
    "opportunityZones",
    "sentimentAnalysis",
    "fccFaa",
]


def _us_map_nodes() -> List[MapLayerCatalogNode]:
    return [
        MapLayerCatalogNode(
            id="administrativeAreas",
            title="Administrative Areas",
            category="Administrative",
            hideCheckbox=True,
            tooltip="Administrative areas including state and county borders.",
            dataSource="US Census",
            legendItems=[
                MapLayerLegendItem(label="State Boundary", color="#D97706", isStroke=True, strokeWidth=3),
                MapLayerLegendItem(label="County Boundary", color="#0097b2", isStroke=True, strokeWidth=3),
                MapLayerLegendItem(
                    label="School Districts",
                    color="#ffe6b3",
                    isStroke=True,
                    strokeWidth=3,
                    dasharray="10 6 1 6",
                ),
            ],
            children=[
                MapLayerCatalogNode(
                    id="states",
                    title="States",
                    category="Administrative",
                    layerStateKeys=["states"],
                    legendItems=[
                        MapLayerLegendItem(label="State Boundary", color="#D97706", isStroke=True, strokeWidth=3)
                    ],
                    dataSource="US Census",
                ),
                MapLayerCatalogNode(
                    id="counties",
                    title="Counties",
                    category="Administrative",
                    layerStateKeys=["counties"],
                    legendItems=[
                        MapLayerLegendItem(label="County Boundary", color="#0097b2", isStroke=True, strokeWidth=3)
                    ],
                    dataSource="US Census",
                ),
                MapLayerCatalogNode(
                    id="schoolDistrict",
                    title="School Districts",
                    category="Administrative",
                    layerStateKeys=["schoolDistrict"],
                    dataSource="EDGE",
                ),
                MapLayerCatalogNode(
                    id="authorityHavingJurisdiction",
                    title="Authority Having Jurisdiction",
                    category="Administrative",
                    layerStateKeys=["authorityHavingJurisdiction"],
                    dataSource="US Census",
                ),
            ],
        ),
        MapLayerCatalogNode(
            id="parcels",
            title="Parcels",
            category="Land",
            layerStateKeys=["parcels"],
            dataSource="EPSA",
        ),
        MapLayerCatalogNode(
            id="wetlands",
            title="Wetlands",
            category="Environmental",
            hideCheckbox=True,
            children=[
                MapLayerCatalogNode(
                    id="wetland",
                    title="National Wetlands",
                    category="Environmental",
                    layerStateKeys=["wetland"],
                ),
                MapLayerCatalogNode(
                    id="stateWetland",
                    title="State Wetlands",
                    category="Environmental",
                    layerStateKeys=["stateWetland"],
                ),
            ],
        ),
        MapLayerCatalogNode(
            id="landCover",
            title="Land Cover",
            category="Environmental",
            layerStateKeys=["landCover"],
            tooltip="Annual NLCD land cover classification.",
            dataSource="USGS Annual NLCD Land Cover 2025 (CU C1V2)",
            legendItems=[
                MapLayerLegendItem(label="Open Water", color="#466B9F"),
                MapLayerLegendItem(label="Perennial Ice/Snow", color="#D1DEF8"),
                MapLayerLegendItem(label="Developed, Open Space", color="#DEC5C5"),
                MapLayerLegendItem(label="Developed, Low Intensity", color="#D99282"),
                MapLayerLegendItem(label="Developed, Medium Intensity", color="#EB0000"),
                MapLayerLegendItem(label="Developed, High Intensity", color="#AB0000"),
                MapLayerLegendItem(label="Barren Land", color="#B3AC9F"),
                MapLayerLegendItem(label="Deciduous Forest", color="#68AB5F"),
                MapLayerLegendItem(label="Evergreen Forest", color="#1C5F2C"),
                MapLayerLegendItem(label="Mixed Forest", color="#B5C58F"),
                MapLayerLegendItem(label="Shrub/Scrub", color="#CCB879"),
                MapLayerLegendItem(label="Grassland/Herbaceous", color="#DFDFC2"),
                MapLayerLegendItem(label="Pasture/Hay", color="#DCD939"),
                MapLayerLegendItem(label="Cultivated Crops", color="#AB6C28"),
                MapLayerLegendItem(label="Woody Wetlands", color="#B8D9EB"),
                MapLayerLegendItem(label="Emergent Herbaceous Wetlands", color="#6C9FB8"),
            ],
        ),
        MapLayerCatalogNode(
            id="floodHazardZones",
            title="Flood Hazard Zones",
            category="Environmental",
            layerStateKeys=["flood"],
        ),
        MapLayerCatalogNode(
            id="electricalData",
            title="Electrical Infrastructure",
            category="Infrastructure",
            hideCheckbox=True,
            children=[
                MapLayerCatalogNode(
                    id="transmissionLines",
                    title="Transmission Lines",
                    category="Infrastructure",
                    layerStateKeys=["transmissionLines"],
                ),
                MapLayerCatalogNode(
                    id="distributionLinesGroup",
                    title="Distribution Lines",
                    category="Infrastructure",
                    hideCheckbox=True,
                    tooltip="Solar hosting-capacity lines and BESS charging/discharging lines.",
                    children=[
                        MapLayerCatalogNode(
                            id="distributionLines",
                            title="SOLAR",
                            category="Infrastructure",
                            layerStateKeys=["distributionLines"],
                            legendItems=[
                                MapLayerLegendItem(
                                    label="Hosting Capacity > 0 kW", color="#00FF00"
                                ),
                                MapLayerLegendItem(
                                    label="Hosting Capacity <= 0 kW", color="#FF0000"
                                ),
                            ],
                            dataSource="Distribution Lines from EIA",
                        ),
                        MapLayerCatalogNode(
                            id="bessDistributionLine",
                            title="BESS",
                            category="Infrastructure",
                            layerStateKeys=["bessDistributionLine"],
                            tooltip="BESS distribution lines and network areas in a single purple style. Zoom to level 12 or closer.",
                            legendItems=[
                                MapLayerLegendItem(label="BESS (lines and areas)", color="#7C3AED"),
                            ],
                            dataSource="EPSA",
                        ),
                    ],
                ),
                MapLayerCatalogNode(
                    id="substations",
                    title="Substations",
                    category="Infrastructure",
                    layerStateKeys=["substations"],
                ),
            ],
        ),
        MapLayerCatalogNode(
            id="sentimentAnalysis",
            title="County Sentiment Analysis",
            category="Planning",
            layerStateKeys=["sentimentAnalysis"],
        ),
    ]


def us_map_layers_public() -> MapLayersPublicConfig:
    return MapLayersPublicConfig(panelGroupIds=US_PANEL_GROUP_IDS, nodes=_us_map_nodes())


def _us_geoserver_layers() -> Dict[str, GeoServerLayerRef]:
    return {
        "states": GeoServerLayerRef(layerStateKey="states", geoserverLayer="epsa:state_boundary"),
        "counties": GeoServerLayerRef(layerStateKey="counties", geoserverLayer="epsa:county_boundary"),
        "wetland": GeoServerLayerRef(layerStateKey="wetland", geoserverLayer="epsa:wetland"),
        "flood": GeoServerLayerRef(layerStateKey="flood", geoserverLayer="epsa:floodland"),
        "sentimentAnalysis": GeoServerLayerRef(
            layerStateKey="sentimentAnalysis", geoserverLayer="epsa:sentiment_analysis"
        ),
        "hailRisk": GeoServerLayerRef(layerStateKey="hailRisk", geoserverLayer="epsa:us_hail_risk"),
        "landCover": GeoServerLayerRef(
            layerStateKey="landCover", geoserverLayer="epsa:Annual_NLCD_LndCov_2025_CU_C1V2"
        ),
    }
