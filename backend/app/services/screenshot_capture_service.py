"""
Playwright-based screenshot capture for report map sections.
Renders a minimal Mapbox map with AOI and optional overlay layers, captures PNG.
Matches frontend useSectionLayers/sectionConfigs (AOI color, buffers, section-specific layers).
"""

import asyncio
import json
import logging
import os
import re
import time
import requests
from typing import Any, Dict, List, Optional, Tuple

from app.core.config import settings
from app.services.dataset_coverage_resolver import COVERED
from app.services.project_types import has_project_type

from app.services.screenshot_capture_shell import (
    MAP_CAPTURE_SHELL,
    MAPBOX_GL_CSS_URL,
    MAPBOX_GL_JS_URL,
)
from app.services.screenshot_section_config import (
    ENV_DATASET_TABS,
    WIND_ZONE_TABS,
    wind_zone_tab_category,
    build_map_config,
    env_dataset_tab_available,
    HURRICANE_BUFFER_KM,
    _buffer_geojson,
    _get_bounds as _section_bounds,
)

logger = logging.getLogger(__name__)

# Sections that don't have map layers - skip screenshot
EXCLUDED_SECTIONS = {
    "site_access",
    "system_design_equipment",
    "solar_resource",
    "energy_yield_analysis",
    "electricity-price",
    "interconnection",
    "permitting",
    # Text/table sections and supporting tasks: nothing in the PDF or web report reads their image.
    "feasibility_matrix",
    "county_sentiment_analysis",
    "iso_procedure_timeline",
    "bess_technology_overview",
    "bess_safety_requirements",
    "ai_report_insights",
}

# Simple sections: backend section_id -> frontend screenshot key (when they differ)
SIMPLE_SECTION_KEYS: Dict[str, str] = {
    "power_plants": "power-plants",
    "gas_pipelines": "gas-pipelines",
    "existing_datacenters": "existing-datacenters",
    "fiber_optics": "fiber-optics",
    "quality_of_life": "quality-of-life",
    "topography": "topography",
    "zoning": "zoning",
    "hurricanes": "hurricanes",
    "protected_species_analysis": "protected-species-analysis",
}

# Tabbed sections: (section_id, tab_id, screenshot_key). Frontend expects screenshot_key.
TABBED_SCREENSHOT_KEYS: List[Tuple[str, str, str]] = [
    ("electrical", "service-territory", "service-territory"),
    ("electrical", "distribution", "distribution"),
    ("electrical", "distribution-bess", "distribution-bess"),
    ("electrical", "transmission", "transmission"),
    ("electrical", "substations", "substations"),
    ("environmental_due_diligence", "federal-wetlands", "federal-wetlands"),
    ("environmental_due_diligence", "state-wetlands", "state-wetlands"),
    ("environmental_due_diligence", "fema", "fema"),
    ("environmental_due_diligence", "te-species", "te-species"),
    ("environmental_due_diligence", "archaeological", "archaeological"),
    ("environmental_due_diligence", "archaeological-state", "archaeological-state"),
    ("environmental_due_diligence", "conservation", "conservation"),
    ("environmental_due_diligence", "land-cover", "land-cover"),
    ("environmental_due_diligence", "state-species", "state-species"),
    ("environmental_due_diligence", "mining", "mining"),
    ("environmental_due_diligence", "oil-gas-wells", "oil-gas-wells"),
    ("waterbodies", "nearby-water-body", "nearby-water-body"),
    ("water_wells", "water-wells", "water-wells"),
    ("soil_survey", "soil-analysis", "soil-analysis"),
    ("soil_survey", "corrosivity", "corrosivity"),
    ("soil_survey", "ph", "ph"),
    ("soil_survey", "hydric", "hydric"),
    ("soil_survey", "hydrologic_group", "hydrologic_group"),
    ("soil_survey", "kfactor", "kfactor"),
    ("soil_survey", "flooding", "flooding"),
    ("soil_survey", "water_table", "water_table"),
    ("soil_survey", "bedrock_depth", "bedrock_depth"),
    ("soil_survey", "farmland_classification", "farmland_classification"),
    ("financial_incentives", "low-income", "low-income"),
    ("financial_incentives", "energy-community", "energy-community"),
    ("financial_incentives", "opportunity-zones", "opportunity-zones"),
    ("aviation_communication_compliance", "aviation-communication-compliance", "aviation-communication-compliance"),
    ("aviation_communication_compliance", "fcc", "fcc"),
    ("aviation_communication_compliance", "faa-notice-criteria", "faa-notice-criteria"),
    ("meteorology_assessment", "wind-zone", "wind-zone"),
    ("meteorology_assessment", "wind-zone-alt", "wind-zone-alt"),
]

ARCHAEOLOGICAL_TAB_IDS = ("archaeological", "archaeological-state")
SOLAR_DISTRIBUTION_TAB_ID = "distribution"
BESS_DISTRIBUTION_TAB_ID = "distribution-bess"

# Match old browser-based capture: 1280x720 (16:9), JPEG for smaller file size
SCREENSHOT_WIDTH = 1280
SCREENSHOT_HEIGHT = 720
SCREENSHOT_FORMAT = "jpeg"  # JPEG ~200-500KB vs PNG ~5MB
SCREENSHOT_QUALITY = int(os.getenv("SCREENSHOT_QUALITY", "84"))  # 0-100 for JPEG
SCREENSHOT_SETTLE_MS = int(os.getenv("SCREENSHOT_SETTLE_MS", "120"))
SCREENSHOT_SETTLE_MS_DEBUG = int(os.getenv("SCREENSHOT_SETTLE_MS_DEBUG", str(SCREENSHOT_SETTLE_MS)))
SCREENSHOT_PARALLEL_PAGES = max(1, int(os.getenv("SCREENSHOT_PARALLEL_PAGES", "3")))
SCREENSHOT_USE_SET_CONTENT = os.getenv("SCREENSHOT_USE_SET_CONTENT", "1").lower() not in (
    "0",
    "false",
    "no",
)
SCREENSHOT_REUSE_SHELL = os.getenv("SCREENSHOT_REUSE_SHELL", "0").lower() not in (
    "0",
    "false",
    "no",
)
SCREENSHOT_MAP_READY_TIMEOUT_MS = int(os.getenv("SCREENSHOT_MAP_READY_TIMEOUT_MS", "35000"))
SCREENSHOT_MAP_IDLE_TIMEOUT_MS = int(os.getenv("SCREENSHOT_MAP_IDLE_TIMEOUT_MS", "18000"))
# Hurricane tracks come from NOAA vector tiles that are often slow; the PDF must still get the
# map, so it is captured leniently: a longer idle wait, then a check that every tile has loaded,
# retried before the best image so far is kept.
SCREENSHOT_HURRICANE_IDLE_TIMEOUT_MS = int(
    os.getenv("SCREENSHOT_HURRICANE_IDLE_TIMEOUT_MS", "45000")
)
SCREENSHOT_HURRICANE_TILE_WAIT_MS = int(os.getenv("SCREENSHOT_HURRICANE_TILE_WAIT_MS", "30000"))
SCREENSHOT_HURRICANE_ATTEMPTS = max(1, int(os.getenv("SCREENSHOT_HURRICANE_ATTEMPTS", "2")))
SCREENSHOT_INSET_IDLE_TIMEOUT_MS = int(os.getenv("SCREENSHOT_INSET_IDLE_TIMEOUT_MS", "12000"))
SCREENSHOT_APPLY_CONFIG_TIMEOUT_MS = int(os.getenv("SCREENSHOT_APPLY_CONFIG_TIMEOUT_MS", "60000"))
SCREENSHOT_SET_CONTENT_TIMEOUT_MS = int(os.getenv("SCREENSHOT_SET_CONTENT_TIMEOUT_MS", "30000"))
SCREENSHOT_SHELL_READY_TIMEOUT_MS = int(os.getenv("SCREENSHOT_SHELL_READY_TIMEOUT_MS", "15000"))
SCREENSHOT_PAGE_TIMEOUT_MS = int(os.getenv("SCREENSHOT_PAGE_TIMEOUT_MS", "60000"))

