# Publish `epsa:csa_analysis_map`

Prerequisites: a database owner/admin must run [`../csa_analysis_map.sql`](../csa_analysis_map.sql) (and optionally [`../csa_analysis_map_owner_indexes.sql`](../csa_analysis_map_owner_indexes.sql)). The app role `epsa_app` can read `csa_analysis` but cannot CREATE in `public`.

## Recommended (plain PostGIS view + CQL)

Publish the view `public.csa_analysis_map` in workspace `epsa` as layer `csa_analysis_map`.

1. GeoServer UI: Stores → existing PostGIS store → Add layer → `csa_analysis_map`
2. Set SRS `EPSG:4326`, bounding box from data
3. Styles → Add `csa_analysis_sentiment` from [`csa_analysis_map.sld`](csa_analysis_map.sld) and set it as the layer default
4. Do **not** expose `articles` or `summary` (they are not on this view)

The explorer WMS requests use:

```
LAYERS=epsa:csa_analysis_map
CQL_FILTER=type='Solar' AND time_window='3 months'
```

Optional VIEWPARAMS SQL view: POST [`csa_analysis_map_sqlview.xml`](csa_analysis_map_sqlview.xml) to the datastore featuretypes REST endpoint, then apply the same SLD. Tile URLs then use `VIEWPARAMS=type:Solar;window:3 months`.

Do not publish raw `public.csa_analysis` (nine stacked copies of every county).

If `epsa_app` is not the table owner, run [`../csa_analysis_map_owner_indexes.sql`](../csa_analysis_map_owner_indexes.sql) as the owner for btree/GIST indexes on the source table. Identify and search use `csa_analysis_geom_map` and do not require those indexes.

Choropleth colors live in the SLD and must match `frontend/src/components/sentiment-map/constants.ts` (`SENTIMENT_COLORS` / `SENTIMENT_STROKES`). After changing the SLD, republish the `csa_analysis_sentiment` style in GeoServer.

# Publish `epsa:ASCE722_Wind_RC_I_IV_Vmph` (ASCE 7-22 wind speed, all Risk Categories)

One 4-band GeoTIFF replaces the four single-category rasters. Band *n* = Risk Category *n*:

| Band | Risk Category | MRI | Style |
|---|---|---|---|
| 1 | I | 300 yr | `asce722_wind_rc_i` |
| 2 | II | 700 yr | `asce722_wind_rc_ii` |
| 3 | III | 1,700 yr | `asce722_wind_rc_iii` |
| 4 | IV | 3,000 yr | `asce722_wind_rc_iv` |

Values are mph (3-second gust at 33 ft, Exposure C), float32, nodata `0`, EPSG:3857, ~1 km.

1. Build the raster from the four ASCE TIFs (backend venv; set `PROJ_DATA` to rasterio's
   `proj_data` folder if another PROJ install shadows it):
   `python scripts/geoserver/build_asce722_wind_stack.py <dir with the 4 TIFs> ASCE722_Wind_RC_I-IV_Vmph_3857.tif`
   The sources sit on slightly different grids (sub-pixel offsets) and carry a LOCAL_CS that is only
   *named* Pseudo-Mercator; the script resamples them (nearest) onto one grid and writes a real EPSG:3857.
2. GeoServer: Stores → Add GeoTIFF store in workspace `epsa` → publish layer `ASCE722_Wind_RC_I_IV_Vmph`
   (native and declared SRS `EPSG:3857`).
3. Styles → add the four SLDs above, set `asce722_wind_rc_ii` as default and add all four as
   available styles of the layer. The report requests the style of the project's governing Risk
   Category (solar/BESS → II, data center → IV; see `app/services/asce_wind.py`).
4. Check: `GetFeatureInfo` on the layer returns four band values in band order, e.g. Bee Gary MD
   (38.68, -75.82) → 108.7 / 115.5 / 126.2 / 129.1 mph.

The old single-band layer `epsa:ASCE722_Wind_RC_II_MRI700_Vmph` and
`asce722_wind_rc_ii_mri700_vmph.sld` are no longer used by the code once this layer is live.

# Wind zone opacity, outlined symbols and panel legends (2026-10-16)

