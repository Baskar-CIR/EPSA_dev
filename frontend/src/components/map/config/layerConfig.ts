import { LayerConfig } from '../types';
import { GEOSERVER_BASE_URL as GEOSERVER_URL } from '@/lib/geoserver';
import {
  incentiveFillColor,
  INCENTIVES_FILL_LAYER_ID,
  INCENTIVES_OUTLINE_LAYER_ID,
  INCENTIVES_SOURCE_ID,
} from '../stateIncentives';
// State Energy Incentives (Market Intelligence → Incentives). Data is loaded from
// /state-incentives/map/geojson when the layer is turned on (see stateIncentives.ts).
const INCENTIVES_LAYER: LayerConfig = {
  id: INCENTIVES_SOURCE_ID,
  source: {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
    attribution: 'State energy incentives © EPSA',
  },
  layers: [
    {
      id: INCENTIVES_FILL_LAYER_ID,
      type: 'fill',
      source: INCENTIVES_SOURCE_ID,
      paint: {
        'fill-color': incentiveFillColor(),
        'fill-opacity': 0.6,
      },
    },
    {
      id: INCENTIVES_OUTLINE_LAYER_ID,
      type: 'line',
      source: INCENTIVES_SOURCE_ID,
      paint: {
        'line-color': '#1F2937',
        'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.5, 8, 1.5],
        'line-opacity': 0.7,
      },
    },
  ],
};
const buildWfsGeoJsonUrl = (wfsBaseUrl: string, typeName: string) => {
  const baseUrl = wfsBaseUrl.split('?')[0];
  // Consider &srsName=EPSG:3857 if GeoServer can output GeoJSON in Web Mercator directly for better Mapbox performance
  return `${baseUrl}?service=WFS&version=1.0.0&request=GetFeature&typeName=${typeName}&outputFormat=application/json`;
};
export const LAYER_CONFIGS: Record<string, LayerConfig> = {
  parcels: {
    id: 'parcels',
    source: {
      type: 'vector',
      tiles: [
        // Free fields (no extra tile quota): county_name, state_abbr, muni_name, latitude, longitude
        // Paid fields (+1 tile quota each): owner, parcel_id
        'https://epsa.app/backend/api/v1/geoprocessing/secure-reportall-tiles/{z}/{x}/{y}?outFields=owner,parcel_id,county_name,state_abbr,muni_name'
      ],
      minzoom: 13,
      maxzoom: 17,
      promoteId: {
        'parcels': 'robust_id'
      }
    },
    // ALTERNATIVE: Use Feature Service to eliminate slicing (higher API usage)
    // source: {
    //   type: 'geojson',
    //   data: {
    //     type: 'FeatureCollection',
    //     features: []
    //   }
    // },
    layers: [
      {
        id: 'parcels-fill',
        type: 'fill',
        source: 'parcels',
        'source-layer': 'parcels',
        paint: {
          'fill-outline-color': 'transparent',
          'fill-color':'transparent',
          'fill-opacity': 0.3
        }
      },
      {
        id: 'parcels-line',
        type: 'line',
        source: 'parcels',
        'source-layer': 'parcels',
        paint: {
          'line-width': 3,
          'line-color': [
            'case',
            ['boolean', ['feature-state', 'selected'], false],
            '#FF8C00',
            '#FF8C00'
          ]
        }
      },
      {
        id: 'parcels-label',
        type: 'symbol',
        source: 'parcels',
        'source-layer': 'parcels',
        minzoom: 14,
        layout: {
          'text-field': ['coalesce', ['get', 'owner'], ''],
          'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            16, 10,
            17, 12
          ],
          'text-allow-overlap': false,
          'text-ignore-placement': false
        },
        paint: {
          'text-color': '#ebd834',
          'text-halo-color': '#0f0f0f',
          'text-halo-width': 2,
          'text-halo-blur': 0.5
        }
      }
    ]
  },
  broadband: {
    id: 'broadband',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:fiber_optics_data'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 10,
      maxzoom: 18,
      attribution: 'FCC Fiber Broadband © EPSA'
    },
    layers: [
      {
        id: 'broadband-layer',
        type: 'raster',
        source: 'broadband',
        paint: {
          'raster-opacity': 0.7
        }
      }
    ]
  },
  oilAndGasWells: {
    id: 'oil-and-gas-wells',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      cluster: true,
      clusterRadius: 40,
      clusterMaxZoom: 12,
      attribution: 'Oil & Gas Wells © EPSA'
    },
    layers: [
      // Cluster circles
      {
        id: 'oil-and-gas-wells-clusters',
        type: 'circle',
        source: 'oil-and-gas-wells',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#915b2f',
          'circle-radius': [
            'step', ['get', 'point_count'],
            12, 50, 18, 200, 24
          ],
          'circle-opacity': 0.7
        }
      },
      // Cluster count labels
      {
        id: 'oil-and-gas-wells-cluster-count',
        type: 'symbol',
        source: 'oil-and-gas-wells',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-size': 12,
          'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular']
        },
        paint: {
          'text-color': '#ffffff'
        }
      },
      {
        id: 'oil-and-gas-wells-layer',
        type: 'symbol',
        source: 'oil-and-gas-wells',
        filter: ['!', ['has', 'point_count']],
        minzoom: 5,
        layout: {
          'icon-image': 'power_oilwell',
          'icon-size': 0.5,
          'icon-allow-overlap': false,
          'icon-ignore-placement': true
        },
        paint: {
          'icon-opacity': 0.95
        }
      }
    ]
  },
  wetland: {
    id: 'wetland',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`+
        'SERVICE=WMS' +
        '&VERSION=1.1.0' +
        '&REQUEST=GetMap' +
        '&FORMAT=image/png' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:wetland' +
        '&WIDTH=256' +
        '&HEIGHT=256' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 256,
      minzoom: 10,
      maxzoom: 18,
      attribution: 'Wetlands data © FWS National Wetlands Inventory'
    },
    layers: [
      {
        id: 'wetland-layer',
        type: 'raster',
        source: 'wetland',
        paint: {
          'raster-opacity': 0.7
        }
      }
    ]
  },
  waterBodies: {
    id: 'water-bodies',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:waterbodies' +
        '&WIDTH=256' +
        '&HEIGHT=256' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 256,
      minzoom: 10,
      maxzoom: 18,
      attribution: 'Water Bodies © EPSA'
    },
    layers: [
      {
        id: 'water-bodies-layer',
        type: 'raster',
        source: 'water-bodies',
        paint: {
          'raster-opacity': 0.7
        }
      }
    ]
  },
  flood: {
    id: 'flood',
    source: {
      type: 'raster',
       tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&REQUEST=GetMap'
        + '&VERSION=1.1.0'
        + '&LAYERS=epsa:floodland'
        + '&STYLES='
        + '&FORMAT=image/png'
        + '&TRANSPARENT=true'
        + '&HEIGHT=256'
        + '&WIDTH=256'
        + '&CRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 10,
      maxzoom: 18,
      attribution: 'Flood hazard data © FEMA'
    },
    layers: [
      {
        id: 'flood-layer',
        type: 'raster',
        source: 'flood',
        paint: {
          'raster-opacity': 0.7
        }
      }
    ]
  },
  hillshade: {
    id: 'hillshade',
    source: {
      type: 'raster',
      tiles: [
        'https://elevation.nationalmap.gov/arcgis/services/3DEPElevation/ImageServer/WMSServer'
        + '?SERVICE=WMS'
        + '&REQUEST=GetMap'
        + '&VERSION=1.3.0'
        + '&LAYERS=3DEPElevation:Hillshade Gray'
        + '&STYLES='
        + '&FORMAT=image/png'
        + '&TRANSPARENT=true'
        + '&HEIGHT=256'
        + '&WIDTH=256'
        + '&CRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 256,
      minzoom: 0,
      maxzoom: 18,
      attribution: 'Hillshade © USGS 3DEP'
    },
    layers: [
      {
        id: 'hillshade-layer',
        type: 'raster',
        source: 'hillshade',
        paint: {
          'raster-opacity': 1.0
        }
      }
    ]
  },
  contours: {
    id: 'contours',
    source: {
      type: 'raster',
      tiles: [
        'https://elevation.nationalmap.gov/arcgis/services/3DEPElevation/ImageServer/WMSServer'
        + '?SERVICE=WMS'
        + '&REQUEST=GetMap'
        + '&VERSION=1.3.0'
        + '&layers=3DEPElevation%3AContour%2025'
        + '&STYLES='
        + '&FORMAT=image/png'
        + '&TRANSPARENT=true'
        + '&width=256'
        + '&height=256'
        + '&CRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 256,
      minzoom: 0,
      maxzoom: 18,
      attribution: 'Contours © USGS 3DEP'
    },
    layers: [
      {
        id: 'contours-layer',
        type: 'raster',
        source: 'contours',
        paint: {
          'raster-opacity': 1.0
        }
      }
    ]
  },
  slopeMap: {
    id: 'slope-map',
    source: {
      type: 'raster',
      tiles: [
        'https://elevation.nationalmap.gov/arcgis/services/3DEPElevation/ImageServer/WMSServer'
        + '?SERVICE=WMS'
        + '&REQUEST=GetMap'
        + '&VERSION=1.3.0'
        + '&layers=3DEPElevation%3ASlope%20Map'
        + '&STYLES='
        + '&FORMAT=image/png'
        + '&TRANSPARENT=true'
        + '&width=256'
        + '&height=256'
        + '&CRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 256,
      minzoom: 0,
      maxzoom: 18,
      attribution: 'USGS Slope © USGS 3DEP'
    },
    layers: [
      {
        id: 'slope-map-layer',
        type: 'raster',
        source: 'slope-map',
        paint: {
          'raster-opacity': 0.7
        }
      }
    ]
  },
  usgsTopo: {
    id: 'usgs-topo',
    source: {
      type: 'raster',
      tiles: [
        'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}'
      ],
      tileSize: 256,
      minzoom: 0,
      maxzoom: 16,
      attribution: 'USGS Topo © USGS'
    },
    layers: [
      {
        id: 'usgs-topo-layer',
        type: 'raster',
        source: 'usgs-topo',
        paint: {
          'raster-opacity': 1.0
        }
      }
    ]
  },
  treeCanopyCover: {
    id: 'tree-canopy-cover',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms`
        + '?SERVICE=WMS'
        + '&REQUEST=GetMap'
        + '&VERSION=1.1.0'
        + '&LAYERS=epsa:nlcd_tcc_conus_wgs84'
        + '&FORMAT=image/png'
        + '&TRANSPARENT=true'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 0,
      maxzoom: 18,
      attribution: 'Tree Canopy Cover © USDA Forest Service'
    },
    layers: [
      {
        id: 'tree-canopy-cover-layer',
        type: 'raster',
        source: 'tree-canopy-cover',
        paint: {
          'raster-opacity': 0.7
        }
      }
    ]
  },
  landCover: {
    id: 'land-cover',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms`
        + '?SERVICE=WMS'
        + '&REQUEST=GetMap'
        + '&VERSION=1.1.0'
        + '&LAYERS=epsa:Annual_NLCD_LndCov_2025_CU_C1V2'
        + '&STYLES=epsa:usa_land_cover'
        + '&FORMAT=image/png'
        + '&TRANSPARENT=true'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 0,
      maxzoom: 18,
      attribution: 'Land Cover © USGS Annual NLCD 2025'
    },
    layers: [
      {
        id: 'land-cover-layer',
        type: 'raster',
        source: 'land-cover',
        paint: {
          'raster-opacity': 0.75
        }
      }
    ]
  },
  stateWetland: {
    id: 'state-wetland',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms`
        + '?SERVICE=WMS'
        + '&REQUEST=GetMap'
        + '&VERSION=1.1.0'
        + '&LAYERS=epsa:state_wetlands'
        + '&FORMAT=image/png'
        + '&TRANSPARENT=true'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 10,
      maxzoom: 18,
      attribution: 'State Wetlands Data'
    },
    layers: [
      {
        id: 'stateWetland-layer',
        type: 'raster',
        source: 'stateWetland',
        paint: {
          'raster-opacity': 0.85
        }
      }
    ]
  },
   substations: {
    id: 'substations',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'Substation © EPSA'
    },
    layers: [
      {
        id: 'substations-layer',
        type: 'fill',
        source: 'substations',
        minzoom: 10,
        paint: {
          'fill-color': '#FF0000',
          'fill-opacity': 0.4,
          'fill-outline-color': '#000000'
        }
      },
      {
        id: 'substations-centroid',
        type: 'symbol',
        source: 'substations',
        minzoom: 5,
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
          'text-color': '#FF0000',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 1.5
        }
      },
      {
        id: 'substations-labels',
        type: 'symbol',
        source: 'substations',
        minzoom: 10,
        layout: {
          'text-field': ['coalesce', ['get', 'name'], ''],
          'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            10, 10,
            14, 12,
            16, 14
          ],
          'text-anchor': 'top',
          'text-offset': [0, 1.0],
          'text-allow-overlap': false,
          'text-ignore-placement': false
        },
        paint: {
          'text-color': '#000000',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 2,
          'text-halo-blur': 0.5
        }
      }
    ]
  },
  nced: {
    id: 'nced',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:nced' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 4,
      maxzoom: 18,
      attribution: 'NCED Data © 2022 Trust for Public Land'
    },
    layers: [
      {
        id: 'nced-layer',
        type: 'raster',
        source: 'nced',
        paint: {
          'raster-opacity': 0.85
        }
      }
    ]
  },
  schoolDistrict: {
    id: 'school-district',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:school_district_boundary' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 10,
      maxzoom: 18,
      attribution: 'School District Data © EDGE'
    },
    layers: [
      {
        id: 'school-district-layer',
        type: 'raster',
        source: 'school-district',
      }
    ]
  },

  states: {
    id: 'states',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:state_boundary' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 1,
      maxzoom: 18,
      attribution: 'State Boundary Data © US Geological Survey'
    },
    layers: [
      {
        id: 'states-layer',
        type: 'raster',
        source: 'states',
      }
    ]
  },

  counties: {
  id: 'counties',
  source: {
    type: 'raster',
    tiles: [
      `${GEOSERVER_URL}/wms?` +
      'SERVICE=WMS' +
      '&VERSION=1.1.1' +
      '&REQUEST=GetMap' +
      '&FORMAT=image%2Fpng' +
      '&TRANSPARENT=true' +
      '&STYLES=' +
      '&LAYERS=epsa:county_boundary' +
      '&WIDTH=512' +
      '&HEIGHT=512' +
      '&SRS=EPSG:3857' +
      '&BBOX={bbox-epsg-3857}'
    ],
    tileSize: 512,
    minzoom: 0,
    maxzoom: 18,
    attribution: 'State Boundary Data © US Geological Survey'
  },
  layers: [
    {
      id: 'counties-layer',
      type: 'raster',
      source: 'counties',
    }
  ]
},