# For testing: set SCREENSHOT_DEBUG_UI=1 or HEADLESS=0 to show browser window during capture
SCREENSHOT_DEBUG_UI = (
    os.getenv("SCREENSHOT_DEBUG_UI", "").lower() in ("1", "true", "yes")
    or os.getenv("HEADLESS", "1").lower() in ("0", "false")
)

# Chromium flags required for running inside Docker containers
_CHROMIUM_ARGS = ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"]


def _safe_json_for_script(value: Any) -> str:
    """Serialize JSON for safe inlining inside a <script> tag.

    Escapes sequences that would otherwise break the surrounding script block:
    - ``<`` / ``>`` / ``&`` so a data value containing ``</script>`` cannot
      prematurely close the tag (which would leave ``window.applyCaptureConfig``
      undefined for every capture).
    - U+2028 / U+2029, which are invalid in JS string literals in some engines.
    """
    return (
        json.dumps(value)
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def _build_shell_html(config: Dict[str, Any]) -> str:
    """Inline HTML for Playwright set_content (never written to disk or served over HTTP)."""
    return (
        MAP_CAPTURE_SHELL.replace("{{WIDTH}}", str(SCREENSHOT_WIDTH))
        .replace("{{HEIGHT}}", str(SCREENSHOT_HEIGHT))
        .replace("{{INITIAL_CONFIG}}", _safe_json_for_script(config))
    )


def _config_for_playwright(config: Dict[str, Any]) -> Dict[str, Any]:
    """Attach shell idle timeouts (not persisted to report JSON)."""
    out = dict(config)
    out["_idleTimeoutMs"] = (
        max(SCREENSHOT_MAP_IDLE_TIMEOUT_MS, SCREENSHOT_HURRICANE_IDLE_TIMEOUT_MS)
        if config.get("sectionId") == "hurricanes"
        else SCREENSHOT_MAP_IDLE_TIMEOUT_MS
    )
    out["_insetIdleTimeoutMs"] = SCREENSHOT_INSET_IDLE_TIMEOUT_MS
    return out


async def _force_map_ready(page, section_label: str, reason: str) -> None:
    """Unblock Playwright when applyCaptureConfig or mapReady wait times out."""
    try:
        await page.evaluate(
            """(reason) => {
              window.mapReady = true;
              window.mapReadyReason = reason;
            }""",
            reason,
        )
    except Exception as exc:
        logger.warning(
            "[SS capture] could not force mapReady for %s: %s",
            section_label,
            exc,
        )


async def _evaluate_apply_config(
    page,
    config: Dict[str, Any],
    section_label: str,
    *,
    timeout_ms: int = SCREENSHOT_APPLY_CONFIG_TIMEOUT_MS,
) -> None:
    """Run applyCaptureConfig with a hard asyncio timeout."""
    pw_config = _config_for_playwright(config)
    try:
        await asyncio.wait_for(
            page.evaluate("(cfg) => window.applyCaptureConfig(cfg)", pw_config),
            timeout=timeout_ms / 1000.0,
        )
    except asyncio.TimeoutError:
        logger.warning(
            "[SS capture] applyCaptureConfig timed out for %s (limit=%dms)",
            section_label,
            timeout_ms,
        )
        await _force_map_ready(page, section_label, "python-apply-timeout")
    except Exception as exc:
        logger.warning(
            "[SS capture] applyCaptureConfig failed for %s: %s",
            section_label,
            exc,
        )
        raise


async def _apply_config_defined(page) -> bool:
    """True if the shell script has finished defining window.applyCaptureConfig."""
    try:
        return bool(
            await page.evaluate("() => typeof window.applyCaptureConfig === 'function'")
        )
    except Exception:
        return False


async def _ensure_mapbox_loaded(page, section_label: str) -> None:
    """Load Mapbox GL JS explicitly and wait until it is available.

    The library is loaded via an awaited add_script_tag rather than a
    parser-blocking <script src> in the shell HTML, so the inline script that
    defines window.applyCaptureConfig never races against DOMContentLoaded.
    add_script_tag resolves only after the script has executed and raises a
    clear error if the CDN is unreachable.
    """
    already = False
    try:
        already = bool(await page.evaluate("() => typeof window.mapboxgl !== 'undefined'"))
    except Exception:
        already = False
    if already:
        return

    try:
        await page.add_style_tag(url=MAPBOX_GL_CSS_URL)
    except Exception as exc:
        # CSS is non-critical (controls/attribution are disabled); log and continue.
        logger.warning("[SS capture] Mapbox GL CSS load failed for %s: %s", section_label, exc)

    try:
        await page.add_script_tag(url=MAPBOX_GL_JS_URL)
    except Exception as exc:
        raise RuntimeError(
            f"failed to load Mapbox GL JS from {MAPBOX_GL_JS_URL} for {section_label} "
            f"(check network egress/CDN reachability from the worker): {exc}"
        ) from exc

    await page.wait_for_function(
        "() => typeof window.mapboxgl !== 'undefined'",
        timeout=SCREENSHOT_SHELL_READY_TIMEOUT_MS,
    )


async def _set_shell_content(page, config: Dict[str, Any], section_label: str) -> None:
    setattr(page, "_epsa_shell_loaded", False)
    await page.set_content(
        _build_shell_html(_config_for_playwright(config)),
        wait_until="domcontentloaded",
        timeout=SCREENSHOT_SET_CONTENT_TIMEOUT_MS,
    )
    # The inline shell script defines applyCaptureConfig with no external
    # dependency, so it runs deterministically at set_content time. Verify it,
    # then load Mapbox GL (needed only when applyCaptureConfig actually runs).
    try:
        await page.wait_for_function(
            "() => typeof window.applyCaptureConfig === 'function'",
            timeout=SCREENSHOT_SHELL_READY_TIMEOUT_MS,
        )
    except Exception as exc:
        raise RuntimeError(
            f"capture shell failed to define applyCaptureConfig for {section_label} "
            f"(inline script did not run; a config value may have broken the script): {exc}"
        ) from exc

    await _ensure_mapbox_loaded(page, section_label)
    setattr(page, "_epsa_shell_loaded", True)


async def _log_hurricane_screenshot_state(page, section_label: str, started: float, note: str) -> None:
    """Log why a hurricane screenshot is empty or slow versus the report-page map."""
    elapsed = time.monotonic() - started
    try:
        info = await page.evaluate(
            """() => {
              const map = window.mainMap;
              let featureCount = null;
              let sourceLoaded = null;
              let tilesLoaded = null;
              try {
                if (map && map.getStyle) {
                  const layerIds = (map.getStyle().layers || [])
                    .map((layer) => layer.id)
                    .filter((id) => id.indexOf('overlay-') === 0 && id.indexOf('-line') !== -1);
                  featureCount = layerIds.length
                    ? map.queryRenderedFeatures({ layers: layerIds }).length
                    : 0;
                  sourceLoaded = map.getSource('overlay-0')
                    ? map.isSourceLoaded('overlay-0')
                    : false;
                  tilesLoaded = typeof map.areTilesLoaded === 'function'
                    ? map.areTilesLoaded()
                    : null;
                }
              } catch (err) {
                featureCount = 'error';
              }
              return {
                mapReady: !!window.mapReady,
                mapReadyReason: window.mapReadyReason || null,
                featureCount,
                sourceLoaded,
                tilesLoaded,
              };
            }"""
        )
    except Exception as exc:
        logger.warning(
            "[SS hurricane] %s diagnostics failed after %.1fs (%s): %s",
            section_label,
            elapsed,
            note,
            exc,
        )
        return
    logger.warning(
        "[SS hurricane] %s %s elapsed=%.1fs ready=%s reason=%s features=%s "
        "sourceLoaded=%s tilesLoaded=%s. Frontend is faster because the report "
        "page already has NOAA tiles in the browser cache and paints tracks as "
        "they arrive; Playwright starts cold and waits for rendered features.",
        section_label,
        note,
        elapsed,
        info.get("mapReady"),
        info.get("mapReadyReason"),
        info.get("featureCount"),
        info.get("sourceLoaded"),
        info.get("tilesLoaded"),
    )


_HURRICANE_TILE_RE = re.compile(r"/hurricane/tiles/(\d+)/(\d+)/(\d+)\.pbf")


async def _serve_hurricane_tile(route) -> None:
    """Answer the shell's hurricane tile requests in-process.

    The tile URL points at the EPSA proxy, which requires a signed-in user; headless Chromium has
    no token, so every track tile came back 403 and the PDF map showed no storms. Serve the bytes
    from the same Redis/NOAA fetcher the proxy uses instead.
    """
    from app.api.v1.endpoints.hurricane_proxy import fetch_hurricane_tile_bytes

    match = _HURRICANE_TILE_RE.search(route.request.url)
    content = None
    if match:
        z, x, y = (int(v) for v in match.groups())
        for _ in range(2):
            try:
                content = await fetch_hurricane_tile_bytes(z, x, y)
            except Exception as exc:
                logger.warning("[SS hurricane] tile %s/%s/%s fetch failed: %s", z, x, y, exc)
            if content is not None:
                break
    if content is None:
        await route.fulfill(status=204, body=b"")
        return
    await route.fulfill(
        status=200,
        body=content,
        headers={"Content-Type": "application/x-protobuf", "Access-Control-Allow-Origin": "*"},
    )


async def _apply_config_on_page(page, config: Dict[str, Any], section_label: str) -> None:
    """Load or update the capture shell and wait until maps are ready."""
    shell_loaded = getattr(page, "_epsa_shell_loaded", False)
    inset_on = bool((config.get("inset") or {}).get("enabled"))
    hurricane = config.get("sectionId") == "hurricanes"
    started = time.monotonic()
    if hurricane and not getattr(page, "_epsa_hurricane_routed", False):
        await page.route("**/hurricane/tiles/**", _serve_hurricane_tile)
        setattr(page, "_epsa_hurricane_routed", True)
    if hurricane:
        try:
            from app.api.v1.endpoints.hurricane_proxy import prefetch_hurricane_tiles

            warmed = await prefetch_hurricane_tiles(config.get("bounds"))
            logger.info(
                "[SS hurricane] %s prefetch finished in %.1fs warmed=%s",
                section_label,
                time.monotonic() - started,
                warmed,
            )
        except Exception as prefetch_exc:
            logger.warning("[SS hurricane] %s tile prefetch failed: %s", section_label, prefetch_exc)

    reuse = (
        SCREENSHOT_REUSE_SHELL
        and shell_loaded
        and SCREENSHOT_USE_SET_CONTENT
        and await _apply_config_defined(page)
    )
    if reuse:
        try:
            await _evaluate_apply_config(page, config, section_label)
        except Exception:
            await _set_shell_content(page, config, section_label)
            await _evaluate_apply_config(page, config, section_label)
    else:
        await _set_shell_content(page, config, section_label)
        await _evaluate_apply_config(page, config, section_label)

    timeout_ms = SCREENSHOT_MAP_READY_TIMEOUT_MS + (8000 if inset_on else 0)
    if hurricane:
        timeout_ms = max(timeout_ms, SCREENSHOT_HURRICANE_IDLE_TIMEOUT_MS + 2000)
    try:
        await page.wait_for_function("window.mapReady === true", timeout=timeout_ms)
        if hurricane:
            await _log_hurricane_screenshot_state(page, section_label, started, "mapReady")
    except Exception as exc:
        if hurricane:
            await _log_hurricane_screenshot_state(
                page,
                section_label,
                started,
                f"timeout after {timeout_ms}ms ({exc})",
            )
        logger.warning(
            "[SS capture] mapReady wait failed for %s: %s",
            section_label,
            exc,
        )
        await _force_map_ready(page, section_label, "python-mapready-timeout")


def _configure_playwright_page(page) -> None:
    page.set_default_timeout(SCREENSHOT_PAGE_TIMEOUT_MS)
    page.set_default_navigation_timeout(SCREENSHOT_SET_CONTENT_TIMEOUT_MS)


def _make_parallel_capture_worker(
    page,
    worker_idx: int,
    *,
    geojson: Dict[str, Any],
    results: Dict[str, Any],
    token: str,
    style_url: str,
    project_id: str,
    job_id: str,
    screenshots: Dict[str, str],
    stats: Dict[str, int],
    in_flight: set,
    key_lock: asyncio.Lock,
    queue: asyncio.Queue,
):
    async def worker() -> None:
        while True:
            target = await queue.get()
            if target is None:
                queue.task_done()
                return
            section_id, tab_id, parcel_number = target
            try:
                await _capture_target_with_page(
                    page,
                    geojson,
                    results,
                    section_id,
                    tab_id,
                    token,
                    style_url,
                    project_id,
                    job_id,
                    screenshots,
                    stats,
                    in_flight,
                    key_lock,
                    parcel_number,
                )
            except Exception as e:
                stats["failed"] = stats.get("failed", 0) + 1
                label = f"{section_id}/{tab_id}" if tab_id else section_id
                logger.warning(
                    "[SS capture] worker %s failed %s: %s",
                    worker_idx,
                    label,
                    e,
                    exc_info=True,
                )
            finally:
                queue.task_done()

    return worker


async def _upload_screenshot_bytes(
    screenshot_key: str,
    img: bytes,
    project_id: str,
    job_id: str,
    screenshots: Dict[str, str],
    stats: Dict[str, int],
    *,
    fmt: str = SCREENSHOT_FORMAT,
) -> None:
    """Upload screenshot bytes and keep counters updated."""
    from app.services.storage_service import storage_service

    try:
        path = storage_service.upload_screenshot(
            project_id, job_id, screenshot_key, img, fmt=fmt
        )
        screenshots[screenshot_key] = path
        stats["captured"] = stats.get("captured", 0) + 1
        logger.info(f"[SS capture] OK {screenshot_key} -> {path} ({len(img)} bytes)")
    except Exception as e:
        stats["failed"] = stats.get("failed", 0) + 1
        logger.warning(
            f"Failed to upload screenshot for {screenshot_key}: {e}",
            exc_info=True,
        )


async def _claim_screenshot_key(
    screenshot_key: str,
    screenshots: Dict[str, str],
    in_flight: set,
    key_lock: asyncio.Lock,
) -> bool:
    """Claim a screenshot key so only one worker captures it."""
    async with key_lock:
        if screenshot_key in screenshots or screenshot_key in in_flight:
            return False
        in_flight.add(screenshot_key)
        return True


async def _release_screenshot_key(
    screenshot_key: str,
    in_flight: set,
    key_lock: asyncio.Lock,
) -> None:
    async with key_lock:
        in_flight.discard(screenshot_key)


def _resolve_tab_screenshot_key(section_id: str, tab_id: str) -> Optional[str]:
    for sec_id, tab, screenshot_key in TABBED_SCREENSHOT_KEYS:
        if sec_id == section_id and tab == tab_id:
            return screenshot_key
    return None


def _land_ownership_parcel_count(results: Dict[str, Any]) -> int:
    """Number of parcels in the land ownership section (for per-parcel screenshots)."""
    sec = results.get("land_ownership_details")
    data = sec.get("data") if isinstance(sec, dict) else None
    if not isinstance(data, dict):
        return 0
    parcels = data.get("parcels") or data.get("parcelData") or []
    return len(parcels) if isinstance(parcels, list) else 0


def _archaeological_analysis(
    results: Dict[str, Any],
    section_data: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    payloads: List[Dict[str, Any]] = []
    env = results.get("environmental_due_diligence") if isinstance(results, dict) else None
    if isinstance(env, dict):
        payloads.append(env)
        data = env.get("data")
        if isinstance(data, dict):
            payloads.append(data)
    if isinstance(section_data, dict):
        payloads.append(section_data)
        data = section_data.get("data")
        if isinstance(data, dict):
            payloads.append(data)
    for payload in payloads:
        analysis = payload.get("archaeological_analysis")
        if isinstance(analysis, dict):
            return analysis
    return None


def _capture_archaeological_tab(
    tab_id: str,
    results: Dict[str, Any],
    section_data: Optional[Dict[str, Any]] = None,
) -> bool:
    """Skip archaeological maps that would show no sites at that level."""
    analysis = _archaeological_analysis(results, section_data)
    if tab_id == "archaeological-state":
        if not analysis or analysis.get("state_dataset") != COVERED:
            return False
        count = analysis.get("state_count")
    else:
        if not analysis:
            return True
        count = analysis.get("national_count")
    return count is None or int(count) > 0


def _capture_env_dataset_tab(
    tab_id: str,
    results: Dict[str, Any],
    section_data: Optional[Dict[str, Any]] = None,
    section_id: str = "environmental_due_diligence",
) -> bool:
    """Skip DDR dataset tabs not generated for this project type or without data coverage."""
    payload = section_data if isinstance(section_data, dict) else results.get(section_id)
    if isinstance(payload, dict) and isinstance(payload.get("data"), dict):
        payload = payload["data"]
    return isinstance(payload, dict) and env_dataset_tab_available(payload, tab_id)


def _capture_notice_criteria_tab(
    results: Dict[str, Any],
    section_data: Optional[Dict[str, Any]] = None,
) -> bool:
    """Only when the FAA notice criteria screen ran (it carries the points and airports to draw)."""
    payload = section_data if isinstance(section_data, dict) else results.get("aviation_communication_compliance")
    if isinstance(payload, dict) and isinstance(payload.get("data"), dict):
        payload = payload["data"]
    notice = payload.get("notice_criteria") if isinstance(payload, dict) else None
    return isinstance(notice, dict) and bool(notice.get("screened_points") or notice.get("nearby_airports"))


def _capture_wind_zone_tab(
    results: Dict[str, Any],
    section_data: Optional[Dict[str, Any]] = None,
    tab_id: str = "wind-zone",
) -> bool:
    """Skip the wind zone map when the site has no ASCE 7-22 wind speed (e.g. outside the US).

    The second map ("wind-zone-alt") is only drawn for hybrids whose technologies fall in
    different Risk Categories.
    """
    payload = section_data if isinstance(section_data, dict) else results.get("meteorology_assessment")
    for key in ("data", "meteorologyData"):
        if isinstance(payload, dict) and isinstance(payload.get(key), dict):
            payload = payload[key]
    wind_zone = payload.get("windZone") if isinstance(payload, dict) else None
    if not (isinstance(wind_zone, dict) and wind_zone.get("basic_wind_speed_mph") is not None):
        return False
    return tab_id != "wind-zone-alt" or wind_zone_tab_category({"windZone": wind_zone}, tab_id) is not None


def _bess_feature_count(
    results: Dict[str, Any],
    section_data: Optional[Dict[str, Any]] = None,
) -> int:
    """Number of BESS distribution features within a mile of the site (what the BESS map draws)."""
    payload = section_data if isinstance(section_data, dict) else results.get("electrical")
    if isinstance(payload, dict) and isinstance(payload.get("data"), dict):
        payload = payload["data"]
    collection = payload.get("bess_distribution_1mi") if isinstance(payload, dict) else None
    features = collection.get("features") if isinstance(collection, dict) else None
    return len(features) if isinstance(features, list) else 0


def _capture_bess_distribution_tab(
    results: Dict[str, Any],
    section_data: Optional[Dict[str, Any]] = None,
    project_types: Optional[List[str]] = None,
) -> bool:
    """Only for projects that include BESS and have BESS lines within a mile to draw.

    BESS lines are queried for every project, so having features does not mean the project
    includes BESS. Without project types (single-section captures) only the features are checked.
    """
    if project_types is not None and not has_project_type(project_types, "bess"):
        return False
    return _bess_feature_count(results, section_data) > 0


def _should_capture_tab(
    section_id: str,
    tab_id: str,
    results: Dict[str, Any],
    section_data: Optional[Dict[str, Any]] = None,
    project_types: Optional[List[str]] = None,
) -> bool:
    """Whether a tabbed map is captured. Every capture path must go through this one check."""
    if tab_id in ARCHAEOLOGICAL_TAB_IDS:
        return _capture_archaeological_tab(tab_id, results, section_data)
    if tab_id in WIND_ZONE_TABS:
        return _capture_wind_zone_tab(results, section_data, tab_id)
    if tab_id == "faa-notice-criteria":
        return _capture_notice_criteria_tab(results, section_data)
    if tab_id in ENV_DATASET_TABS:
        return _capture_env_dataset_tab(tab_id, results, section_data, section_id)
    if section_id == "electrical" and tab_id == BESS_DISTRIBUTION_TAB_ID:
        return _capture_bess_distribution_tab(results, section_data, project_types)
    if section_id == "electrical" and tab_id == SOLAR_DISTRIBUTION_TAB_ID:
        return project_types is None or has_project_type(project_types, "solar")
    return True


def _targets_for_section(
    results: Dict[str, Any],
    section_id: str,
    project_types: Optional[List[str]] = None,
) -> List[Tuple[str, Optional[str], Optional[int]]]:
    if section_id in EXCLUDED_SECTIONS:
        return []
    targets: List[Tuple[str, Optional[str], Optional[int]]] = []
    tabbed_section_ids = {t[0] for t in TABBED_SCREENSHOT_KEYS}
    if section_id in tabbed_section_ids:
        for sec_id, tab_id, _ in TABBED_SCREENSHOT_KEYS:
            if sec_id != section_id:
                continue
            if not _should_capture_tab(sec_id, tab_id, results, project_types=project_types):
                continue
            targets.append((section_id, tab_id, None))
        return targets
    if section_id == "fcc" and "aviation_communication_compliance" in results:
        # FCC is captured via aviation tab.
        targets.append(("aviation_communication_compliance", "fcc", None))
        return targets
    # Overview (all parcels) capture for every section.
    targets.append((section_id, None, None))
    # Land ownership: one extra highlighted screenshot per parcel.
    if section_id == "land_ownership_details":
        for parcel_number in range(1, _land_ownership_parcel_count(results) + 1):
            targets.append((section_id, None, parcel_number))
    return targets


async def _capture_target_with_page(
    page,
    geojson: Dict[str, Any],
    results: Dict[str, Any],
    section_id: str,
    tab_id: Optional[str],
    token: str,
    style_url: str,
    project_id: str,
    job_id: str,
    screenshots: Dict[str, str],
    stats: Dict[str, int],
    in_flight: set,
    key_lock: asyncio.Lock,
    parcel_number: Optional[int] = None,
) -> None:
    if section_id in EXCLUDED_SECTIONS:
        return

    if tab_id is not None:
        screenshot_key = _resolve_tab_screenshot_key(section_id, tab_id)
        if not screenshot_key:
            return
        section_data = results.get("fcc") if tab_id == "fcc" else results.get(section_id)
        if not section_data or not isinstance(section_data, dict):
            return
    else:
        screenshot_key = SIMPLE_SECTION_KEYS.get(section_id, section_id)
        if parcel_number is not None and section_id == "land_ownership_details":
            screenshot_key = f"land_ownership_details_parcel_{parcel_number}"
        if section_id == "fcc" and "aviation_communication_compliance" in results:
            logger.info("[SS capture] Skipping standalone FCC capture (handled by aviation tabbed FCC)")
            return
        section_data = results.get(section_id)
        if section_id != "zoning" and (not section_data or not isinstance(section_data, dict)):
            return

    claimed = await _claim_screenshot_key(screenshot_key, screenshots, in_flight, key_lock)
    if not claimed:
        logger.info(f"[SS capture] Skipping duplicate/in-flight screenshot key: {screenshot_key}")
        return

    try:
        if tab_id is not None:
            logger.info(f"[SS capture] Capturing tabbed section: {section_id}/{tab_id} -> {screenshot_key}")
            config = build_map_config(
                section_id=section_id,
                tab_id=tab_id,
                geojson=geojson,
                section_data=section_data,
                token=token,
                style_url=style_url,
            )
            img = await _capture_one_with_page(
                page,
                config,
                f"[{screenshot_key}]",
                expect_bess_overlay=_expects_bess_overlay(section_id, tab_id, results, section_data),
            )
            if img:
                await _upload_screenshot_bytes(
                    screenshot_key, img, project_id, job_id, screenshots, stats
                )
            else:
                stats["failed"] = stats.get("failed", 0) + 1
                logger.warning(f"[SS capture] No image for {section_id}/{tab_id} ({screenshot_key})")
            return

        if section_id == "zoning":
            img = _capture_zoning_screenshot_via_api(geojson)
            if img:
                await _upload_screenshot_bytes(
                    screenshot_key,
                    img,
                    project_id,
                    job_id,
                    screenshots,
                    stats,
                    fmt="png",
                )
            else:
                stats["failed"] = stats.get("failed", 0) + 1
                logger.warning(f"[SS capture] No image for {section_id} ({screenshot_key})")
            return

        config = build_map_config(
            section_id=section_id,
            tab_id=None,
            geojson=geojson,
            section_data=section_data,
            token=token,
            style_url=style_url,
            highlight_parcel_number=parcel_number,
        )
        img = await _capture_one_with_page(page, config, f"[{screenshot_key}]")
        if img:
            await _upload_screenshot_bytes(
                screenshot_key, img, project_id, job_id, screenshots, stats
            )
        else:
            stats["failed"] = stats.get("failed", 0) + 1
            logger.warning(f"[SS capture] No image for {section_id} ({screenshot_key})")
    finally:
        await _release_screenshot_key(screenshot_key, in_flight, key_lock)

def _get_bounds(geojson: Dict[str, Any]) -> Optional[List[List[float]]]:
    """Extract bounds [[west, south], [east, north]] from GeoJSON."""
    try:
        features = geojson.get("features", [])
        if not features:
            geom = geojson.get("geometry")
            if geom:
                features = [{"geometry": geom}]
        if not features:
            return None
        lngs, lats = [], []
        for f in features:
            geom = f.get("geometry") or f
            if geom.get("type") == "Point":
                coords = geom.get("coordinates", [])
                if len(coords) >= 2:
                    lngs.append(coords[0])
                    lats.append(coords[1])
            elif geom.get("type") in ("Polygon", "MultiPolygon"):
                coords = geom.get("coordinates", [])
                for ring in (coords[0] if geom["type"] == "Polygon" else coords[0][0]):
                    for c in ring:
                        if len(c) >= 2:
                            lngs.append(c[0])
                            lats.append(c[1])
        if lngs and lats:
            return [[min(lngs), min(lats)], [max(lngs), max(lats)]]
    except Exception:
        pass
    return None


def _get_geojson_center(geojson: Dict[str, Any]) -> Optional[Tuple[float, float]]:
    """Return (lng, lat) center from GeoJSON; robust across feature/geometry shapes."""
    coords: List[Tuple[float, float]] = []

    def _collect_from_coords(value: Any) -> None:
        if not isinstance(value, (list, tuple)) or not value:
            return
        if (
            len(value) >= 2
            and isinstance(value[0], (int, float))
            and isinstance(value[1], (int, float))
        ):
            coords.append((float(value[0]), float(value[1])))
            return
        for item in value:
            _collect_from_coords(item)

    def _collect_from_geojson(obj: Any) -> None:
        if not isinstance(obj, dict):
            return
        typ = obj.get("type")
        if typ == "FeatureCollection":
            for f in obj.get("features", []):
                _collect_from_geojson(f)
            return
        if typ == "Feature":
            _collect_from_geojson(obj.get("geometry"))
            return
        if "coordinates" in obj:
            _collect_from_coords(obj.get("coordinates"))

    _collect_from_geojson(geojson)

    if coords:
        lngs = [c[0] for c in coords]
        lats = [c[1] for c in coords]
        return ((min(lngs) + max(lngs)) / 2, (min(lats) + max(lats)) / 2)

    bounds = _get_bounds(geojson)
    if not bounds:
        return None
    west_south, east_north = bounds
    return ((west_south[0] + east_north[0]) / 2, (west_south[1] + east_north[1]) / 2)


def _capture_zoning_screenshot_via_api(
    geojson: Dict[str, Any], map_zoom_level: int = 15
) -> Optional[bytes]:
    """Fetch zoning screenshot directly from Zoneomics API (old zoning flow)."""
    center = _get_geojson_center(geojson)
    if not center:
        logger.warning("[SS capture] Zoning screenshot skipped: could not compute AOI center")
        return None

    api_key = os.getenv("ZONEOMICS_API_KEY")
    if not api_key:
        logger.warning("[SS capture] Zoning screenshot skipped: ZONEOMICS_API_KEY not configured")
        return None

    lng, lat = center
    try:
        response = requests.get(
            "https://api.zoneomics.com/v2/zoneScreenshot",
            params={
                "lat": lat,
                "lng": lng,
                "map_zoom_level": map_zoom_level,
                "api_key": api_key,
            },
            headers={"Accept": "image/png"},
            timeout=30,
        )

        if response.status_code in (400, 403):
            logger.info("[SS capture] Zoning screenshot: no data for AOI location")
            return None
        response.raise_for_status()
        return response.content
    except requests.RequestException as exc:
        logger.warning(f"[SS capture] Zoning screenshot API request failed: {exc}")
        return None


def _attach_console_listener(page, section_label: str):
    """Log browser JS errors.

    Uncaught page errors (e.g. a syntax error in the shell script) are always
    logged so failures are diagnosable in production. Verbose console.error
    output is only forwarded when SCREENSHOT_DEBUG_UI is on.
    """

    def on_pageerror(err):
        logger.warning("[Browser pageerror] %s: %s", section_label, err)

    page.on("pageerror", on_pageerror)

    if not SCREENSHOT_DEBUG_UI:
        return

    def on_console(msg):
        if getattr(msg, "type", "log") == "error":
            logger.error("[Browser console] %s: %s", section_label, getattr(msg, "text", msg))

    page.on("console", on_console)


def _expects_bess_overlay(
    section_id: str,
    tab_id: Optional[str],
    results: Dict[str, Any],
    section_data: Optional[Dict[str, Any]] = None,
) -> bool:
    """True only for the BESS map when it has lines to draw; otherwise the paint wait cannot succeed."""
    return (
        section_id == "electrical"
        and tab_id == BESS_DISTRIBUTION_TAB_ID
        and _bess_feature_count(results, section_data) > 0
    )


async def _capture_one_with_page(
    page,
    config: Dict[str, Any],
    section_label: str,
    *,
    expect_bess_overlay: bool = False,
) -> Optional[bytes]:
    """
    Capture one screenshot using an existing page.
    Uses in-memory HTML (set_content) and optional applyCaptureConfig reuse.
    """
    if config.get("sectionId") == "hurricanes":
        return await _capture_hurricane_with_page(page, config, section_label)
    await _apply_config_on_page(page, config, section_label)
    if expect_bess_overlay and not await _wait_for_bess_overlay(page, section_label):
        logger.warning(
            "[SS capture] BESS overlay was not painted for %s; recapturing once",
            section_label,
        )
        await _apply_config_on_page(page, config, section_label)
        await _wait_for_bess_overlay(page, section_label)
    return await _screenshot_page(page, section_label)


async def _wait_for_bess_overlay(page, section_label: str, timeout_ms: int = 12000) -> bool:
    """Wait until BESS line overlays are painted before the still image is taken."""
    try:
        await page.wait_for_function(
            """() => {
              const map = window.mainMap;
              try {
                if (!map || !map.loaded()) return false;
                const layers = ((map.getStyle() || {}).layers || [])
                  .filter((layer) => layer.id.indexOf('overlay-') === 0 && layer.id.indexOf('-line') !== -1)
                  .filter((layer) => {
                    try {
                      const color = map.getPaintProperty(layer.id, 'line-color');
                      return typeof color === 'string' && color.replace(/\\s/g, '').toLowerCase() === '#7c3aed';
                    } catch (e) {
                      return false;
                    }
                  })
                  .map((layer) => layer.id);
                if (!layers.length) return false;
                return map.queryRenderedFeatures({ layers }).length > 0;
              } catch (e) {
                return false;
              }
            }""",
            timeout=timeout_ms,
            polling=200,
        )
        return True
    except Exception as exc:
        logger.warning(
            "[SS capture] BESS overlay wait failed for %s: %s",
            section_label,
            exc,
        )
        return False


async def _screenshot_page(page, section_label: str) -> Optional[bytes]:
    settle_ms = SCREENSHOT_SETTLE_MS_DEBUG if SCREENSHOT_DEBUG_UI else SCREENSHOT_SETTLE_MS
    if settle_ms > 0:
        await asyncio.sleep(settle_ms / 1000.0)
    try:
        return await page.screenshot(
            type=SCREENSHOT_FORMAT,
            quality=SCREENSHOT_QUALITY if SCREENSHOT_FORMAT == "jpeg" else None,
            timeout=SCREENSHOT_PAGE_TIMEOUT_MS,
        )
    except Exception as exc:
        logger.warning("[SS capture] screenshot failed for %s: %s", section_label, exc)
        return None


async def _hurricane_tiles_loaded(page, timeout_ms: int) -> bool:
    """Wait until every tile has loaded and, when the map has a track layer, storms are drawn.

    A failed tile still counts as loaded to Mapbox, so tiles alone do not prove the tracks are there.
    """
    try:
        await page.wait_for_function(
            """() => {
              const map = window.mainMap;
              try {
                if (!map || !map.loaded() || !map.areTilesLoaded()) return false;
                const style = map.getStyle() || {};
                const sources = style.sources || {};
                const tracks = (style.layers || [])
                  .filter((l) => l.type === 'line' && String(l.source).indexOf('overlay-') === 0
                    && sources[l.source] && sources[l.source].type === 'vector')
                  .map((l) => l.id);
                return !tracks.length || map.queryRenderedFeatures({ layers: tracks }).length > 0;
              } catch (e) {
                return false;
              }
            }""",
            timeout=timeout_ms,
            polling=250,
        )
        return True
    except Exception:
        return False


async def _capture_hurricane_with_page(
    page, config: Dict[str, Any], section_label: str
) -> Optional[bytes]:
    """Capture the hurricane map leniently: retry until tiles load, never drop the image."""
    best: Optional[bytes] = None
    for attempt in range(1, SCREENSHOT_HURRICANE_ATTEMPTS + 1):
        started = time.monotonic()
        await _apply_config_on_page(page, config, section_label)
        loaded = await _hurricane_tiles_loaded(page, SCREENSHOT_HURRICANE_TILE_WAIT_MS)
        img = await _screenshot_page(page, section_label)
        best = img or best
        if loaded and img:
            logger.info(
                "[SS hurricane] %s captured with all tiles loaded (attempt %d, %.1fs)",
                section_label,
                attempt,
                time.monotonic() - started,
            )
            return img
        await _log_hurricane_screenshot_state(
            page, section_label, started, f"tiles not fully loaded on attempt {attempt}"
        )
    if best:
        logger.warning("[SS hurricane] %s keeping the last image; tiles never fully loaded", section_label)
    return best


async def _prefetch_hurricane_area(geojson: Dict[str, Any]) -> None:
    """Warm NOAA tiles for the hurricane viewport as soon as screenshot capture starts."""
    try:
        from app.api.v1.endpoints.hurricane_proxy import prefetch_hurricane_tiles

        buffer_geom = _buffer_geojson(geojson, HURRICANE_BUFFER_KM)
        bounds = _section_bounds(
            {"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": buffer_geom, "properties": {}}]}
        ) if buffer_geom else None
        warmed = await prefetch_hurricane_tiles(bounds, zooms=(6, 7, 8, 9), limit=64, budget_s=40)
        logger.info("[SS hurricane] early prefetch warmed %s tiles", warmed)
    except Exception as exc:
        logger.warning("[SS hurricane] early prefetch failed: %s", exc)