- The four `asce722_wind_rc_*` styles are now fully opaque (`<Opacity>1.0</Opacity>`). Republish them.
- `icons/mine.svg`, `mineral.svg`, `water_well.svg`, `water_spring.svg` and `species_habitat.svg` gained a
  dark outer ring so they read on satellite imagery, and the mining, MRDS and water well SLDs draw them 4 px
  larger. Re-upload the icons to the GeoServer styles directory and republish those styles.
- The map panel legends use concrete copies of these icons. After changing an SLD or icon run
  `python backend/scripts/geoserver/build_legend_icons.py` (writes `frontend/public/icon/dataset/`).
- A backend outside Docker cannot resolve `http://geoserver:8080`. Set `GEOSERVER_INTERNAL_BASE` to a
  reachable GeoServer, or `ASCE_WIND_RASTER_PATH` to the 4-band `ASCE722_Wind_RC_I-IV_Vmph_3857.tif`: wind
  speeds and the wind zone map then come from the file when GeoServer cannot be reached.

# BESS distribution lines (`epsa:us_bess_distribution_line`)

Partitioned PostGIS table `public.us_bess_distribution_line` (parent + utility child tables).
Columns used on the map: `category` (`charging` / `discharging`), `sub_category`, `owner_name`, `geom` (EPSG:4326).

The default SLD uses **one purple** (`#7C3AED`) for the whole BESS layer (no charging/discharging color split):

| Geometry | Style |
|----------|--------|
| **Line** / MultiLineString | Thick purple stroke |
| **Polygon** / MultiPolygon | Soft purple fill (~28%) + hairline outline |

Category (`charging` / `discharging`) remains in attributes/popups; map tiles do not color by category.

## Publish the layer

1. GeoServer: existing PostGIS store → **Add layer** → `us_bess_distribution_line`.
2. **Data** tab: declared SRS **EPSG:4326**, handling **Force declared**, compute native + lat/lon bounding boxes.
3. Styles → **Add new style** (or edit existing) in workspace `epsa`:
   - Name: `us_bess_distribution_line`
   - Paste / upload [`us_bess_distribution_line.sld`](us_bess_distribution_line.sld) (**re-publish after Option B/C geometry split**).
4. Layers → `epsa:us_bess_distribution_line` → **Publishing** → set **`us_bess_distribution_line`** as the **default style** → Save.
5. Enable **CQL** for the layer (default for PostGIS).
6. Seed tile cache / hard-refresh the map — WMS PNGs are cached; old purple fishnet tiles stay until the style is live and tiles refresh.

## How EPSA requests tiles

The map uses **WMS GetMap** with an **empty** `STYLES=` (layer default style), zoom **12+**, and a single BESS checkbox (no category CQL filter):

```
LAYERS=epsa:us_bess_distribution_line
STYLES=
```

All BESS geometries are drawn purple by the default SLD. Click GetFeatureInfo still returns overlapping features so the CombinedPopup can cycle Charging / Discharging attribute tabs with ◀ ▶.

If tiles return `No such style: …`, the layer has no default style: complete step 4 above. The app does **not** pass `STYLES=us_bess_distribution_line` in the URL anymore.

## Check

Layer preview at zoom 12+ in NY/Northeast; network tab should return PNG, not XML `ServiceException`.

# Flood Hazard Zones style (`epsa:floodland`)

[`floodland.sld`](floodland.sld) styles the FEMA flood hazard layer with eight polygon-fill rules (0.6 opacity):
four X subtypes, 1% annual chance (A, AO, AE, AH, V, VE), A99, D, and NULL / OPEN WATER / AREA NOT INCLUDED.
The map requests the layer with an empty `STYLES=`, so the style must be the layer's **default**.

1. GeoServer UI: Styles → add (or edit) the style from `floodland.sld` in workspace `epsa`.
2. Layers → `epsa:floodland` → Publishing → set it as the default style → Save.

The SLD's colours and titles are copied in `frontend/src/constants/floodZoneStyles.ts` (map layer legend
and the report's FEMA figure and legend) and `backend/app/services/flood_zone_style.py` (the report screenshot).
Change all three together.