archaeologicalPlaces: {
    id: 'archaeological-places', // Source ID
    source: {
      type: 'geojson',
      data: buildWfsGeoJsonUrl(
        `${GEOSERVER_URL}/wfs`,
        'epsa:nrhp'
      ),
      attribution: 'National Register of Historic Places © National Park Service'
    },
    layers: [
      // --- POINT LAYERS ---
      // Point: is_nhl = 'X' (NHL Listed)
      {
        id: 'archaeological-places-nhl-point',
        type: 'circle',
        source: 'archaeological-places',
        filter: [
          'all',
          ['==', ['geometry-type'], 'Point'], // Filter for Point geometries (Alternative correct way)
          ['==', ['get', 'is_nhl'], 'X'] // Filter for is_nhl = 'X'
        ],
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10, 4,
            15, 8
          ],
          'circle-color': '#0000FF', // Blue
          'circle-opacity': 0.8,
          'circle-stroke-width': 0.5,
          'circle-stroke-color': '#FFFFFF'
        },
        minzoom: 4
      },
      // Point: is_nhl IS NULL (property missing) AND status = 'Listed' (Not NHL Listed but NRHP)
      {
        id: 'archaeological-places-listed-point',
        type: 'circle',
        source: 'archaeological-places',
        filter: [
          'all',
          ['==', ['geometry-type'], 'Point'], // Filter for Point geometries
          ['==', ['get', 'status'], 'Listed'],
          ['any',
            ['!', ['has', 'is_nhl']],        // Property is missing
            ['==', ['get', 'is_nhl'], null], // OR Property is null
            ['==', ['get', 'is_nhl'], 'Null'] // OR Property is the string 'Null' (if applicable)
          ]
        ],
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10, 4,
            15, 8
          ],
          'circle-color': '#FFA500', // Orange
          'circle-opacity': 0.8,
          'circle-stroke-width': 1,
          'circle-stroke-color': '#FFFFFF'
        },
        minzoom: 4
      },
      // Point: is_nhl IS NULL (property missing) AND status = 'Removed' (Not NHL Listed and Removed)
      {
        id: 'archaeological-places-removed-point',
        type: 'circle',
        source: 'archaeological-places',
        filter: [
          'all',
          ['==', ['geometry-type'], 'Point'], // Filter for Point geometries
          ['==', ['get', 'status'], 'Removed'],
           ['any',
            ['!', ['has', 'is_nhl']],        // Property is missing
            ['==', ['get', 'is_nhl'], null], // OR Property is null
            ['==', ['get', 'is_nhl'], 'Null'] // OR Property is the string 'Null' (if applicable)
          ]
        ],
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10, 4,
            15, 8
          ],
          'circle-color': '#FF0000', // Red
          'circle-opacity': 0.8,
          'circle-stroke-width': 1,
          'circle-stroke-color': '#FFFFFF'
        },
        minzoom: 4
      },

      // --- POLYGON LAYERS ---
      // Polygon: is_nhl = 'X' (NHL Listed - Polygon)
      {
        id: 'archaeological-places-nhl-polygon-fill',
        type: 'fill',
        source: 'archaeological-places',
        filter: [
          'all',
          ['==', ['geometry-type'], 'Polygon'], // Filter for Polygon geometries
          ['==', ['get', 'is_nhl'], 'X'] // Filter for is_nhl = 'X'
        ],
        paint: {
          'fill-color': '#D6E6FF', // Light Blue Fill
          'fill-opacity': 0.6
        },
        minzoom: 4
      },
      {
        id: 'archaeological-places-nhl-polygon-outline',
        type: 'line',
        source: 'archaeological-places',
        filter: [
          'all',
          ['==', ['geometry-type'], 'Polygon'], // Filter for Polygon geometries
          ['==', ['get', 'is_nhl'], 'X'] // Filter for is_nhl = 'X'
        ],
        paint: {
          'line-color': '#92a7c9', // Blue Outline
          'line-width': 1
        },
        minzoom: 4
      },
      // Polygon: is_nhl IS NULL (property missing) AND status = 'Listed' (Not NHL Listed but NRHP - Polygon)
      {
        id: 'archaeological-places-listed-polygon-fill',
        type: 'fill',
        source: 'archaeological-places',
        filter: [
          'all',
          ['==', ['geometry-type'], 'Polygon'], // Filter for Polygon geometries
          ['==', ['get', 'status'], 'Listed'],
          ['any',
            ['!', ['has', 'is_nhl']],        // Property is missing
            ['==', ['get', 'is_nhl'], null], // OR Property is null
            ['==', ['get', 'is_nhl'], 'Null'] // OR Property is the string 'Null' (if applicable)
          ]
        ],
        paint: {
          'fill-color': '#FFEBBE', // Light Orange Fill
          'fill-opacity': 0.6
        },
        minzoom: 4
      },
      {
        id: 'archaeological-places-listed-polygon-outline',
        type: 'line',
        source: 'archaeological-places',
        filter: [
          'all',
          ['==', ['geometry-type'], 'Polygon'], // Filter for Polygon geometries
          ['==', ['get', 'status'], 'Listed'],
          ['any',
            ['!', ['has', 'is_nhl']],        // Property is missing
            ['==', ['get', 'is_nhl'], null], // OR Property is null
            ['==', ['get', 'is_nhl'], 'Null'] // OR Property is the string 'Null' (if applicable)
          ]
        ],
        paint: {
          'line-color': '#e0994e', // Orange Outline
          'line-width': 1
        },
        minzoom: 4
      },
      // Polygon: is_nhl IS NULL (property missing) AND status = 'Removed' (Not NHL Listed and Removed - Polygon)
      {
        id: 'archaeological-places-removed-polygon-fill',
        type: 'fill',
        source: 'archaeological-places',
        filter: [
          'all',
          ['==', ['geometry-type'], 'Polygon'], // Filter for Polygon geometries
          ['==', ['get', 'status'], 'Removed'],
          ['any',
            ['!', ['has', 'is_nhl']],        // Property is missing
            ['==', ['get', 'is_nhl'], null], // OR Property is null
            ['==', ['get', 'is_nhl'], 'Null'] // OR Property is the string 'Null' (if applicable)
          ]
        ],
        paint: {
          'fill-color': '#FFCCCB', // Light Red Fill
          'fill-opacity': 0.6
        },
        minzoom: 4
      },
      {
        id: 'archaeological-places-removed-polygon-outline',
        type: 'line',
        source: 'archaeological-places',
        filter: [
          'all',
          ['==', ['geometry-type'], 'Polygon'], // Filter for Polygon geometries
          ['==', ['get', 'status'], 'Removed'],
          ['any',
            ['!', ['has', 'is_nhl']],        // Property is missing
            ['==', ['get', 'is_nhl'], null], // OR Property is null
            ['==', ['get', 'is_nhl'], 'Null'] // OR Property is the string 'Null' (if applicable)
          ]
        ],
        paint: {
          'line-color': '#d68583', // Red Outline
          'line-width': 1
        },
        minzoom: 4
      }
    ]
  },

  criticalHabitat: {
    id: 'critical-habitat',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.0' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:critical_habitat' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 4,
      maxzoom: 18,
    },
    layers: [
      {
        id: 'critical-habitat-layer',
        type: 'raster',
        source: 'critical-habitat',
        paint: {
          'raster-opacity': 0.7
        }
      }
    ]
  },
  openInfraMap: {
    id: 'openinframap',
    source: {
      type: 'vector',
      tiles: [
        'https://openinframap.org/map/power/{z}/{x}/{y}.pbf'
      ],
      minzoom: 2,
      maxzoom: 15
    },
    layers: [
      {
        id: 'power-substation',
        type: 'fill',
        source: 'openinframap',
        'source-layer': 'power_substation',
        paint: {
          'fill-color': '#FF0000',
          'fill-opacity': 0.6,
          'fill-outline-color': '#000000'
        },
        minzoom: 8
      },
      {
        id: 'power-plant',
        type: 'fill',
        source: 'openinframap',
        'source-layer': 'power_plant',
        paint: {
          'fill-color': '#FFA500',
          'fill-opacity': 0.6,
          'fill-outline-color': '#000000'
        },
        minzoom: 8
      },
      {
        id: 'power-generator',
        type: 'symbol',
        source: 'openinframap',
        'source-layer': 'power_generator',
        layout: {
          'icon-image': [
            'match',
            ['get', 'source'],
            'wind', 'power_wind',
            'solar', 'power_solar',
            'power_generic'  // default
          ],
          'icon-size': [
            'match',
            ['get', 'source'],
            'wind', 1,
            'solar', 0.3,
            0.3  // default size for other types
          ],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        },
        minzoom: 8
      },
      {
        id: 'power-line',
        type: 'line',
        source: 'openinframap',
        'source-layer': 'power_line',
        paint: {
          'line-color': [
            'step',
            ['coalesce', ['get', 'voltage'], 0],
            '#1E90FF',  // < 10 kV (dodger blue)
            10, '#00FF00',  // ≥ 10 kV (lime)
            25, '#32CD32',  // ≥ 25 kV (lime green)
            52, '#FFD700',  // ≥ 52 kV (gold)
            132, '#FFA500', // ≥ 132 kV (orange)
            220, '#FF0000', // ≥ 220 kV (red)
            310, '#FF00FF', // ≥ 310 kV (magenta)
            550, '#00FFFF'  // ≥ 550 kV (cyan)
          ],
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            5, 1.5,
            10, 2.5,
            15, 3.5
          ],
          'line-opacity': 1
        },
        minzoom: 5,
        maxzoom: 22
      }
    ]
  },
  transmissionLines: {
    id: 'transmission-lines',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'Transmission Lines © EPSA'
    },
    layers: [
      {
        id: 'transmission-lines-layer',
        type: 'line',
        source: 'transmission-lines',
        layout: {
          'visibility': 'visible',
          'line-join': 'round',
          'line-cap': 'round'
        },
        paint: {
          'line-color': [
            'step',
            ['coalesce', ['get', 'voltage'], 0],
            '#1E90FF',  // < 10 kV (dodger blue)
            10, '#00FF00',  // ≥ 10 kV (lime)
            20, '#32CD32',  // ≥ 25 kV (lime green)
            50, '#FFD700',  // ≥ 52 kV (gold)
            100, '#FFA500', // ≥ 132 kV (orange)
            200, '#FF0000', // ≥ 220 kV (red)
            300, '#FF00FF', // ≥ 310 kV (magenta)
            500, '#00FFFF'  // ≥ 550 kV (cyan)
          ],
          'line-width': 2,
          'line-opacity': 1
        },
        minzoom: 10,
        maxzoom: 22
      }
    ]
  },
  distributionLines: {
    id: 'distribution-lines',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'Distribution Lines © EPSA',
      minzoom: 10,
      maxzoom: 18
    },
    layers: [
      // Line Feature
      {
        id: 'distributionLines-lines',
        type: 'line',
        source: 'distribution-lines',
        filter: ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString']]],
        layout: {
          'line-join': 'round',
          'line-cap': 'round'
        },
        paint: {
          'line-color': [
              'case',
              [
                '>',
                ['to-number', ['get', 'hosting_capacity_kw'], 0],
                0
              ],
              '#00FF00', // Green if hosting capacity > 0
              '#FF0000'  // Red otherwise
          ],
          'line-width': 4,
          'line-opacity': 0.8
        }
      },
      // Point Feature
      {
        id: 'distributionLines-points',
        type: 'circle',
        source: 'distribution-lines',
        filter: ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]],
         paint: {
            'circle-color': [
              'case',
              [
                '>',
                ['to-number', ['get', 'hosting_capacity_kw'], 0],
                0
              ],
              '#00FF00', // Green if hosting capacity > 0
              '#FF0000'  // Red otherwise
            ],
            'circle-radius': 5,
            'circle-opacity': 0.7,
            'circle-stroke-color': '#000000' 
          }
        },
      // Polygon Feature - Fill
      {
        id: 'distributionLines-polygons',
        type: 'fill',
        source: 'distribution-lines',
        filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
        paint: {
          'fill-color': [
            'case',
              [
                '>',
                ['to-number', ['get', 'hosting_capacity_kw'], 0],
                0
              ],
              '#00FF00', // Green if hosting capacity > 0
              '#FF0000'  // Red otherwise
          ],
          'fill-opacity': 0.2
        }
      }
    ]
  },
  
  seiaData: {
    id: 'seia-data',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'SEIA Data © EPSA',
      minzoom: 3,
      maxzoom: 18,
      // Optimization options for performance
      tolerance: 0.375, // Simplify geometry for performance (in tile pixels)
      buffer: 64, // Buffer size in pixels
      lineMetrics: false, // Disable line metrics for better performance
      promoteId: 'id' // Use feature ID for faster lookups
    },
    layers: [
      // Line Feature
      {
        id: 'seiaData-lines',
        type: 'line',
        source: 'seia-data',
        filter: ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString']]],
        layout: {
          'line-join': 'round',
          'line-cap': 'round'
        },
        paint: {
          'line-color': '#FF6B35',
          'line-width': 3,
          'line-opacity': 0.8
        }
      },
      // Point Feature
      {
        id: 'seiaData-points',
        type: 'circle',
        source: 'seia-data',
        filter: ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]],
        paint: {
          'circle-color': '#FF6B35',
          'circle-radius': 5,
          'circle-opacity': 0.7,
          'circle-stroke-color': '#000000',
          'circle-stroke-width': 1
        }
      },
      // Polygon Feature - Fill
      {
        id: 'seiaData-polygons',
        type: 'fill',
        source: 'seia-data',
        filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
        paint: {
          'fill-color': '#FF6B35',
          'fill-opacity': 0.2
        }
      }
    ]
  },
  
  retailServiceTerritories: {
    id: 'retail-territories',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:electric_retail_service_territory' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 5,
      maxzoom: 18,
      attribution: 'Electric Retail Territories © EPSA'
    },
    layers: [
      {
        id: 'retail-territories-layer',
        type: 'raster',
        source: 'retailServiceTerritories',
      }
    ]
  },
  distributionNetworkCoverage: {
    id: 'distribution-network-coverage',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:utility_coverage' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 5,
      maxzoom: 18,
      attribution: ''
    },
    layers: [
      {
        id: 'distribution-network-coverage-layer',
        type: 'raster',
        source: 'distributionNetworkCoverage',
      }
    ]
  },
  isoOperator: {
    id: 'iso-operators',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:independent_system_operators' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 5,
      maxzoom: 18,
      attribution: ''
    },
    layers: [
      {
        id: 'iso-operators-layer',
        type: 'raster',
        source: 'isoOperator',
      }
    ]
  },
  authorityHavingJurisdiction: {
    id: 'authority-having-jurisdiction',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        // NOTE: layer name expected to be provisioned on GeoServer
        '&LAYERS=epsa:us_places' +
        '&WIDTH=256' +
        '&HEIGHT=256' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 256,
      minzoom: 5,
      maxzoom: 18,
      attribution: 'Authority Having Jurisdiction © EPSA'
    },
    layers: [
      {
        id: 'authority-having-jurisdiction-layer',
        type: 'raster',
        source: 'authorityHavingJurisdiction',
      }
    ]
  },
  soilData: {
    id: 'soilData',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:soil_database' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 10,
      maxzoom: 18,
      attribution: 'Soil Data © EPSA'
    },
    layers: [
      {
        id: 'soil-data-layer',
        type: 'raster',
        source: 'soilData',
       
      }
    ]
  },

  naturalGasPipelines: {
    id: 'natural-gas-pipelines',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'Natural Gas Pipelines © GeoServer'
    },
    layers: [
      {
        id: 'natural-gas-pipelines-layer',
        type: 'line',
        source: 'natural-gas-pipelines',
        minzoom: 6,   // only show at zoom ≥ 6
        maxzoom: 18,  // up to zoom 18
        paint: {
          // pick color by typepipe property
          'line-color': [
            'match',
            ['get', 'typepipe'],
            'Interstate',  '#004B8C',  // RGB(0,75,140) - Dark blue
            'Intrastate',  '#5FABED',  // RGB(95,171,237) - Light blue
            /* default */  '#004B8C'
          ],
          'line-width': 1.5,
          'line-opacity': 1
        }
      }
    ]
  },
  zoning: {
    id: 'zoning',
    source: {
      type: 'vector',
      tiles: [
        `${import.meta.env.VITE_API_BASE_URL}/geoprocessing/secure-zoneomics-tiles/{z}/{x}/{y}`
      ],
      attribution: 'Zoning Data © Zoneomics'
    },
    layers: [
      {
        id: 'zoning-fill',
        type: 'fill',
        source: 'zoning',
        'source-layer': 'zones',
        minzoom: 15,
        paint: {
          'fill-color': [
            'match',
            ['get', 'zone_type'],
            'Residential', '#FF6B6B',
            'Commercial', '#4ECDC4',
            'Industrial', '#45B7D1',
            'Office', '#96CEB4',
            'Mixed Use', '#FFEAA7',
            'Agricultural', '#DDA0DD',
            'Open Space', '#98D8C8',
            'Public', '#F7DC6F',
            '#A8A8A8'
          ],
          'fill-opacity': 0.6,
          'fill-outline-color': '#2C3E50'
        }
      },
      {
        id: 'zoning-outline',
        type: 'line',
        source: 'zoning',
        'source-layer': 'zones',
        minzoom: 15,
        paint: {
          'line-color': '#2C3E50',
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            15, 0.5,
            17, 1,
            19, 1.5
          ],
          'line-opacity': 0.8
        }
      },
      {
        id: 'zoning-labels',
        type: 'symbol',
        source: 'zoning',
        'source-layer': 'zones',
        minzoom: 17,
        layout: {
          'text-field': ['get', 'zone_code'],
          'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
          'text-size': [
            'interpolate',
            ['linear'],
            ['zoom'],
            17, 10,
            19, 12
          ],
          'text-anchor': 'center',
          'text-justify': 'center'
        },
        paint: {
          'text-color': '#2C3E50',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 1
        }
      }
    ]
  },
  
  // Power Plant Layers - Using shared source with client-side filtering
  // Note: windTurbine uses separate source as it's from a different database
  biomass: {
    id: 'biomass-plants',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: [] // Populated dynamically via shared source
      },
      attribution: 'EIA Power Plants Database'
    },
    layers: [
      {
        id: 'biomass-plants-layer',
        type: 'symbol',
        source: 'power-plants-shared',
        filter: ['==', ['get', 'fuel'], 'Biomass'],
        minzoom: 5,
        layout: {
          'icon-image': 'power_biomass',
          'icon-size': 2.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      }
    ]
  },
  
  naturalGas: {
    id: 'natural-gas-plants',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'EIA Power Plants Database'
    },
    layers: [
      {
        id: 'natural-gas-plants-layer',
        type: 'symbol',
        source: 'power-plants-shared',
        filter: ['==', ['get', 'fuel'], 'Gas'],
        minzoom: 5,
        layout: {
          'icon-image': 'power_naturalGas',
          'icon-size': 2.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      }
    ]
  },
  
  hydroelectric: {
    id: 'hydroelectric-plants',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'EIA Power Plants Database'
    },
    layers: [
      {
        id: 'hydroelectric-plants-layer',
        type: 'symbol',
        source: 'power-plants-shared',
        filter: ['==', ['get', 'fuel'], 'Hydro'],
        minzoom: 5,
        layout: {
          'icon-image': 'power_hydroelectric',
          'icon-size': 2.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      }
    ]
  },
  
  solar: {
    id: 'solar-plants',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'EIA Power Plants Database'
    },
    layers: [
      {
        id: 'solar-plants-layer',
        type: 'symbol',
        source: 'power-plants-shared',
        filter: ['==', ['get', 'fuel'], 'Solar'],
        minzoom: 5,
        layout: {
          'icon-image': 'power_solarPlant',
          'icon-size': 2.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      }
    ]
  },
  
  batteryStorage: {
    id: 'battery-storage-plants',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'EIA Power Plants Database'
    },
    layers: [
      {
        id: 'battery-storage-plants-layer',
        type: 'symbol',
        source: 'power-plants-shared',
        filter: ['==', ['get', 'fuel'], 'Storage'],
        minzoom: 5,
        layout: {
          'icon-image': 'power_batteryStorage',
          'icon-size': 2.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      }
    ]
  },
  
  petroleum: {
    id: 'petroleum-plants',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'EIA Power Plants Database'
    },
    layers: [
      {
        id: 'petroleum-plants-layer',
        type: 'symbol',
        source: 'power-plants-shared',
        filter: ['==', ['get', 'fuel'], 'Oil'],
        minzoom: 5,
        layout: {
          'icon-image': 'power_petroleum',
          'icon-size': 2.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      }
    ]
  },
  
  nuclear: {
    id: 'nuclear-plants',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'EIA Power Plants Database'
    },
    layers: [
      {
        id: 'nuclear-plants-layer',
        type: 'symbol',
        source: 'power-plants-shared',
        filter: ['==', ['get', 'fuel'], 'Nuclear'],
        minzoom: 5,
        layout: {
          'icon-image': 'power_nuclear',
          'icon-size': 2.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      }
    ]
  },
  
  coal: {
    id: 'coal-plants',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'EIA Power Plants Database'
    },
    layers: [
      {
        id: 'coal-plants-layer',
        type: 'symbol',
        source: 'power-plants-shared',
        filter: ['==', ['get', 'fuel'], 'Coal'],
        minzoom: 5,
        layout: {
          'icon-image': 'power_coal',
          'icon-size': 2.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      }
    ]
  },
  
  wind: {
    id: 'wind-plants',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'EIA Power Plants Database'
    },
    layers: [
      {
        id: 'wind-plants-layer',
        type: 'symbol',
        source: 'power-plants-shared',
        filter: ['==', ['get', 'fuel'], 'Wind'],
        minzoom: 5,
        layout: {
          'icon-image': 'power_windPlant',
          'icon-size': 2.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      }
    ]
  },
  
  windTurbine: {
    id: 'wind-turbine-plants',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: [] // Populated dynamically via BBOX
      },
      attribution: 'US Wind Turbine Database'
    },
    layers: [
      {
        id: 'wind-turbine-plants-layer',
        type: 'symbol',
        source: 'wind-turbine-plants',
        minzoom: 8,
        layout: {
          'icon-image': 'power_windTurbine',
          'icon-size': 2.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      }
    ]
  },
  
  otherPower: {
    id: 'other-power-plants',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      attribution: 'EIA Power Plants Database'
    },
    layers: [
      {
        id: 'other-power-plants-layer',
        type: 'symbol',
        source: 'power-plants-shared',
        filter: ['==', ['get', 'fuel'], 'Other'],
        minzoom: 5,
        layout: {
          'icon-image': 'power_otherPower',
          'icon-size': 2.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      }
    ]
  },

  // Lower Income Community
  category1Eligibility:{
    id: 'Category_1_Eligibility_from_20240901_through',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:ec_lic_Category_1_Eligibility_from_20240901_through' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 10,
      maxzoom: 18,
      attribution: 'Lower Income Community Data © EPSA'
    },
    layers: [
      {
        id: 'Category_1_Eligibility_from_20240901_through-data-layer',
        type: 'raster',
        source: 'Category_1_Eligibility_from_20240901_through', 
      }
    ]
  },
  cejstEnergy: {
    id: 'AdditionalSelectionCriteriaGeographicOption1',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:ec_lic_AdditionalSelectionCriteriaGeographicOption1' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 10,
      maxzoom: 18,
      attribution: 'Lower Income Community Data © EPSA'
    },
    layers: [
      {
        id: 'AdditionalSelectionCriteriaGeographicOption1-data-layer',
        type: 'raster',
        source: 'AdditionalSelectionCriteriaGeographicOption1', 
      }
    ]
  },
  persistentPovertyCounty: {
    id: 'AdditionalSelectionCriteriaGeographicOption2',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:ec_lic_AdditionalSelectionCriteriaGeographicOption2' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 5,
      maxzoom: 18,
      attribution: 'Lower Income Community Data © EPSA'
    },
    layers: [
      {
        id: 'AdditionalSelectionCriteriaGeographicOption2-data-layer',
        type: 'raster',
        source: 'AdditionalSelectionCriteriaGeographicOption2',
       
      }
    ]
  },
  
  // Energy Community (single WMS-styled layer)
  energyCommunity: {
    id: 'Energy_Community',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=epsa:energy_community_symbology' +
        '&LAYERS=epsa:energy_community' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 4,
      maxzoom: 18,
      attribution: 'Energy Community © EPSA'
    },
    layers: [
      {
        id: 'Energy_Community-data-layer',
        type: 'raster',
        source: 'Energy_Community',
      }
    ]
  },
  brownfields: {
    id: 'brownfields',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []  // Empty initially, populated dynamically
      },
      cluster: true,  // Enables point clustering
      clusterRadius: 40,  // Pixels radius to cluster points
      clusterMaxZoom: 14, // Max zoom level for clustering
      attribution: 'Brownfields Data © EPSA'
    },
    layers: [
      // Layer 1: Cluster Circles
      {
        id: 'brownfields-clusters',
        type: 'circle',
        source: 'brownfields',
        filter: ['has', 'point_count'],  // Only show points that are clusters
        paint: {
          'circle-color': '#5E3023',
          'circle-radius': [
            'step', 
            ['get', 'point_count'],
            12,   // radius 12px for clusters with < 50 points
            50,   // threshold
            18,   // radius 18px for clusters with 50-200 points
            200,  // threshold
            24    // radius 24px for clusters with > 200 points
          ],
          'circle-opacity': 0.7
        }
      },
      // Layer 2: Cluster Labels
      {
        id: 'brownfields-cluster-count',
        type: 'symbol',
        source: 'brownfields',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-size': 12,
          'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular']
        },
        paint: {
          'text-color': '#ffffff'
        }
      },
      // Layer 3: Individual Well Points
      {
        id: 'brownfields-layer',
        type: 'symbol',
        source: 'brownfields',
        filter: ['!', ['has', 'point_count']], // Only show unclustered points
        minzoom: 5,
        layout: {
          'icon-image': 'power_brownfield',
          'icon-size': 0.04,
          'icon-allow-overlap': false,
          'icon-ignore-placement': true
        },
        paint: {
          'icon-opacity': 0.95
        }
      }
    ]
  },
  dataCentre: {
    id: 'data-centre',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []  // Empty initially, populated dynamically
      },
      cluster: true,  // Enables point clustering
      clusterRadius: 40,  // Pixels radius to cluster points
      clusterMaxZoom: 14, // Max zoom level for clustering
      attribution: 'Data Centre Data © EPSA'
    },
    layers: [
      // Layer 1: Cluster Circles
      {
        id: 'data-centre-clusters',
        type: 'circle',
        source: 'data-centre',
        filter: ['has', 'point_count'],  // Only show points that are clusters
        paint: {
          'circle-color': '#257FC4',
          'circle-radius': [
            'step', 
            ['get', 'point_count'],
            12,   // radius 12px for clusters with < 50 points
            50,   // threshold
            18,   // radius 18px for clusters with 50-200 points
            200,  // threshold
            24    // radius 24px for clusters with > 200 points
          ],
          'circle-opacity': 0.7
        }
      },
      // Layer 2: Cluster Labels
      {
        id: 'data-centre-cluster-count',
        type: 'symbol',
        source: 'data-centre',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-size': 12,
          'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular']
        },
        paint: {
          'text-color': '#ffffff'
        }
      },
      // Layer 3: Individual Data Centre Points
      {
        id: 'data-centre-layer',
        type: 'symbol',
        source: 'data-centre',
        filter: ['!', ['has', 'point_count']], // Only show unclustered points
        minzoom: 4,
        layout: {
          'icon-image': 'power_datacentre',
          'icon-size': 0.225,
          'icon-allow-overlap': false,
          'icon-ignore-placement': true
        },
        paint: {
          'icon-opacity': 0.95
        }
      }
    ]
  },
  opportunityZones: {
    id: 'opportunity-zones',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?` +
        'SERVICE=WMS' +
        '&VERSION=1.1.1' +
        '&REQUEST=GetMap' +
        '&FORMAT=image%2Fpng' +
        '&TRANSPARENT=true' +
        '&STYLES=' +
        '&LAYERS=epsa:opportunity_zones' +
        '&WIDTH=512' +
        '&HEIGHT=512' +
        '&SRS=EPSG:3857' +
        '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 4,
      maxzoom: 18,
      attribution: 'Opportunity Zones © EPSA'
    },
    layers: [
      {
        id: 'opportunity-zones-data-layer',
        type: 'raster',
        source: 'opportunity-zones',
      }
    ]
  }
  ,
  earthquakeHazard: {
    id: 'us-earthquake-hazard',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:us_earthquake_hazard'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 4,
      maxzoom: 18,
      attribution: 'US Earthquake Hazard'
    },
    layers: [
      {
        id: 'us-earthquake-hazard-layer',
        type: 'raster',
        source: 'us-earthquake-hazard',
        paint: {
          'raster-opacity': 0.7
        }
      }
    ]
  }
  ,
  nationalRiskIndex: {
    id: 'national-risk-index',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:us_national_risk_index'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 4,
      maxzoom: 18,
      attribution: 'FEMA National Risk Index'
    },
    layers: [
      {
        id: 'national-risk-index-layer',
        type: 'raster',
        source: 'national-risk-index'
      }
    ]
  },
  stateWetlandCoverage: {
      id: 'state-wetland-coverage',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:state_wetland_coverage'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 4,
      maxzoom: 18,
      attribution: 'State Wetland Coverage'
    },
    layers: [
      {
        id: 'state-wetland-coverage-layer',
        type: 'raster',
        source: 'state-wetland-coverage'
      }
    ]
  },

  // FCC Data Layers
  fccAmStations: {
    id: 'fcc-am-stations',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      cluster: true,
      clusterMaxZoom: 14,
      clusterRadius: 40,
      attribution: 'AM Radio Stations © FCC',
      minzoom: 10,
      maxzoom: 18
    },
    layers: [
      {
        id: 'fcc-am-stations-clusters',
        type: 'circle',
        source: 'fcc-am-stations',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#7A42F4',
          'circle-radius': [
            'step',
            ['get', 'point_count'],
            20, 100,
            30, 750,
            40
          ],
          'circle-opacity': 0.6
        }
      },
      {
        id: 'fcc-am-stations-cluster-count',
        type: 'symbol',
        source: 'fcc-am-stations',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': '{point_count_abbreviated}',
          'text-font': ['Arial Unicode MS Bold'],
          'text-size': 12
        },
        paint: {
          'text-color': '#ffffff'
        }
      },
      {
        id: 'fcc-am-stations-points',
        type: 'circle',
        source: 'fcc-am-stations',
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': '#7A42F4',
          'circle-radius': 6,
          'circle-opacity': 0.9
        }
      }
    ]
  },
  
  fccFmStations: {
    id: 'fcc-fm-stations',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      cluster: true,
      clusterMaxZoom: 14,
      clusterRadius: 40,
      attribution: 'FM Radio Stations © FCC',
      minzoom: 10,
      maxzoom: 18
    },
    layers: [
      {
        id: 'fcc-fm-stations-clusters',
        type: 'circle',
        source: 'fcc-fm-stations',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#42f5b3',
          'circle-radius': [
            'step',
            ['get', 'point_count'],
            20, 100,
            30, 750,
            40
          ],
          'circle-opacity': 0.6
        }
      },
      {
        id: 'fcc-fm-stations-cluster-count',
        type: 'symbol',
        source: 'fcc-fm-stations',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': '{point_count_abbreviated}',
          'text-font': ['Arial Unicode MS Bold'],
          'text-size': 12
        },
        paint: {
          'text-color': '#ffffff'
        }
      },
      {
        id: 'fcc-fm-stations-points',
        type: 'circle',
        source: 'fcc-fm-stations',
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': '#42f5b3',
          'circle-radius': 6,
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff',
          'circle-opacity': 0.9
        }
      }
    ]
  },

  fccTvStations: {
    id: 'fcc-tv-stations',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []
      },
      cluster: true,
      clusterMaxZoom: 14,
      clusterRadius: 40,
      attribution: 'TV Stations © FCC',
      minzoom: 10,
      maxzoom: 18
    },
    layers: [
      {
        id: 'fcc-tv-stations-clusters',
        type: 'circle',
        source: 'fcc-tv-stations',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#FF0000',
          'circle-radius': [
            'step',
            ['get', 'point_count'],
            20, 100,
            30, 750,
            40
          ],
          'circle-opacity': 0.6
        }
      },
      {
        id: 'fcc-tv-stations-cluster-count',
        type: 'symbol',
        source: 'fcc-tv-stations',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': '{point_count_abbreviated}',
          'text-font': ['Arial Unicode MS Bold'],
          'text-size': 12
        },
        paint: {
          'text-color': '#ffffff'
        }
      },
      {
        id: 'fcc-tv-stations-points',
        type: 'symbol',
        source: 'fcc-tv-stations',
        filter: ['!', ['has', 'point_count']],
        layout: {
          'icon-image': 'triangle-tv-station',
          'icon-size': 0.75,
          'icon-allow-overlap': false,
          'icon-ignore-placement': false
        }
      }
    ]
  },

  // FAA Data Layers
  faaAsrTowers: {
    id: 'faa-asr-towers',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []  // Empty initially, populated dynamically via bounding box
      },
      cluster: true,
      clusterMaxZoom: 14,
      clusterRadius: 40,
      attribution: 'ASR Towers © FAA',
      minzoom: 10,
      maxzoom: 18
    },
    layers: [
      {
        id: 'faa-asr-towers-clusters',
        type: 'circle',
        source: 'faa-asr-towers',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#FF7F00',
          'circle-radius': [
            'step',
            ['get', 'point_count'],
            20, 100,
            30, 750,
            40
          ],
          'circle-opacity': 0.6
        }
      },
      {
        id: 'faa-asr-towers-cluster-count',
        type: 'symbol',
        source: 'faa-asr-towers',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': '{point_count_abbreviated}',
          'text-font': ['Arial Unicode MS Bold'],
          'text-size': 12
        },
        paint: {
          'text-color': '#ffffff'
        }
      },
      {
        id: 'faa-asr-towers-points',
        type: 'symbol',
        source: 'faa-asr-towers',
        filter: ['!', ['has', 'point_count']],
        layout: {
          'icon-image': 'triangle-asr-tower',
          'icon-size': 0.75,
          'icon-allow-overlap': false,
          'icon-ignore-placement': false
        }
      }
    ]
  },

  faaObstacles: {
    id: 'faa-obstacles',
    source: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: []  // Empty initially, populated dynamically via bounding box
      },
      cluster: true,
      clusterMaxZoom: 14,
      clusterRadius: 40,
      attribution: 'Obstacles © FAA',
      minzoom: 10,
      maxzoom: 18
    },
    layers: [
      {
        id: 'faa-obstacles-clusters',
        type: 'circle',
        source: 'faa-obstacles',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#f54242',
          'circle-radius': [
            'step',
            ['get', 'point_count'],
            20, 100,
            30, 750,
            40
          ],
          'circle-opacity': 0.6
        }
      },
      {
        id: 'faa-obstacles-cluster-count',
        type: 'symbol',
        source: 'faa-obstacles',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': '{point_count_abbreviated}',
          'text-font': ['Arial Unicode MS Bold'],
          'text-size': 12
        },
        paint: {
          'text-color': '#ffffff'
        }
      },
      {
        id: 'faa-obstacles-points',
        type: 'symbol',
        source: 'faa-obstacles',
        filter: ['!', ['has', 'point_count']],
        layout: {
          'icon-image': 'triangle-faa-obstacle',
          'icon-size': 0.75,
          'icon-allow-overlap': false,
          'icon-ignore-placement': false
        }
      }
    ]
  },
  // Network & Connectivity Layers
  fiberOpticCable: {
    id: 'fiber-optic-cable',
    source: {
      type: 'geojson',
      data: buildWfsGeoJsonUrl(
        `${GEOSERVER_URL}/wfs`,
        'epsa:us_fiber_optic_cable'
      ),
      attribution: 'Fiber Optic Cable © EPSA',
      minzoom: 3,
      maxzoom: 18
    },
    layers: [
      {
        id: 'fiber-optic-cable-layer',
        type: 'line',
        source: 'fiber-optic-cable',
        layout: {
          'visibility': 'visible',
          'line-join': 'round',
          'line-cap': 'round'
        },
        paint: {
          'line-color': '#B5258F',
          'line-width': 2.5,
          'line-opacity': 0.8
        },
        minzoom: 3,
        maxzoom: 22
      }
    ]
  }
  ,
  sentimentAnalysis: {
    id: 'sentiment-analysis-layer',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:sentiment_analysis'
        + '&WIDTH=256'
        + '&HEIGHT=256'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 4.4,
      maxzoom: 22,
      attribution: 'Sentiment Analysis'
    },
    layers: [
      {
        id: 'sentiment-analysis-layer',
        type: 'raster',
        source: 'sentiment-analysis-layer',
      }
    ]
  },
  csaBess: {
    id: 'csa-bess-layer',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:csa_bess'
        + '&WIDTH=256'
        + '&HEIGHT=256'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 256,
      minzoom: 4,
      maxzoom: 22,
      attribution: 'CSA BESS'
    },
    layers: [
      {
        id: 'csa-bess-layer',
        type: 'raster',
        source: 'csa-bess-layer',
      }
    ]
  },
  csaDc: {
    id: 'csa-dc-layer',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:csa_dc'
        + '&WIDTH=256'
        + '&HEIGHT=256'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 256,
      minzoom: 4,
      maxzoom: 22,
      attribution: 'CSA DC'
    },
    layers: [
      {
        id: 'csa-dc-layer',
        type: 'raster',
        source: 'csa-dc-layer',
      }
    ]
  },
  csaSolar: {
    id: 'csa-solar-layer',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:csa_solar'
        + '&WIDTH=256'
        + '&HEIGHT=256'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 256,
      minzoom: 4,
      maxzoom: 22,
      attribution: 'CSA Solar'
    },
    layers: [
      {
        id: 'csa-solar-layer',
        type: 'raster',
        source: 'csa-solar-layer',
      }
    ]
  },
  incentives: INCENTIVES_LAYER,
  ipac: {
    id: 'ipac-layer',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:endangered_species_range'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 8,
      maxzoom: 22,
      attribution: 'EPSA IPAC'
    },
    layers: [
      {
        id: 'ipac-layer',
        type: 'raster',
        source: 'ipac-layer',
      }
    ]
  },
  stateEndangeredSpecies: {
    id: 'state-endangered-species',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:us_s_critical_hab_threatened_species'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 6,
      maxzoom: 18,
      attribution: 'State Endangered Species'
    },
    layers: [
      {
        id: 'state-endangered-species-layer',
        type: 'raster',
        source: 'state-endangered-species',
        minzoom: 6,
        paint: {
          'raster-opacity': 1
        }
      }
    ]
  },
  mines: {
    id: 'us-mines',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:us_s_mining'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 7,
      maxzoom: 18,
      attribution: 'Mines'
    },
    layers: [
      {
        id: 'us-mines-layer',
        type: 'raster',
        source: 'us-mines',
        minzoom: 7,
        paint: {
          'raster-opacity': 1
        }
      }
    ]
  },
  mineralResources: {
    id: 'mineral-resources',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:us_f_mineral_resource'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 7,
      maxzoom: 18,
      attribution: 'USGS Mineral Resources'
    },
    layers: [
      {
        id: 'mineral-resources-layer',
        type: 'raster',
        source: 'mineral-resources',
        minzoom: 7,
        paint: {
          'raster-opacity': 1
        }
      }
    ]
  },
  waterWells: {
    id: 'water-wells',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:us_f_waterwells'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 9,
      maxzoom: 18,
      attribution: 'Water Wells'
    },
    layers: [
      {
        id: 'water-wells-layer',
        type: 'raster',
        source: 'water-wells',
        minzoom: 9,
        paint: {
          'raster-opacity': 1
        }
      }
    ]
  },
  windSpeed: {
    id: 'asce-wind-speed',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.1'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES=asce722_wind_rc_ii'
        + '&LAYERS=epsa:ASCE722_Wind_RC_I_IV_Vmph'
        + '&WIDTH=512'
        + '&HEIGHT=512'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 512,
      minzoom: 3,
      maxzoom: 18,
      attribution: 'ASCE 7-22 Wind Speed'
    },
    layers: [
      {
        id: 'asce-wind-speed-layer',
        type: 'raster',
        source: 'asce-wind-speed',
        minzoom: 3,
        paint: {
          'raster-opacity': 1
        }
      }
    ]
  },
  hailRisk: {
    id: 'hail-risk',
    source: {
      type: 'raster',
      tiles: [
        `${GEOSERVER_URL}/wms?`
        + 'SERVICE=WMS'
        + '&VERSION=1.1.0'
        + '&REQUEST=GetMap'
        + '&FORMAT=image%2Fpng'
        + '&TRANSPARENT=true'
        + '&STYLES='
        + '&LAYERS=epsa:us_hail_risk'
        + '&WIDTH=256'
        + '&HEIGHT=256'
        + '&SRS=EPSG:3857'
        + '&BBOX={bbox-epsg-3857}'
      ],
      tileSize: 256,
      minzoom: 4,
      maxzoom: 18,
      attribution: 'US Hail Risk © ESRI'
    },
    layers: [
      {
        id: 'hail-risk-layer',
        type: 'raster',
        source: 'hail-risk',
        paint: {
          'raster-opacity': 0.7
        }
      }
    ]
  }
};