async def _capture_section_screenshot_async(
    section_id: str,
    geojson: Dict[str, Any],
    section_data: Optional[Dict[str, Any]] = None,
    tab_id: Optional[str] = None,
) -> Optional[bytes]:
    """
    Capture a PNG screenshot using Playwright Async API (safe inside asyncio).
    Uses build_map_config to match frontend useSectionLayers/sectionConfigs.
    NOTE: For batch capture, use capture_screenshots_for_report_async which reuses one browser.
    """
    token = getattr(settings, "MAPBOX_ACCESS_TOKEN", "") or os.getenv("MAPBOX_ACCESS_TOKEN", "")
    if not token:
        logger.warning("MAPBOX_ACCESS_TOKEN not set; skipping screenshot capture")
        return None

    try:
        from playwright.async_api import async_playwright
    except ImportError:
        logger.warning("Playwright not installed; run: pip install playwright && playwright install chromium")
        return None

    style_url = getattr(settings, "MAPBOX_STYLE_URL", "mapbox://styles/mapbox/satellite-streets-v12")
    config = build_map_config(
        section_id=section_id,
        tab_id=tab_id,
        geojson=geojson,
        section_data=section_data,
        token=token,
        style_url=style_url,
    )

    try:
        async with async_playwright() as p:
            headless = not SCREENSHOT_DEBUG_UI
            if SCREENSHOT_DEBUG_UI:
                logger.info("[SS capture] Debug UI mode: browser window will be visible")
            browser = await p.chromium.launch(headless=headless, args=_CHROMIUM_ARGS)
            context = None
            try:
                context = await browser.new_context(
                    viewport={"width": SCREENSHOT_WIDTH, "height": SCREENSHOT_HEIGHT},
                    device_scale_factor=1,
                )
                page = await context.new_page()
                section_label = f"{section_id}:{tab_id}" if tab_id else section_id
                _attach_console_listener(page, f"[{section_label}]")
                try:
                    return await _capture_one_with_page(
                        page,
                        config,
                        section_label,
                        expect_bess_overlay=_expects_bess_overlay(section_id, tab_id, {}, section_data),
                    )
                finally:
                    await page.close()
            finally:
                if context:
                    await context.close()
                await browser.close()
    except Exception as e:
        key = f"{section_id}:{tab_id}" if tab_id else section_id
        logger.warning(f"Screenshot capture failed for {key}: {e}")
        return None


