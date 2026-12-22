import {
  captureMapScreenshot,
  type ZoneScreenshotResult,
} from './mapScreenshotManager';
import { BESS_DISTRIBUTION_LEGEND_ID } from './bessDistributionUtils';

const BESS_RENDER_LAYER_IDS = [
  'infra-bess-distribution-1mi-line',
  'infra-bess-distribution-1mi-outline',
  'infra-bess-distribution-1mi-fill',
];

/** Legend swatch is only ~15px wide; real BESS strokes cover far more pixels. */
export const MIN_BESS_PURPLE_PIXELS = 180;

/** Service-territory fill (#FF0000 @ 40%) covers large areas in bad captures. */
export const MIN_TERRITORY_RED_WASH_PIXELS = 4000;

/** Count BESS geometries currently painted on the report map. */
export function countRenderedBessFeatures(map: {
  getLayer?: (id: string) => unknown;
  queryRenderedFeatures?: (opts: { layers: string[] }) => unknown[];
} | null): number {
  if (!map?.queryRenderedFeatures || !map.getLayer) return 0;
  const layers = BESS_RENDER_LAYER_IDS.filter((id) => {
    try {
      return !!map.getLayer?.(id);
    } catch {
      return false;
    }
  });
  if (!layers.length) return 0;
  try {
    return map.queryRenderedFeatures({ layers }).length;
  } catch {
    return 0;
  }
}

/** Wait until the selected BESS features are actually painted. */
export function waitForRenderedBessFeatures(
  map: {
    getLayer?: (id: string) => unknown;
    queryRenderedFeatures?: (opts: { layers: string[] }) => unknown[];
    once?: (event: string, cb: () => void) => void;
  } | null,
  timeoutMs = 8000,
): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      if (countRenderedBessFeatures(map) > 0) {
        resolve(true);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        resolve(false);
        return;
      }
      window.setTimeout(check, 200);
    };
    try {
      map?.once?.('idle', check);
    } catch {
      // idle is optional; polling still covers the wait
    }
    check();
  });
}

/** True when a captured image contains the BESS purple stroke. */
export function imageDataHasBessPurple(
  data: Uint8ClampedArray | number[],
  minPixels = MIN_BESS_PURPLE_PIXELS,
): boolean {
  let purple = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    // #7C3AED and nearby JPEG shades.
    if (r >= 70 && r <= 190 && g <= 130 && b >= 140 && b > r && b > g + 30) {
      purple += 1;
      if (purple >= minPixels) return true;
    }
  }
  return false;
}

export function imageDataHasTerritoryRedWash(
  data: Uint8ClampedArray | number[],
  minPixels = MIN_TERRITORY_RED_WASH_PIXELS,
): boolean {
  let red = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (r >= 170 && g <= 110 && b <= 110 && r > g + 40) {
      red += 1;
      if (red >= minPixels) return true;
    }
  }
  return false;
}

/** Read the Mapbox canvas before the legend is composited onto the still image. */
export function mapCanvasHasBessPurple(map: {
  getCanvas?: () => { width: number; height: number } | null;
} | null): boolean {
  if (!map?.getCanvas || typeof document === 'undefined') return false;
  const canvas = map.getCanvas();
  if (!canvas?.width || !canvas?.height) return false;
  const scratch = document.createElement('canvas');
  scratch.width = canvas.width;
  scratch.height = canvas.height;
  const ctx = scratch.getContext('2d');
  if (!ctx) return false;
  ctx.drawImage(canvas as CanvasImageSource, 0, 0);
  return imageDataHasBessPurple(ctx.getImageData(0, 0, scratch.width, scratch.height).data);
}

export function imageHasBessPurple(dataUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!dataUrl || typeof Image === 'undefined') {
      resolve(false);
      return;
    }
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx || canvas.width === 0 || canvas.height === 0) {
          resolve(false);
          return;
        }
        ctx.drawImage(img, 0, 0);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const hasPurple = imageDataHasBessPurple(pixels);
        const hasRedWash = imageDataHasTerritoryRedWash(pixels);
        resolve(hasPurple && !hasRedWash);
      } catch {
        resolve(false);
      }
    };
    img.onerror = () => resolve(false);
    img.src = dataUrl;
  });
}

/** Job screenshots must show BESS purple and must not include service-territory red fill. */
export function isAcceptableBessMapScreenshot(dataUrl: string): Promise<boolean> {
  return imageHasBessPurple(dataUrl);
}

function screenshotDataUrl(
  screenshotDataUrl: string | string[] | ZoneScreenshotResult | undefined,
): string | null {
  if (!screenshotDataUrl) return null;
  if (typeof screenshotDataUrl === 'string') return screenshotDataUrl;
  if (typeof screenshotDataUrl === 'object' && 'success' in screenshotDataUrl) {
    return typeof screenshotDataUrl.data === 'string' ? screenshotDataUrl.data : null;
  }
  return null;
}

/**
 * Capture the report map only after BESS features are painted, and keep the
 * image only when those purple features are actually in the pixels.
 */
export async function captureVerifiedBessMapScreenshot(
  map: {
    getLayer?: (id: string) => unknown;
    queryRenderedFeatures?: (opts: { layers: string[] }) => unknown[];
    once?: (event: string, cb: () => void) => void;
    getCanvas?: () => { width: number; height: number } | null;
  },
  aoiFeatures: unknown[],
  attempts = 4,
): Promise<string | null> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const rendered = await waitForRenderedBessFeatures(map, 6000);
    if (!rendered) continue;
    try {
      if (map.getCanvas && !mapCanvasHasBessPurple(map)) continue;
    } catch {
      // The captured-image check below still rejects a still without BESS strokes.
    }

    const dataUrl = await new Promise<string | null>((resolve) => {
      captureMapScreenshot(
        { current: map },
        aoiFeatures,
        BESS_DISTRIBUTION_LEGEND_ID,
        false,
        undefined,
        (result) => resolve(screenshotDataUrl(result)),
      );
    });
    if (dataUrl && (await imageHasBessPurple(dataUrl))) {
      return dataUrl;
    }
  }
  return null;
}
