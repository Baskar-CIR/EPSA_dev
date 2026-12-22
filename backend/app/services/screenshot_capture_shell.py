"""
Inline HTML shell for Playwright map screenshots (never served over HTTP).
Loaded via page.set_content(); updates via window.applyCaptureConfig.

The Mapbox GL library is intentionally NOT referenced with a parser-blocking
<script src> tag here. Doing so made the inline script below (which defines
window.applyCaptureConfig) race against DOMContentLoaded on slow/proxied
networks: set_content could resolve before the function was defined, yielding
"window.applyCaptureConfig is not a function" for every capture. Instead the
capture service loads Mapbox GL explicitly with an awaited add_script_tag()
before invoking applyCaptureConfig, so the definition is deterministic.
"""

# Mapbox GL JS assets loaded explicitly (awaited) by the capture service.
MAPBOX_GL_JS_URL = "https://api.mapbox.com/mapbox-gl-js/v3.0.1/mapbox-gl.js"
MAPBOX_GL_CSS_URL = "https://api.mapbox.com/mapbox-gl-js/v3.0.1/mapbox-gl.css"

MAP_CAPTURE_SHELL = r"""
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    .map-wrapper { position: relative; width: {{WIDTH}}px; height: {{HEIGHT}}px; overflow: hidden; }
    #map { width: 100%; height: 100%; }
    #legend-root { position: absolute; bottom: 40px; right: 12px; z-index: 2; max-width: 320px; }
    .inset-panel {
      display: none; position: absolute; bottom: 12px; right: 12px; z-index: 3;
      width: 28%; min-width: 200px; aspect-ratio: 4/3;
      border: 2px solid #333; border-radius: 4px; overflow: hidden;
      box-shadow: 0 2px 8px rgba(0,0,0,0.35); background: #fff;
    }
    .inset-panel.visible { display: block; }
    .inset-label {
      position: absolute; top: 0; left: 0; right: 0; background: rgba(255,255,255,0.92);
      font: 600 10px/1.2 system-ui, sans-serif; padding: 4px 6px; color: #333; z-index: 1;
    }
    #inset-map { width: 100%; height: 100%; }
    .legend-overlay {
      background: rgba(255,255,255,0.82); border: 1px solid #ddd; border-radius: 4px;
      padding: 8px 12px; font-family: system-ui, sans-serif; font-size: 12px;
      box-shadow: 0 1px 4px rgba(0,0,0,0.15);
    }
    .legend-overlay .legend-title { font-weight: 600; margin-bottom: 6px; color: #333; }
    .legend-overlay .legend-item { display: flex; align-items: center; gap: 8px; margin: 4px 0; }
    .legend-overlay .legend-swatch { width: 20px; height: 12px; flex-shrink: 0; border-radius: 2px; }
    .legend-overlay .legend-swatch.stroke { background: transparent; border: 2px solid; }
    .legend-overlay .legend-swatch.dashed { border-style: dashed; }
  </style>
</head>
<body>
  <div class="map-wrapper">
    <div id="map"></div>
    <div id="legend-root"></div>
    <div id="inset-panel" class="inset-panel">
      <div class="inset-label">Keymap</div>
      <div id="inset-map"></div>
    </div>
  </div>
  <script>
    let mainMap = null;
    let insetMap = null;

    function buildLegendHtml(legend) {
      if (!legend || !legend.items || !legend.items.length) return '';
      let html = '<div class="legend-overlay">';
      if (legend.title) html += '<div class="legend-title">' + legend.title + '</div>';
      for (const item of legend.items) {
        if (!item.label) continue;
        if (item.icon) {
          html += '<div class="legend-item"><img alt="" src="' + item.icon + '" style="width:16px;height:16px;object-fit:contain;flex-shrink:0" /><span>' + item.label + '</span></div>';
          continue;
        }
        let cls = 'legend-swatch';
        if (item.isStroke) cls += ' stroke';
        if (item.isDashed) cls += ' dashed';
        const style = item.isStroke
          ? 'border-color:' + (item.color || '#999') + ';background:transparent'
          : 'background:' + (item.color || '#999');
        html += '<div class="legend-item"><span class="' + cls + '" style="' + style + '"></span><span>' + item.label + '</span></div>';
      }
      html += '</div>';
      return html;
    }

    function ensureParcelIcon(map) {
      if (map.hasImage('parcel-icon')) return;
      const size = 32;
      const canvas = document.createElement('canvas');
      canvas.width = size; canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const cx = size / 2, cy = size * 0.40, r = size * 0.28, tipY = size * 0.92;
      ctx.beginPath();
      ctx.moveTo(cx, tipY);
      ctx.quadraticCurveTo(cx + r, cy + r, cx + r, cy);
      ctx.arc(cx, cy, r, 0, Math.PI, true);
      ctx.quadraticCurveTo(cx - r, cy + r, cx, tipY);
      ctx.closePath();
      ctx.fillStyle = '#2563EB'; ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 2;
      ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.55, 0, 2 * Math.PI);
      ctx.fillStyle = '#FFFFFF'; ctx.strokeStyle = '#2563EB'; ctx.lineWidth = 2;
      ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.22, 0, 2 * Math.PI);
      ctx.fillStyle = '#2563EB'; ctx.fill();
      const imageData = ctx.getImageData(0, 0, size, size);
      map.addImage('parcel-icon', { width: size, height: size, data: imageData.data });
    }

    function ensureWindTurbineIcon(map) {
      if (map.hasImage('power_windTurbine')) return Promise.resolve();
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          try {
            if (!map.hasImage('power_windTurbine')) map.addImage('power_windTurbine', img);
          } catch (e) {}
          resolve();
        };
        img.onerror = () => resolve();
        img.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABMAAAATCAMAAABFjsb+AAAAOVBMVEUBYElHcEwBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYEkBYElS3IOjAAAAE3RSTlPZANfDHD2XqU5XMioFsrjOhHdrPOtUOgAAAJJJREFUGNNN0FESgCAIBNAVNdE0q/sfNkWo+HLe7ICzqHxF981+54DocfBHifoNJoLnl0A4ETYiUhQ6ItzElVRyGE9NGk3T5GUkVmUnSElsJccsUnPcZ/KsPytJcj5/VsZ66oJVrbRxseXNECuFFtehidBUtOsDsScj+zxLL80aFDxRGqXy9he27jNqyfuv58CxPgpOBXYrrVrcAAAAAElFTkSuQmCC';
      });
    }

    function layerNeedsWindTurbine(config) {
      return (config.layers || []).some((lyr) => lyr.symbol && lyr.symbol.layout && lyr.symbol.layout['icon-image'] === 'power_windTurbine');
    }

    function removeOverlayLayers(map) {
      const style = map.getStyle();
      if (!style || !style.layers) return;
      const keepLayers = new Set(['aoi-fill', 'aoi-line', 'inset-aoi-line', 'leader-line-layer']);
      [...style.layers].reverse().forEach((layer) => {
        if (keepLayers.has(layer.id)) return;
        try { if (map.getLayer(layer.id)) map.removeLayer(layer.id); } catch (e) {}
      });
      const keepSources = new Set(['aoi', 'inset-aoi', 'leader-line']);
      const sources = style.sources || {};
      Object.keys(sources).forEach((sid) => {
        if (keepSources.has(sid)) return;
        try { if (map.getSource(sid)) map.removeSource(sid); } catch (e) {}
      });
    }

    function addLayers(map, config) {
      const aoiColor = config.aoiColor || '#FF8C00';
      if (!map.getSource('aoi')) {
        map.addSource('aoi', { type: 'geojson', data: config.aoi });
        map.addLayer({ id: 'aoi-fill', type: 'fill', source: 'aoi',
          paint: { 'fill-color': aoiColor, 'fill-opacity': config.aoiFillOpacity ?? 0 } });
        map.addLayer({ id: 'aoi-line', type: 'line', source: 'aoi',
          paint: { 'line-color': aoiColor, 'line-width': config.aoiLineWidth ?? 2 } });
      } else {
        map.getSource('aoi').setData(config.aoi);
      }
      (config.layers || []).forEach((lyr, i) => {
        const sid = 'overlay-' + i;
        if (lyr.imageSource) {
          map.addSource(sid, { type: 'image', url: lyr.imageSource.url, coordinates: lyr.imageSource.coordinates });
        } else if (lyr.vectorSource) {
          map.addSource(sid, { type: 'vector', tiles: lyr.vectorSource.tiles || [], scheme: lyr.vectorSource.scheme || 'xyz' });
        } else {
          map.addSource(sid, { type: 'geojson', data: lyr.data });
        }
        const filterOpt = (Array.isArray(lyr.filter) && lyr.filter.length) ? { filter: lyr.filter } : {};
        if (lyr.raster) {
          // Keep basemap place labels readable above the raster.
          const firstSymbol = ((map.getStyle() || {}).layers || []).find((l) => l.type === 'symbol');
          map.addLayer({ id: sid + '-raster', type: 'raster', source: sid, paint: lyr.raster },
            firstSymbol ? firstSymbol.id : undefined);
        }
        if (lyr.paint) {
          const fillLayer = { id: sid + '-fill', type: 'fill', source: sid, paint: lyr.paint, ...filterOpt };
          if (lyr.sourceLayer) fillLayer['source-layer'] = lyr.sourceLayer;
          map.addLayer(fillLayer);
        }
        if (lyr.line) {
          const lineLayer = { id: sid + '-line', type: 'line', source: sid, paint: lyr.line, ...filterOpt };
          if (lyr.sourceLayer) lineLayer['source-layer'] = lyr.sourceLayer;
          map.addLayer(lineLayer);
        }
        if (lyr.circle) {
          const circleLayer = { id: sid + '-circle', type: 'circle', source: sid, paint: lyr.circle, ...filterOpt };
          if (lyr.sourceLayer) circleLayer['source-layer'] = lyr.sourceLayer;
          map.addLayer(circleLayer);
        }
        if (lyr.symbol) {
          const symbolLayer = { id: sid + '-symbol', type: 'symbol', source: sid,
            layout: lyr.symbol.layout || {}, paint: lyr.symbol.paint || {}, ...filterOpt };
          if (lyr.sourceLayer) symbolLayer['source-layer'] = lyr.sourceLayer;
          map.addLayer(symbolLayer);
        }
      });
    }

    function setLeaderLine(map, leaderLine) {
      try { if (map.getLayer('leader-line-layer')) map.removeLayer('leader-line-layer'); } catch (e) {}
      try { if (map.getSource('leader-line')) map.removeSource('leader-line'); } catch (e) {}
      if (!leaderLine || leaderLine.length < 2) return;
      map.addSource('leader-line', {
        type: 'geojson',
        data: { type: 'Feature', geometry: { type: 'LineString', coordinates: leaderLine }, properties: {} }
      });
      map.addLayer({
        id: 'leader-line-layer', type: 'line', source: 'leader-line',
        paint: { 'line-color': '#333333', 'line-width': 2, 'line-dasharray': [4, 3], 'line-opacity': 0.85 }
      });
    }

    function teardownInset() {
      const panel = document.getElementById('inset-panel');
      if (panel) panel.classList.remove('visible');
      if (insetMap) { try { insetMap.remove(); } catch (e) {} insetMap = null; }
    }

    function destroyMainMap() {
      teardownInset();
      if (mainMap) {
        try { mainMap.remove(); } catch (e) {}
        mainMap = null;
        window.mainMap = null;
      }
    }

    function expandBounds(bounds, ratio) {
      if (!bounds || bounds.length !== 2) return bounds;
      const west = bounds[0][0], south = bounds[0][1];
      const east = bounds[1][0], north = bounds[1][1];
      const dx = (east - west) * ratio;
      const dy = (north - south) * ratio;
      return [[west - dx, south - dy], [east + dx, north + dy]];
    }

    function layersForInset(config) {
      return (config.layers || []).filter((lyr) => {
        const data = lyr.data;
        if (!data || !Array.isArray(data.features)) return true;
        const features = data.features;
        if (!features.length) return true;
        return !features.every((f) => {
          const p = (f && f.properties) || {};
          return p.isBuffer === true || !!p.bufferType;
        });
      });
    }

    function basemapHasContent(map) {
      try {
        if (!map || !map.loaded()) return false;
        if (typeof map.areTilesLoaded === 'function' && !map.areTilesLoaded()) return false;
        const canvas = map.getCanvas();
        const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
        if (!gl) return true;
        const w = canvas.width;
        const h = canvas.height;
        const pixels = new Uint8Array(4);
        // Sample a few points: the centre alone can be a white marker (the hurricane map's
        // project pin sits exactly there), which made a drawn map look blank until timeout.
        const points = [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];
        return points.some(([fx, fy]) => {
          gl.readPixels(Math.floor(w * fx), Math.floor(h * fy), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          return pixels[0] + pixels[1] + pixels[2] < 720;
        });
      } catch (e) {
        return false;
      }
    }

    function setupInset(config) {
      const inset = config.inset;
      if (!inset || !inset.enabled) { teardownInset(); return Promise.resolve('inset-off'); }
      const insetIdleMs = (config && config._insetIdleTimeoutMs) || 10000;
      const panel = document.getElementById('inset-panel');
      panel.classList.add('visible');
      return new Promise((resolve) => {
        let settled = false;
        const done = (reason) => {
          if (settled) return;
          settled = true;
          resolve(reason);
        };
        const timer = setTimeout(() => done('inset-idle-timeout'), insetIdleMs);
        const onInsetIdle = () => {
          clearTimeout(timer);
          done('inset-idle');
        };
        const run = () => {
          if (!insetMap) {
            insetMap = new mapboxgl.Map({
              container: 'inset-map',
              style: config.style || 'mapbox://styles/mapbox/satellite-streets-v12',
              center: config.center || [-98, 39],
              zoom: 14,
              interactive: false,
              attributionControl: false,
              preserveDrawingBuffer: true
            });
            insetMap.on('load', () => {
              insetMap.addSource('inset-aoi', { type: 'geojson', data: config.aoi });
              insetMap.addLayer({ id: 'inset-aoi-line', type: 'line', source: 'inset-aoi',
                paint: { 'line-color': config.aoiColor || '#FF8C00', 'line-width': 2 } });
              const insetLayers = layersForInset(config);
              addLayers(insetMap, { ...config, layers: insetLayers });
              if (inset.featureBounds) {
                const fb = expandBounds(inset.featureBounds, 0.18);
                insetMap.fitBounds(fb, { padding: 48, maxZoom: 14, animate: false, duration: 0 });
              }
              waitMapRenderable(insetMap, insetIdleMs, false).then(done);
            });
          } else {
            removeOverlayLayers(insetMap);
            const insetLayers = layersForInset(config);
            addLayers(insetMap, { ...config, layers: insetLayers });
            if (insetMap.getSource('inset-aoi')) insetMap.getSource('inset-aoi').setData(config.aoi);
            if (inset.featureBounds) {
              const fb = expandBounds(inset.featureBounds, 0.18);
              insetMap.fitBounds(fb, { padding: 48, maxZoom: 14, animate: false, duration: 0 });
            }
            try { insetMap.resize(); insetMap.triggerRepaint(); } catch (e) {}
            waitMapRenderable(insetMap, insetIdleMs, false).then(done);
          }
        };
        run();
      });
    }

    function tilesLoaded(map) {
      try {
        if (typeof map.areTilesLoaded === 'function') return map.areTilesLoaded();
        return map.loaded();
      } catch (e) {
        return false;
      }
    }

    /** Wait until Mapbox style + raster tiles are drawable (not just overlay idle). */
    function waitMapRenderable(map, timeoutMs, isReuse) {
      const ms = timeoutMs > 0 ? timeoutMs : (isReuse ? 28000 : 18000);
      const minMs = isReuse ? 1200 : 400;
      return new Promise((resolve) => {
        let settled = false;
        const started = Date.now();
        const done = (reason) => {
          if (settled) return;
          settled = true;
          resolve(reason);
        };
        let poll = null;
        const hardTimer = setTimeout(() => {
          if (poll) clearInterval(poll);
          done('render-timeout');
        }, ms);

        const tryReady = () => {
          const elapsed = Date.now() - started;
          if (map.loaded() && tilesLoaded(map) && basemapHasContent(map) && elapsed >= minMs) {
            clearTimeout(hardTimer);
            if (poll) clearInterval(poll);
            done(isReuse ? 'render-reuse-ready' : 'render-ready');
            return true;
          }
          return false;
        };

        const onIdle = () => {
          if (tryReady()) return;
          try { map.triggerRepaint(); } catch (e) {}
          map.once('idle', onIdle);
        };

        poll = setInterval(() => {
          if (tryReady()) return;
          if (Date.now() - started > ms) clearInterval(poll);
        }, 200);

        try {
          if (map.loaded()) {
            map.once('idle', onIdle);
            tryReady();
          } else {
            map.once('load', () => {
              map.once('idle', onIdle);
              tryReady();
            });
          }
        } catch (e) {
          clearTimeout(hardTimer);
          clearInterval(poll);
          done('render-error');
        }
      });
    }

    function createMainMap(config) {
      mainMap = new mapboxgl.Map({
        container: 'map',
        style: config.style || 'mapbox://styles/mapbox/satellite-streets-v12',
        center: config.center || [-98, 39],
        zoom: config.zoom || 10,
        interactive: false,
        attributionControl: false,
        preserveDrawingBuffer: true
      });
      window.mainMap = mainMap;
      mainMap.on('styleimagemissing', (e) => {
        if (e.id === 'parcel-icon') ensureParcelIcon(mainMap);
      });
    }

    window.applyCaptureConfig = function(config) {
      return new Promise((resolve, reject) => {
        try {
          window.mapReady = false;
          window.mapReadyReason = 'pending';
          const mainIdleMs = (config && config._idleTimeoutMs) || 22000;
          const insetIdleMs = (config && config._insetIdleTimeoutMs) || Math.min(mainIdleMs, 14000);
          mapboxgl.accessToken = config.token;
          document.getElementById('legend-root').innerHTML = buildLegendHtml(config.legend);

          const finish = (reason) => {
            window.mapReadyReason = reason || window.mapReadyReason || 'ok';
            window.mapReady = true;
            resolve(true);
          };

          destroyMainMap();
          createMainMap(config);
          mainMap.on('load', () => {
            ensureParcelIcon(mainMap);
            const render = () => {
              addLayers(mainMap, config);
              if (config.bounds) {
                mainMap.fitBounds(config.bounds, {
                  padding: config.fitPadding || 50, maxZoom: 16, animate: false, duration: 0
                });
              }
              setLeaderLine(mainMap, config.inset && config.inset.enabled ? config.inset.leaderLine : null);
              try { mainMap.resize(); mainMap.triggerRepaint(); } catch (e) {}
              waitMapRenderable(mainMap, mainIdleMs, false)
                .then((mainReason) => setupInset(config).then((insetReason) => finish(mainReason + '+' + insetReason)))
                .catch((err) => finish('error:' + (err && err.message ? err.message : String(err))));
            };
            if (layerNeedsWindTurbine(config)) {
              ensureWindTurbineIcon(mainMap).then(render);
            } else {
              render();
            }
          });
        } catch (err) {
          reject(err);
        }
      });
    };

    window.__INITIAL_CONFIG__ = {{INITIAL_CONFIG}};
  </script>
</body>
</html>
"""