def capture_section_screenshot(
    section_id: str,
    geojson: Dict[str, Any],
    section_data: Optional[Dict[str, Any]] = None,
) -> Optional[bytes]:
    """Sync wrapper for use outside asyncio (e.g. CLI)."""
    import asyncio
    return asyncio.run(_capture_section_screenshot_async(section_id, geojson, section_data))


async def _capture_tabbed_section_with_page(
    page,
    geojson: Dict[str, Any],
    results: Dict[str, Any],
    section_id: str,
    section_data: Dict[str, Any],
    token: str,
    style_url: str,
    project_id: str,
    job_id: str,
    screenshots: Dict[str, str],
    stats: Dict[str, int],
    in_flight: set,
    key_lock: asyncio.Lock,
    project_types: Optional[List[str]] = None,
) -> None:
    for sec_id, tab_id, screenshot_key in TABBED_SCREENSHOT_KEYS:
        if sec_id != section_id:
            continue
        if not _should_capture_tab(sec_id, tab_id, results, section_data, project_types):
            continue
        claimed = await _claim_screenshot_key(screenshot_key, screenshots, in_flight, key_lock)
        if not claimed:
            continue
        try:
            tab_section_data = results.get("fcc") if tab_id == "fcc" else section_data
            if tab_id == "fcc" and not tab_section_data:
                continue
            config = build_map_config(
                section_id=sec_id,
                tab_id=tab_id,
                geojson=geojson,
                section_data=tab_section_data,
                token=token,
                style_url=style_url,
            )
            img = await _capture_one_with_page(
                page,
                config,
                f"[{screenshot_key}]",
                expect_bess_overlay=_expects_bess_overlay(sec_id, tab_id, results, tab_section_data),
            )
            if img:
                await _upload_screenshot_bytes(
                    screenshot_key, img, project_id, job_id, screenshots, stats
                )
            else:
                stats["failed"] = stats.get("failed", 0) + 1
                logger.warning(f"[SS capture] No image for {sec_id}/{tab_id} ({screenshot_key})")
        finally:
            await _release_screenshot_key(screenshot_key, in_flight, key_lock)


