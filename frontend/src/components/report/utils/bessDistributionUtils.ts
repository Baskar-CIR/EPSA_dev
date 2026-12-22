import type { Feature, FeatureCollection } from 'geojson';

export type BessDistributionCategory = 'charging' | 'discharging';

/** Electrical API chunk may omit GeoJSON `type` / full Feature shape. */
export type BessDistribution1MiLike =
  | FeatureCollection
  | { features?: Array<Record<string, unknown>> };

export function normalizeBessDistributionFc(
  fc?: BessDistribution1MiLike,
): FeatureCollection | undefined {
  if (!fc) return undefined;
  if ('type' in fc && fc.type === 'FeatureCollection') {
    return fc;
  }
  if ('features' in fc && Array.isArray(fc.features)) {
    return { type: 'FeatureCollection', features: fc.features as Feature[] };
  }
  return undefined;
}

/** Option B: single Electrical tab for all BESS distribution within 1 mi. */
export const BESS_DISTRIBUTION_TAB_ID = 'distribution-bess' as const;

/** @deprecated Legacy split tabs — kept for screenshot / layer cleanup fallbacks. */
export const BESS_DISTRIBUTION_TAB_IDS = {
  all: BESS_DISTRIBUTION_TAB_ID,
  charging: 'distribution-bess-charging',
  discharging: 'distribution-bess-discharging',
} as const;

export const BESS_DISTRIBUTION_LEGEND_ID = 'electrical-distribution-bess' as const;

/** Keys that may carry a BESS map still (job capture or client recapture). */
export const BESS_DISTRIBUTION_SCREENSHOT_KEYS = [
  BESS_DISTRIBUTION_TAB_ID,
  BESS_DISTRIBUTION_TAB_IDS.charging,
  BESS_DISTRIBUTION_TAB_IDS.discharging,
  'electrical-distribution-bess',
  'electrical-distribution-bess-charging',
  'electrical-distribution-bess-discharging',
] as const;

/** Hide stale job BESS map images (e.g. service-territory red wash) until verified. */
export function electricalScreenshotsForBessPanel(
  screenshots: Record<string, string>,
  verifiedBessUrl?: string | null,
): Record<string, string> {
  const next = { ...screenshots };
  for (const key of BESS_DISTRIBUTION_SCREENSHOT_KEYS) {
    delete next[key];
  }
  if (verifiedBessUrl) {
    for (const key of BESS_DISTRIBUTION_SCREENSHOT_KEYS) {
      next[key] = verifiedBessUrl;
    }
  }
  return next;
}

/** @deprecated Prefer BESS_DISTRIBUTION_LEGEND_ID. */
export const BESS_DISTRIBUTION_LEGEND_IDS = {
  all: BESS_DISTRIBUTION_LEGEND_ID,
  charging: 'electrical-distribution-bess-charging',
  discharging: 'electrical-distribution-bess-discharging',
} as const;

/** Single map/report stroke + fill color for all BESS distribution geometries. */
export const BESS_DISTRIBUTION_LINE_COLOR = '#7C3AED';

/** Soft fill opacity for polygon / multipolygon BESS areas (matches SLD). */
export const BESS_DISTRIBUTION_FILL_OPACITY = 0.28;

/** @deprecated Prefer BESS_DISTRIBUTION_LINE_COLOR. */
export const BESS_DISTRIBUTION_LINE_COLORS = {
  charging: BESS_DISTRIBUTION_LINE_COLOR,
  discharging: BESS_DISTRIBUTION_LINE_COLOR,
} as const;

/** Resolve charging vs discharging from flattened properties or legacy raw fields. */
export function bessFeatureCategory(props: Record<string, unknown> | null | undefined): string {
  if (!props) return '';
  const direct =
    props.category ?? props.Category ?? props.CATEGORY ?? props.bess_category;
  if (direct != null && String(direct).trim() !== '') {
    const lower = String(direct).toLowerCase();
    if (lower.includes('discharg')) return 'discharging';
    if (lower.includes('charg')) return 'charging';
    return lower;
  }
  const sub = String(props.sub_category ?? props.subCategory ?? '').toLowerCase();
  if (sub.includes('discharg')) return 'discharging';
  if (sub.includes('charg')) return 'charging';
  return '';
}

export function filterBessDistributionByCategory(
  fc: BessDistribution1MiLike | undefined,
  category: BessDistributionCategory,
): FeatureCollection {
  const normalized = normalizeBessDistributionFc(fc);
  const want = category.toLowerCase();
  const features = (normalized?.features ?? []).filter((f) => {
    const props = f.properties as Record<string, unknown> | null;
    return bessFeatureCategory(props) === want;
  });
  return { type: 'FeatureCollection', features };
}

export function countBessDistributionByCategory(
  fc: BessDistribution1MiLike | undefined,
  category: BessDistributionCategory,
): number {
  return filterBessDistributionByCategory(fc, category).features.length;
}

/** All BESS distribution features within the payload (any category / uncategorized). */
export function allBessDistributionFeatures(
  fc?: BessDistribution1MiLike,
): Feature[] {
  return normalizeBessDistributionFc(fc)?.features ?? [];
}

export function countBessDistributionAll(fc?: BessDistribution1MiLike): number {
  return allBessDistributionFeatures(fc).length;
}

