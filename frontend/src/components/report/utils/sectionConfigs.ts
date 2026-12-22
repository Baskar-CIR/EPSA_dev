import { wktToGeoJSON } from "@/utils/wktToGeoJSON";
import * as turf from '@turf/turf';
import { Feature, Geometry } from 'geojson';

export interface LayerStyle {
  id: string;
  type: string;
  paint: Record<string, any>;
  layout?: Record<string, any>;
  filter?: any[];
}

export interface LayerGroup {
  sourceId: string;
  layers: LayerStyle[];
}

export type SectionType = 'simple' | 'tabbed-charts' | 'tabbed-screenshots';

export interface TabConfig {
  id: string;
  name: string;
  layerGroups?: LayerGroup[];
  processData?: (
    data: any,
    aoiFeatures: any[]
  ) => { type: "FeatureCollection"; features: any[] }[];
}

export interface SectionConfig {
  id: string;
  tabId: string;
  sectionType?: SectionType; // Optional for now - will be required later
  tabs?: TabConfig[];
  layerGroups?: LayerGroup[];
  processData?: (
    data: any,
    aoiFeatures: any[]
  ) => { type: "FeatureCollection"; features: any[] }[];
}

interface Parcel {
  geometry_wkt: string;
  apn_pin?: string;
  [key: string]: any;
}

interface AOIFeature {
  geometry: any;
  properties: {
    epsaFeatureType: string;
    [key: string]: any;
  };
}