async def _capture_simple_section_with_page(
    page,
    geojson: Dict[str, Any],
    results: Dict[str, Any],
    section_id: str,
    section_data: Dict[str, Any],
    token: str,
    style_url: str,
    project_id: str,
    job_id: str,
    screenshots: Dict[str, str],
    stats: Dict[str, int],
    in_flight: set,
    key_lock: asyncio.Lock,
) -> None:
    if section_id == "fcc" and "aviation_communication_compliance" in results:
        return

    screenshot_key = SIMPLE_SECTION_KEYS.get(section_id, section_id)
    claimed = await _claim_screenshot_key(screenshot_key, screenshots, in_flight, key_lock)
    if not claimed:
        return

    try:
        if section_id == "zoning":
            img = _capture_zoning_screenshot_via_api(geojson)
            if img:
                await _upload_screenshot_bytes(
                    screenshot_key,
                    img,
                    project_id,
                    job_id,
                    screenshots,
                    stats,
                    fmt="png",
                )
            else:
                stats["failed"] = stats.get("failed", 0) + 1
                logger.warning(f"[SS capture] No image for {section_id} ({screenshot_key})")
            return

        config = build_map_config(
            section_id=section_id,
            tab_id=None,
            geojson=geojson,
            section_data=section_data,
            token=token,
            style_url=style_url,
        )
        img = await _capture_one_with_page(page, config, f"[{screenshot_key}]")
        if img:
            await _upload_screenshot_bytes(
                screenshot_key,
                img,
                project_id,
                job_id,
                screenshots,
                stats,
            )
        else:
            stats["failed"] = stats.get("failed", 0) + 1
            logger.warning(f"[SS capture] No image for {section_id} ({screenshot_key})")
    finally:
        await _release_screenshot_key(screenshot_key, in_flight, key_lock)