/** Joined lines from the report query carry how many pieces were merged. */
export function isJoinedBessLine(feature: Feature | null | undefined): boolean {
  const count = (feature?.properties as Record<string, unknown> | null)?.segment_count;
  return count !== null && count !== undefined && String(count).trim() !== '';
}

export function isJoinedBessLineSet(features: readonly Feature[]): boolean {
  return features.some((feature) => isJoinedBessLine(feature));
}

export const BESS_TABLE_LINE_LIMIT = 25;

export type BessLineTotals = {
  joined: boolean;
  segmentCount: number;
  lineCount: number;
  chargingSegments: number;
  dischargingSegments: number;
  otherSegments: number;
  chargingLines: number;
  dischargingLines: number;
  otherLines: number;
};

const storedCount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/**
 * Totals for the summary sentence and category headings. Bounded report payloads store only the
 * shown lines and record full-set totals on the collection; older reports carry every line, so
 * fall back to counting the features.
 */
export function bessLineTotalsForCollection(
  fc: BessDistribution1MiLike | undefined,
  features: readonly Feature[],
): BessLineTotals {
  const computed = bessLineTotals(features);
  const stored = (fc ?? {}) as Record<string, unknown>;
  const segmentCount = storedCount(stored.segment_count);
  const lineCount = storedCount(stored.line_count);
  if (segmentCount === null || lineCount === null) return computed;
  const pick = (key: string, fallback: number) => storedCount(stored[key]) ?? fallback;
  return {
    joined: typeof stored.joined === 'boolean' ? stored.joined : computed.joined,
    segmentCount,
    lineCount,
    chargingSegments: pick('charging_segments', computed.chargingSegments),
    dischargingSegments: pick('discharging_segments', computed.dischargingSegments),
    otherSegments: pick('other_segments', computed.otherSegments),
    chargingLines: pick('charging_lines', computed.chargingLines),
    dischargingLines: pick('discharging_lines', computed.dischargingLines),
    otherLines: pick('other_lines', computed.otherLines),
  };
}

/** Joined lines that qualify for the table, across the full set when the payload is bounded. */
export function bessTableLineCount(
  fc: BessDistribution1MiLike | undefined,
  fallback: number,
): number {
  return storedCount(((fc ?? {}) as Record<string, unknown>).table_line_count) ?? fallback;
}

/** Per-category line counts for table headings ("shown of N"), from stored totals when present. */
export function bessCategoryLineTotal(
  fc: BessDistribution1MiLike | undefined,
  bucket: 'charging' | 'discharging' | 'other',
  joined: boolean,
  fallback: number,
): number {
  const stored = (fc ?? {}) as Record<string, unknown>;
  const key = joined ? `${bucket}_table_lines` : `${bucket}_lines`;
  return storedCount(stored[key]) ?? fallback;
}

/** Segment totals for the sentence, and line totals for the map and table. */
export function bessLineTotals(features: readonly Feature[]): BessLineTotals {
  const joined = isJoinedBessLineSet(features);
  const totals: BessLineTotals = {
    joined,
    segmentCount: 0,
    lineCount: features.length,
    chargingSegments: 0,
    dischargingSegments: 0,
    otherSegments: 0,
    chargingLines: 0,
    dischargingLines: 0,
    otherLines: 0,
  };
  for (const feature of features) {
    const props = (feature.properties || {}) as Record<string, unknown>;
    const pieces = joined ? Number(props.segment_count) || 1 : 1;
    const category = bessFeatureCategory(props);
    totals.segmentCount += pieces;
    if (category === 'charging') {
      totals.chargingSegments += pieces;
      totals.chargingLines += 1;
    } else if (category === 'discharging') {
      totals.dischargingSegments += pieces;
      totals.dischargingLines += 1;
    } else {
      totals.otherSegments += pieces;
      totals.otherLines += 1;
    }
  }
  return totals;
}

/** Primary + legacy screenshot keys for the unified BESS tab. */
export function bessScreenshotForUnifiedTab(
  screenshots: Record<string, string>,
): string | undefined {
  return (
    screenshots[BESS_DISTRIBUTION_TAB_ID] ||
    screenshots[BESS_DISTRIBUTION_TAB_IDS.charging] ||
    screenshots[BESS_DISTRIBUTION_TAB_IDS.discharging] ||
    screenshots['electrical-distribution-bess'] ||
    screenshots['electrical-distribution-bess-charging'] ||
    screenshots['electrical-distribution-bess-discharging']
  );
}

/** @deprecated Use bessScreenshotForUnifiedTab. */
export function legacyBessDistributionScreenshotKey(): string {
  return BESS_DISTRIBUTION_TAB_ID;
}

/** @deprecated Use bessScreenshotForUnifiedTab. */
export function bessScreenshotForTab(
  screenshots: Record<string, string>,
  tabId: string,
  _category?: BessDistributionCategory,
): string | undefined {
  return screenshots[tabId] || bessScreenshotForUnifiedTab(screenshots);
}

export function isBessDistributionReportTabId(tabId: string | undefined | null): boolean {
  if (!tabId) return false;
  return (
    tabId === BESS_DISTRIBUTION_TAB_ID ||
    tabId === BESS_DISTRIBUTION_TAB_IDS.charging ||
    tabId === BESS_DISTRIBUTION_TAB_IDS.discharging
  );
}