// Configuration for executive summary and land ownership
export const SECTION_CONFIGS: SectionConfig[] = [
  {
    id: "executive_summary",
    tabId: "executive-summary",
    sectionType: "simple",
    // No special layers needed for executive summary
  },
  {
    id: "battery_sizing",
    tabId: "battery-sizing",
    sectionType: "simple",
    // Three sources: cores, roads, fence
    layerGroups: [
      {
        sourceId: "battery-layout-cores-source",
        layers: [
          {
            id: "battery-layout-cores-fill",
            type: "fill",
            paint: {
              "fill-color": "#2563EB", // same as panel cores
              "fill-opacity": 0.4
            }
          },
          {
            id: "battery-layout-cores-outline",
            type: "line",
            paint: {
              "line-color": "#1E40AF",
              "line-width": 1.5
            }
          }
        ]
      },
      {
        sourceId: "battery-layout-roads-source",
        layers: [
          {
            id: "battery-layout-roads-fill",
            type: "fill",
            paint: {
              "fill-color": "#9CA3AF",
              "fill-opacity": 0.35
            }
          }
        ]
      },
      {
        sourceId: "battery-layout-fence-source",
        layers: [
          {
            id: "battery-layout-fence-line",
            type: "line",
            paint: {
              "line-color": "#10B981",
              "line-width": 2
            }
          }
        ]
      }
    ],
    processData: (data: any) => {
      const layout = data?.layout_geojson;
      const features = Array.isArray(layout?.features) ? layout.features : [];
      const cores = features.filter((f: any) => f?.properties?.type === 'core');
      const roads = features.filter((f: any) => f?.properties?.type === 'roads');
      const fence = features.filter((f: any) => f?.properties?.type === 'fence');
      return [
        { type: "FeatureCollection", features: cores },
        { type: "FeatureCollection", features: roads },
        { type: "FeatureCollection", features: fence }
      ];
    }
  },
  {
    id: "land_ownership_details",
    tabId: "land-ownership-details",
    sectionType: "simple",
    layerGroups: [
      {
        sourceId: "parcel-boundaries-source",
        layers: [
          {
            id: "parcel-boundaries-fill",
            type: "fill",
            paint: {
              "fill-color": "#FF8C00",
              "fill-opacity": 0.2,
            },
          },
          {
            id: "parcel-boundaries-line",
            type: "line",
            paint: {
              "line-color": "#FF8C00",
              "line-width": 3,
              "line-opacity": 0.8,
            },
          },
          {
            id: "parcel-labels",
            type: "symbol",
            paint: {
              "text-color": "#333333",
              "text-halo-color": "#FFFFFF",
              "text-halo-width": 2,
            },
            layout: {
              "text-field": [
                "format",
                ["concat", "P", ["get", "parcel_number"]],
                {
                  "font-scale": 1.2,
                  "text-font": [
                    "literal",
                    ["Open Sans Bold", "Arial Unicode MS Bold"],
                  ],
                },
                "\n",
                {},
                ["concat", ["get", "acres"], " ac"],
                {
                  "font-scale": 0.9,
                  "text-font": [
                    "literal",
                    ["Open Sans Regular", "Arial Unicode MS Regular"],
                  ],
                },
              ],
              "text-size": 12,
              "text-anchor": "center",
              "text-offset": [0, 0],
              "text-allow-overlap": false,
              "text-ignore-placement": false,
            },
          },
        ],
      },
      {
        sourceId: "user-boundaries-source",
        layers: [
          {
            id: "user-boundaries-fill",
            type: "fill",
            paint: {
              "fill-color": "#0066CC",
              "fill-opacity": 0.2,
            },
          },
          {
            id: "user-boundaries-line",
            type: "line",
            paint: {
              "line-color": "#0066CC",
              "line-width": 3,
              "line-opacity": 0.8,
            },
          },
        ],
      },
    ],
    processData: (data: { parcels: Parcel[] }, aoiFeatures: AOIFeature[]) => {
      // parcel_number must match the UI's "Parcel N" (1-based over the FULL parcels
      // list) and the backend screenshot numbering, so the live-map highlight lines
      // up with the selected parcel. Number first, then drop ones without geometry.
      const parcelFeatures = (data.parcels || [])
        .map((parcel, index) => ({ parcel, parcelNumber: index + 1 }))
        .filter(({ parcel }) => parcel.geometry_wkt)
        .map(({ parcel, parcelNumber }) => {
          try {
            const geoJSON = wktToGeoJSON(parcel.geometry_wkt);
            return {
              type: "Feature",
              geometry: geoJSON.geometry,
              properties: {
                ...parcel,
                parcel_number: parcelNumber,
                boundaryType: "parcel",
              },
            };
          } catch (error) {
            console.error(
              `❌ WKT to GeoJSON conversion failed for parcel ${parcelNumber}:`,
              error
            );
            return null;
          }
        })
        .filter(Boolean);

      const userBoundaryFeatures = aoiFeatures
        .filter(
          (feature) =>
            feature.geometry && feature.properties.epsaFeatureType === "aoi"
        )
        .map((feature) => ({
          type: "Feature",
          geometry: feature.geometry,
          properties: {
            ...feature.properties,
            boundaryType: "user",
          },
        }));

      return [
        { type: "FeatureCollection", features: parcelFeatures },
        { type: "FeatureCollection", features: userBoundaryFeatures },
      ];
    },
  },
  {
    id: "constraint_map_analysis",
    tabId: "constraint-map-analysis",
    sectionType: "simple",
    layerGroups: [
      {
        sourceId: "constraints-source",
        layers: [
          {
            id: "constraints-fill",
            type: "fill",
            paint: {
              "fill-color": ["get", "fillColor"],
              "fill-opacity": ["get", "fillOpacity"],
            },
          },
          {
            id: "constraints-line",
            type: "line",
            paint: {
              "line-color": ["get", "strokeColor"],
              "line-width": ["get", "strokeWidth"],
            },
          },
        ],
      },
    ],
    processData: (data: { geojson?: { features?: any[] } }) => {
      const CONSTRAINT_COLORS: Record<string, { fill: string; fillOpacity: number; stroke: string; strokeWidth: number }> = {
        buildable:        { fill: '#FF8C00', fillOpacity: 0.5, stroke: '#FF8C00', strokeWidth: 2 },
        federalWetlands:  { fill: '#0066CC', fillOpacity: 0.6, stroke: '#0066CC', strokeWidth: 1 },
        localWetlands:    { fill: '#66B2FF', fillOpacity: 0.6, stroke: '#66B2FF', strokeWidth: 1 },
        floodlands:       { fill: '#87CEEB', fillOpacity: 0.5, stroke: '#87CEEB', strokeWidth: 1 },
        waterBodies:      { fill: '#0E7490', fillOpacity: 0.6, stroke: '#0A5566', strokeWidth: 1 },
        buildings:        { fill: '#696969', fillOpacity: 0.6, stroke: '#696969', strokeWidth: 1 },
        roads:            { fill: 'transparent', fillOpacity: 0, stroke: '#FFFFFF', strokeWidth: 2 },
        transmission:     { fill: 'transparent', fillOpacity: 0, stroke: '#FF4500', strokeWidth: 2 },
        treeCanopy:       { fill: '#228B22', fillOpacity: 0.5, stroke: '#228B22', strokeWidth: 1 },
        exclusion:        { fill: '#FF6B6B', fillOpacity: 0.5, stroke: '#FF6B6B', strokeWidth: 1 },
        boundarySetback:  { fill: '#FFA500', fillOpacity: 0.3, stroke: '#FFA500', strokeWidth: 1 },
      };

      const constraintFeatures = (data?.geojson?.features || []).map((feature: any) => {
        const props = feature.properties || {};
        const cType = props.constraintType || '';
        const colors = CONSTRAINT_COLORS[cType];

        return {
          type: "Feature",
          geometry: feature.geometry,
          properties: {
            ...props,
            fillColor: props.fillColor || colors?.fill || "transparent",
            fillOpacity: props.fillOpacity ?? colors?.fillOpacity ?? 0,
            strokeColor: props.strokeColor || colors?.stroke || "transparent",
            strokeWidth: props.strokeWidth ?? colors?.strokeWidth ?? 0,
          },
        };
      });
      return [{ type: "FeatureCollection", features: constraintFeatures }];
    },
  },
  {
    id: "topography",
    tabId: "topography",
    sectionType: "simple",
    layerGroups: [
      {
        sourceId: "topography-source",
        layers: [
          {
            id: "slope-fill",
            type: "fill",
            paint: {
              "fill-color": [
                "match",
                ["get", "slopeType"],
                "lt10", "#32CD32",    // Light green for slopes < 10%
                "gt10to15", "#FFD700",  // Yellow for slopes 10-15%
                "gt15", "#FF0000",    // Red-orange for slopes > 15%
                "#808080"  // Default gray
              ],
              "fill-opacity": 1
            }
          },
          {
            id: "slope-labels",
            type: "symbol",
            paint: {
              "text-color": "#333333",
              "text-halo-color": "#FFFFFF",
              "text-halo-width": 2
            },
            layout: {
              "text-field": [
                "match",
                ["get", "slopeType"],
                "lt10", "< 10%",
                "gt10to15", "10-15%",
                "gt15", "> 15%",
                ""
              ],
              "text-size": 12,
              "text-anchor": "center",
              "text-allow-overlap": false,
              "text-ignore-placement": false
            }
          }
        ]
      }
    ],
    processData: (data: any) => {
      // Process each slope category and combine into one feature collection
      const processFeatures = (features: any[], slopeType: string) => {
        return features.map((feature: any) => ({
          type: "Feature",
          geometry: feature.geometry,
          properties: {
            ...feature.properties,
            slopeType
          }
        }));
      };

      const allFeatures = [
        ...processFeatures(data.lt10?.features || [], "lt10"),
        ...processFeatures(data.gt10to15?.features || [], "gt10to15"),
        ...processFeatures(data.gt15?.features || [], "gt15")
      ];

      return [{ type: "FeatureCollection", features: allFeatures }];
    }
  },
  {
    id: "zoning",
    tabId: "zoning",
    sectionType: "simple",
    layerGroups: [
      {
        sourceId: "zoning-source",
        layers: [
          {
            id: "zoning-fill",
            type: "fill",
            paint: {
              "fill-color": ["get", "zoneColor"],
              "fill-opacity": 0.7
            }
          },
          {
            id: "zoning-line",
            type: "line",
            paint: {
              "line-color": "#000000",
              "line-width": 1,
              "line-opacity": 0.5
            }
          },
          {
            id: "zoning-labels",
            type: "symbol",
            paint: {
              "text-color": "#000000",
              "text-halo-color": "#FFFFFF",
              "text-halo-width": 2
            },
            layout: {
              "text-field": [
                "format",
                ["get", "zoneCode"],
                { "font-scale": 1.2 },
                "\n",
                {},
                ["get", "zoneType"],
                { "font-scale": 0.8 }
              ],
              "text-size": 12,
              "text-anchor": "center",
              "text-allow-overlap": false,
              "text-ignore-placement": false,
              "text-max-width": 8
            }
          }
        ]
      }
    ],
    processData: (data: any) => {
      const zoningFeatures = data?.geojson?.features?.map((feature: any) => ({
        type: "Feature",
        geometry: feature.geometry,
        properties: {
          ...feature.properties,
          zoneColor: feature.properties.color || "#A2A2A2",
          zoneCode: feature.properties.zone_code || "",
          zoneName: feature.properties.zone_name || "",
          zoneType: feature.properties.zone_type || ""
        }
      })) || [];

      return [{ type: "FeatureCollection", features: zoningFeatures }];
    }
  },
  {
    id: "hurricanes",
    tabId: "hurricanes",
    sectionType: "simple",
    layerGroups: [
      {
        sourceId: "hurricane-buffer-source",
        layers: [
          {
            id: "hurricane-buffer-line",
            type: "line",
            paint: {
              "line-color": "#FFFF00",
              "line-width": 2,
              "line-opacity": 0.8,
              "line-dasharray": [2, 2]
            }
          }
        ]
      }
    ],
    processData: (_data: any, aoiFeatures: AOIFeature[]) => {
      // Use all features as AOI features

      if (!aoiFeatures || aoiFeatures.length === 0) {
        return [{ type: "FeatureCollection", features: [] }];
      }

      try {
        // Convert all AOI features to GeoJSON Features
        const aoiGeoJSONFeatures: Feature<Geometry>[] = aoiFeatures.map(feature => ({
          type: "Feature",
          geometry: feature.geometry,
          properties: feature.properties
        }));

        // Create a feature collection from all AOI features
        const aoiFeatureCollection = {
          type: "FeatureCollection" as const,
          features: aoiGeoJSONFeatures
        };

        // Calculate center point of all AOI features combined
        const center = turf.center(aoiFeatureCollection);
        
        // Convert 30 nautical miles to kilometers (1 nautical mile = 1.852 kilometers)
        const bufferDistanceKm = 30 * 1.852;
        
        // Create buffer (turf uses kilometers by default)
        const buffer = turf.buffer(center, bufferDistanceKm, {
          units: 'kilometers',
          steps: 64 // Number of steps to approximate the circle
        });

        // Ensure buffer was created successfully
        if (!buffer) {
          throw new Error("Failed to create buffer");
        }

        // Calculate bounds of the buffer for map fitting
        const bounds = turf.bbox(buffer);

        return [{
          type: "FeatureCollection",
          features: [{
            type: "Feature",
            geometry: buffer.geometry,
            properties: {
              bufferType: "hurricane-30nm",
              description: "30 Nautical Mile Buffer",
              bounds // Store bounds in properties for map fitting
            }
          }]
        }];
      } catch (error) {
        console.error("Error creating hurricane buffer:", error);
        return [{ type: "FeatureCollection", features: [] }];
      }
    }
  },
  // Tabbed sections with screenshots
  {
    id: "electrical",
    tabId: "electrical",
    sectionType: "tabbed-screenshots",
    tabs: [
      {
        id: "service-territory",
        name: "Service Territory"
      },
      {
        id: "electricity-price",
        name: "Average Electricity Price"
      },
      {
        id: "interconnection",
        name: "Interconnection Queue"
      },
      {
        id: "distribution",
        name: "Distribution Lines — Solar"
      },
      {
        id: "distribution-bess",
        name: "BESS Distribution Lines"
      },
      {
        id: "transmission",
        name: "Transmission Lines"
      },
      {
        id: "substations",
        name: "Substations"
      }
    ]
  },
  {
    id: "power_plants",
    tabId: "power-plants",
    sectionType: "tabbed-screenshots",
    tabs: [
      { id: "power-plants", name: "Power Plants" }
    ]
  },
  {
    id: "aviation_communication_compliance",
    tabId: "aviation-communication-compliance",
    sectionType: "tabbed-screenshots",
    tabs: [
      { id: "aviation-communication-compliance", name: "FAA" },
      { id: "fcc", name: "FCC" },
      { id: "faa-notice-criteria", name: "FAA Notice Criteria" }
    ]
    },
    {
    id: "existing_datacenters",
    tabId: "existing-datacenters",
    sectionType: "tabbed-screenshots",
    tabs: [
      { id: "existing-datacenters", name: "Existing Datacenters" }
    ]
  },
  {
    id: "gas_pipelines",
    tabId: "gas-pipelines",
    sectionType: "tabbed-screenshots",
    tabs: [
      { id: "gas-pipelines", name: "Gas Pipelines" }
    ]
  },
  {
    id: "waterbodies",
    tabId: "nearby-water-body",
    sectionType: "tabbed-screenshots",
    tabs: [
      { id: "nearby-water-body", name: "Water Bodies" }
    ]
  },
  {
    id: "water_wells",
    tabId: "water-wells",
    sectionType: "tabbed-screenshots",
    tabs: [
      { id: "water-wells", name: "Water Wells" }
    ]
  },
  {
    id: "quality_of_life",
    tabId: "quality-of-life",
    sectionType: "tabbed-screenshots",
    tabs: [
      { id: "quality-of-life", name: "Quality of Life" }
    ]
  },
  {
    id: "fiber_optics",
    tabId: "fiber-optics",
    sectionType: "tabbed-screenshots",
    tabs: [
      { id: "fiber-optics", name: "Fiber Optics" }
    ]
  },
  {
    id: "environmental_due_diligence",
    tabId: "environmental-due-diligence",
    sectionType: "tabbed-screenshots",
    tabs: [
      {
        id: "federal-wetlands",
        name: "Federal Wetlands"
      },
      {
        id: "state-wetlands",
        name: "State Wetlands"
      },
      {
        id: "fema",
        name: "FEMA"
      },
      {
        id: "te-species",
        name: "T&E Species"
      },
      {
        id: "archaeological",
        name: "Archaeological"
      },
      {
        id: "conservation",
        name: "Conservation"
      },
      {
        id: "land-cover",
        name: "Land Cover"
      },
      { id: "state-species", name: "State T&E Species" },
      { id: "mining", name: "Mining & Minerals" },
      { id: "oil-gas-wells", name: "Oil & Gas Wells" }
    ]
  },
  {
    // Only the two wind maps draw on the live map (one per Risk Category); the other tabs show the site.
    id: "meteorology_assessment",
    tabId: "wind-zone",
    sectionType: "tabbed-screenshots",
    tabs: [
      { id: "wind-zone", name: "Wind Hazard Zone" },
      { id: "wind-zone-alt", name: "Wind Hazard Zone (second Risk Category)" },
      { id: "wind", name: "Wind Analysis" },
      { id: "temperature", name: "Temperature" },
      { id: "precipitation", name: "Precipitation" },
      { id: "clear-days", name: "Clear Sunny Days" },
      { id: "seismic-hazard", name: "Seismic Hazard Zone" },
      { id: "national-risk-index", name: "National Risk Index" }
    ]
  },
  {
    id: "protected_species_analysis",
    tabId: "protected-species-analysis",
    sectionType: "tabbed-screenshots",
    tabs: [
      {
        id: "protected-species-analysis",
        name: "Protected Species Analysis"
      }
    ],
    layerGroups: [
      {
        sourceId: "protected-species-analysis-source",
        layers: [
          {
            id: "protected-species-analysis-buffer",
            type: "line",
            filter: ['==', ['get', 'isBuffer'], true],
            paint: {
              "line-color": "#FF0000",
              "line-width": 4,
              "line-dasharray": [2, 2],
              "line-opacity": 0.8,
            },
          },
        ],
      },
    ],
    processData: (data: any, _aoiFeatures: AOIFeature[]) => {
      // Process species data for map display
      const speciesFeatures = data?.species?.map((species: any) => ({
        type: "Feature",
        geometry: species.geometry || null,
        properties: {
          ...species.properties,
          fillColor: species.properties?.fillColor || "#FF0000",
          strokeColor: species.properties?.strokeColor || "#800000",
          isBuffer: false, // Mark as non-buffer feature
        },
      })) || [];
      
      return [{ type: "FeatureCollection", features: speciesFeatures }];
    },
  },
  {
    id: "soil_survey",
    tabId: "soil-survey",
    sectionType: "tabbed-screenshots",
    tabs: [
      {
        id: "soil-analysis",
        name: "Soil Analysis"
      },
      {
        id: "corrosivity",
        name: "Corrosivity"
      },
      {
        id: "ph",
        name: "PH"
      },
      {
        id: "hydric",
        name: "Hydric"
      },
      {
        id: "hydrologic_group",
        name: "Hydrologic Soil Group"
      },
      {
        id: "kfactor",
        name: "K-Factor"
      },
      {
        id: "flooding",
        name: "Flooding Frequency"
      }
      ,
      {
        id: "water_table",
        name: "Depth to Water Table"
      },
      {
        id: "bedrock_depth",
        name: "Depth to Bedrock"
      }
      ,
      {
        id: "farmland_classification",
        name: "Farmland Classification"
      }
    ]
  },
  {
    id: "financial_incentives",
    tabId: "financial-incentives",
    sectionType: "tabbed-screenshots",
    tabs: [
      {
        id: "low-income",
        name: "Low-Income Community Analysis"
      },
      {
        id: "energy-community",
        name: "Energy Community Analysis"
      },
      {
        id: "opportunity-zones",
        name: "CDFI Opportunity Zones"
      }
    ]
  }

];