async def _capture_section_with_page(
    page,
    geojson: Dict[str, Any],
    results: Dict[str, Any],
    section_id: str,
    token: str,
    style_url: str,
    project_id: str,
    job_id: str,
    screenshots: Dict[str, str],
    stats: Dict[str, int],
    tabbed_section_ids: set,
    in_flight: set,
    key_lock: asyncio.Lock,
    project_types: Optional[List[str]] = None,
) -> None:
    if section_id in EXCLUDED_SECTIONS:
        return
    section_data = results.get(section_id)
    if not section_data or not isinstance(section_data, dict):
        return

    if section_id in tabbed_section_ids:
        await _capture_tabbed_section_with_page(
            page,
            geojson,
            results,
            section_id,
            section_data,
            token,
            style_url,
            project_id,
            job_id,
            screenshots,
            stats,
            in_flight,
            key_lock,
            project_types,
        )
    else:
        await _capture_simple_section_with_page(
            page,
            geojson,
            results,
            section_id,
            section_data,
            token,
            style_url,
            project_id,
            job_id,
            screenshots,
            stats,
            in_flight,
            key_lock,
        )

    if (
        section_id == "fcc"
        and "aviation_communication_compliance" in results
        and "fcc" not in screenshots
    ):
        aviation_data = results.get("aviation_communication_compliance")
        if aviation_data and isinstance(aviation_data, dict):
            await _capture_tabbed_section_with_page(
                page,
                geojson,
                results,
                "aviation_communication_compliance",
                aviation_data,
                token,
                style_url,
                project_id,
                job_id,
                screenshots,
                stats,
                in_flight,
                key_lock,
                project_types,
            )


async def capture_screenshots_for_report_async(
    geojson: Dict[str, Any],
    results: Dict[str, Any],
    project_id: str,
    job_id: str,
    project_types: Optional[List[str]] = None,
) -> Dict[str, str]:
    """
    Capture screenshots for all sections in one browser session.
    project_types (primary type + hybrid components) skips technology-specific maps the report does not show.
    """
    token = getattr(settings, "MAPBOX_ACCESS_TOKEN", "") or os.getenv("MAPBOX_ACCESS_TOKEN", "")
    if not token:
        logger.warning("[SS capture] MAPBOX_ACCESS_TOKEN not set; skipping all screenshot capture")
        return {}

    screenshots: Dict[str, str] = {}
    tabbed_section_ids = {t[0] for t in TABBED_SCREENSHOT_KEYS}
    stats: Dict[str, int] = {"captured": 0, "failed": 0}
    style_url = getattr(settings, "MAPBOX_STYLE_URL", "mapbox://styles/mapbox/satellite-streets-v12")

    try:
        from playwright.async_api import async_playwright
    except ImportError:
        logger.warning("Playwright not installed; run: pip install playwright && playwright install chromium")
        return {}

    worker_count = 1 if SCREENSHOT_DEBUG_UI else SCREENSHOT_PARALLEL_PAGES

    async with async_playwright() as p:
        headless = not SCREENSHOT_DEBUG_UI
        if SCREENSHOT_DEBUG_UI:
            logger.info("[SS capture] Debug UI mode: browser window will be visible")
        browser = await p.chromium.launch(headless=headless, args=_CHROMIUM_ARGS)
        try:
            context = await browser.new_context(
                viewport={"width": SCREENSHOT_WIDTH, "height": SCREENSHOT_HEIGHT},
                device_scale_factor=1,
            )
            pages = []
            for idx in range(worker_count):
                page = await context.new_page()
                _configure_playwright_page(page)
                _attach_console_listener(page, f"[SS-{idx}]")
                pages.append(page)
            try:
                in_flight: set = set()
                key_lock = asyncio.Lock()
                queue: asyncio.Queue = asyncio.Queue()

                workers = [
                    asyncio.create_task(
                        _make_parallel_capture_worker(
                            pages[i],
                            i,
                            geojson=geojson,
                            results=results,
                            token=token,
                            style_url=style_url,
                            project_id=project_id,
                            job_id=job_id,
                            screenshots=screenshots,
                            stats=stats,
                            in_flight=in_flight,
                            key_lock=key_lock,
                            queue=queue,
                        )()
                    )
                    for i in range(len(pages))
                ]
                for section_id in list(results.keys()):
                    for target in _targets_for_section(results, section_id, project_types):
                        await queue.put(target)
                await queue.join()
                for _ in workers:
                    await queue.put(None)
                await asyncio.gather(*workers)
            finally:
                await context.close()
        finally:
            await browser.close()

    logger.info(
        f"[SS capture] Done project_id={project_id} captured={stats.get('captured', 0)} "
        f"failed={stats.get('failed', 0)} total={len(screenshots)}"
    )
    return screenshots


async def capture_screenshots_streaming_async(
    geojson: Dict[str, Any],
    results: Dict[str, Any],
    ready_queue: "asyncio.Queue[str]",
    done_event: asyncio.Event,
    project_id: str,
    job_id: str,
    with_hurricanes: bool = True,
    project_types: Optional[List[str]] = None,
) -> Dict[str, str]:
    """
    Start screenshot capture while sections are still generating.
    Reuses one browser/page and consumes ready section IDs from ready_queue.
    with_hurricanes=False (hurricanes not selected) skips the hurricane tab and its NOAA tile prefetch.
    project_types (primary type + hybrid components) skips technology-specific maps the report does not show.
    """
    token = getattr(settings, "MAPBOX_ACCESS_TOKEN", "") or os.getenv("MAPBOX_ACCESS_TOKEN", "")
    if not token:
        logger.warning("[SS capture] MAPBOX_ACCESS_TOKEN not set; skipping all screenshot capture")
        return {}

    screenshots: Dict[str, str] = {}
    stats: Dict[str, int] = {"captured": 0, "failed": 0}
    tabbed_section_ids = {t[0] for t in TABBED_SCREENSHOT_KEYS}
    style_url = getattr(settings, "MAPBOX_STYLE_URL", "mapbox://styles/mapbox/satellite-streets-v12")

    try:
        from playwright.async_api import async_playwright
    except ImportError:
        logger.warning("Playwright not installed; run: pip install playwright && playwright install chromium")
        return {}

    worker_count = 1 if SCREENSHOT_DEBUG_UI else SCREENSHOT_PARALLEL_PAGES

    async with async_playwright() as p:
        headless = not SCREENSHOT_DEBUG_UI
        if SCREENSHOT_DEBUG_UI:
            logger.info("[SS capture] Debug UI mode: browser window will be visible")
        browser = await p.chromium.launch(headless=headless, args=_CHROMIUM_ARGS)
        try:
            context = await browser.new_context(
                viewport={"width": SCREENSHOT_WIDTH, "height": SCREENSHOT_HEIGHT},
                device_scale_factor=1,
            )
            pages = []
            for idx in range(worker_count):
                page = await context.new_page()
                _configure_playwright_page(page)
                _attach_console_listener(page, f"[SS-stream-{idx}]")
                pages.append(page)
            if with_hurricanes:
                hurricane_page = await context.new_page()
                _configure_playwright_page(hurricane_page)
                _attach_console_listener(hurricane_page, "[SS-hurricane]")
            try:
                in_flight: set = set()
                key_lock = asyncio.Lock()
                queue: asyncio.Queue = asyncio.Queue()

                async def hurricane_capture() -> None:
                    # Own tab, started now: warm NOAA tiles while the section is still computing,
                    # then capture as soon as its data lands.
                    prefetch = asyncio.create_task(_prefetch_hurricane_area(geojson))
                    while "hurricanes" not in results and not done_event.is_set():
                        await asyncio.sleep(0.5)
                    await prefetch
                    if "hurricanes" not in results:
                        return
                    await _capture_target_with_page(
                        hurricane_page, geojson, results, "hurricanes", None, token, style_url,
                        project_id, job_id, screenshots, stats, in_flight, key_lock,
                    )

                hurricane_task = asyncio.create_task(hurricane_capture()) if with_hurricanes else None

                workers = [
                    asyncio.create_task(
                        _make_parallel_capture_worker(
                            pages[i],
                            i,
                            geojson=geojson,
                            results=results,
                            token=token,
                            style_url=style_url,
                            project_id=project_id,
                            job_id=job_id,
                            screenshots=screenshots,
                            stats=stats,
                            in_flight=in_flight,
                            key_lock=key_lock,
                            queue=queue,
                        )()
                    )
                    for i in range(len(pages))
                ]

                while True:
                    if done_event.is_set() and ready_queue.empty():
                        break
                    try:
                        section_id = await asyncio.wait_for(ready_queue.get(), timeout=0.75)
                    except asyncio.TimeoutError:
                        continue
                    try:
                        for target in _targets_for_section(results, section_id, project_types):
                            if target[0] != "hurricanes":
                                await queue.put(target)
                    except Exception as e:
                        stats["failed"] = stats.get("failed", 0) + 1
                        logger.warning(
                            f"[SS capture] Streaming capture failed for section {section_id}: {e}",
                            exc_info=True,
                        )
                    finally:
                        ready_queue.task_done()

                for section_id in list(results.keys()):
                    for target in _targets_for_section(results, section_id, project_types):
                        if target[0] != "hurricanes":
                            await queue.put(target)

                await queue.join()
                for _ in workers:
                    await queue.put(None)
                await asyncio.gather(*workers)
                try:
                    if hurricane_task:
                        await hurricane_task
                except Exception as e:
                    stats["failed"] = stats.get("failed", 0) + 1
                    logger.warning(f"[SS hurricane] dedicated capture failed: {e}", exc_info=True)
            finally:
                await context.close()
        finally:
            await browser.close()

    logger.info(
        f"[SS capture] Streaming done project_id={project_id} captured={stats.get('captured', 0)} "
        f"failed={stats.get('failed', 0)} total={len(screenshots)}"
    )
    return screenshots


def capture_screenshots_for_report(
    geojson: Dict[str, Any],
    results: Dict[str, Any],
    project_id: str,
    job_id: str,
    project_types: Optional[List[str]] = None,
) -> Dict[str, str]:
    """Sync wrapper for use outside asyncio."""
    import asyncio
    return asyncio.run(
        capture_screenshots_for_report_async(geojson, results, project_id, job_id, project_types)
    )
