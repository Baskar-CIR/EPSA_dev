import type { Feature } from 'geojson';

import {
  ELECTRICAL_DISTRIBUTION_DISPLAY_LIMIT,
  distanceFromEdgeFromProps,
} from './electricalDistributionDisplayLimit';
import {
  BESS_DISTRIBUTION_REPORT_FIELDS,
  BESS_DISTRIBUTION_STICKY_FIELDS,
  isBessReportColumnKey,
} from './bessDistributionReportFields';
import { bessFeatureCategory } from './bessDistributionUtils';
import { hasDisplayableFieldValue } from './partitionConstantVaryingFields';

/**
 * BESS-only display selection (tables + report map overlays).
 * Solar distribution keeps nearest-by-distance via limitFeaturesForDisplay.
 *
 * Policy (category-wise, all owner_name / utilities):
 * 1. Pool = all features already clipped to the 1-mile AOI buffer.
 * 2. Split by charging / discharging / other (uncategorized).
 * 3. Within each bucket, score filled whitelist attributes; sort score desc, distance asc.
 *    (Hosting + voltage keys still boost richness when present — National Grid, O&R, etc. —
 *    but are NOT a hard eligibility gate, so Central Hudson / other owners still get tables.)
 * 4. Keep top N per category (default 100). Map highlights the union of those rows.
 */

/**
 * At least one of these must be meaningful for a segment to qualify.
 * Includes National Grid hosting fields plus Orange & Rockland / ComEd / generic capacity keys.
 */
export const BESS_HOSTING_CAPACITY_FIELDS = [
  // National Grid / common MW hosting
  'feeder_maximum_hosting_capacity_mw',
  'feeder_minimum_hosting_capacity_mw',
  'primary_hosting_capacity_mw',
  'feeder_queued_dg_mw',
  'substation_bank_peak_mw',
  'substation_bank_queued_dg_mw',
  'substation_bank_total_dg_mw',
  // Generic / solar-style
  'hosting_capacity_kw',
  'hosting_capacity_mw',
  // Orange & Rockland capacity / headroom-style fields
  'flicker',
  'over_voltage_kv',
  'charged_voltage_deviation',
  'discharged_voltage_deviation',
  'charged_regulator_deviation',
  'discharged_regulator_deviation',
  'maximum_energy_storage_charging_capacity_mw',
  'minimum_energy_storage_charging_capacity_mw',
  'maximum_energy_storage_discharging_capacity_mw',
  'minimum_energy_storage_discharging_capacity_mw',
  'maximum_energy_storage_charging_capacity_(mw)',
  'minimum_energy_storage_charging_capacity_(mw)',
  'maximum_energy_storage_discharging_capacity_(mw)',
  'minimum_energy_storage_discharging_capacity_(mw)',
  'thermal_capacity_mw',
  'thermal_capacity_(mw)',
  'discharged_thermal_capacity_mw',
  'discharged_thermal_capacity_(mw)',
  'distribution_feeder_rating_mw',
  'distribution_feeder_rating_(mw)',
  'substation_bank_rating_mva',
  'substation_bank_rating_(mva)',
  'substation_peak_load_mw',
  'substation_peak_load_(mw)',
  'total_firm_capacity_mw',
  // ComEd
  'feeder_queue_capacity',
  // Central Hudson / shared rating-style capacity
  'feeder_rating',
] as const;

/**
 * Voltage-style keys that boost attribute richness when present.
 * Includes National Grid, Orange & Rockland, and generic voltage keys.
 * Not a hard gate — see {@link limitBessFeaturesByCategoryForDisplay}.
 */
export const BESS_VOLTAGE_FIELDS = [
  'feeder_voltage_kv',
  'primary_voltage_kv',
  'voltage_kv',
  'circuit_voltage_kv',
  'local_voltage_kv',
] as const;

/**
 * Preferred attributes counted toward richness when present.
 * {@link countBessMeaningfulAttributes} also counts any other reportable keys
 * on the feature so all owner_name schemas rank fairly.
 */
export const BESS_ATTRIBUTE_SCORE_FIELDS: readonly string[] = Array.from(
  new Set<string>([...BESS_DISTRIBUTION_STICKY_FIELDS, ...BESS_DISTRIBUTION_REPORT_FIELDS]),
);

export type BessCategoryBucket = 'charging' | 'discharging' | 'other';

export type BessCategoryLimitedGroup<T extends Feature = Feature> = {
  bucket: BessCategoryBucket;
  totalInBuffer: number;
  eligibleCount: number;
  displayFeatures: T[];
};

export type BessCategoryLimitedResult<T extends Feature = Feature> = {
  totalCount: number;
  eligibleCount: number;
  /** Union of category selections — use for map / screenshot highlight. */
  displayFeatures: T[];
  groups: BessCategoryLimitedGroup<T>[];
  isTruncated: boolean;
};

/**
 * Flatten feature properties for eligibility/scoring.
 * Merges one level of nested plain objects (and stringified `raw` JSON) so
 * utility-specific keys like Orange & Rockland `voltage_kv` are visible even
 * when still nested under `raw` on some payloads.
 */
export function propsFromFeature(
  feature: Feature | null | undefined,
): Record<string, unknown> {
  const props = (feature?.properties || {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...props };

  const mergeObject = (obj: Record<string, unknown>) => {
    Object.entries(obj).forEach(([key, value]) => {
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        Object.entries(value as Record<string, unknown>).forEach(([nestedKey, nestedValue]) => {
          if (nestedValue !== null && typeof nestedValue === 'object') return;
          if (!(nestedKey in out)) out[nestedKey] = nestedValue;
        });
        return;
      }
      if (!(key in out)) out[key] = value;
    });
  };

  try {
    const raw = props.raw;
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        mergeObject(parsed);
      }
    } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      mergeObject(raw as Record<string, unknown>);
    }
  } catch {
    /* ignore bad raw JSON */
  }

  // Also flatten any other nested plain objects already merged onto properties.
  Object.entries(props).forEach(([key, value]) => {
    if (key === 'raw') return;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      Object.entries(value as Record<string, unknown>).forEach(([nestedKey, nestedValue]) => {
        if (nestedValue !== null && typeof nestedValue === 'object') return;
        if (!(nestedKey in out)) out[nestedKey] = nestedValue;
      });
    }
  });

  return out;
}

function lookupProp(
  props: Record<string, unknown>,
  key: string,
): unknown {
  if (key in props) return props[key];
  const lower = key.toLowerCase();
  const match = Object.keys(props).find((k) => k.toLowerCase() === lower);
  return match ? props[match] : undefined;
}

export function hasMeaningfulBessField(
  props: Record<string, unknown> | null | undefined,
  keys: readonly string[],
): boolean {
  if (!props) return false;
  return keys.some((key) => hasDisplayableFieldValue(lookupProp(props, key)));
}

/**
 * True when a segment has the classic hosting + voltage pair (NG / O&R / ComEd).
 * Used for scoring preference / tests only — not a hard display filter.
 */
export function hasBessMandatoryHostingAndVoltage(
  props: Record<string, unknown> | null | undefined,
): boolean {
  return (
    hasMeaningfulBessField(props, BESS_HOSTING_CAPACITY_FIELDS) &&
    hasMeaningfulBessField(props, BESS_VOLTAGE_FIELDS)
  );
}

/**
 * Owner-agnostic eligibility: any segment with at least one meaningful scored
 * attribute can appear in tables/map (top-N by richness still applies).
 */
export function isBessEligibleForDisplay(
  props: Record<string, unknown> | null | undefined,
): boolean {
  return countBessMeaningfulAttributes(props) > 0;
}

/**
 * Count meaningful attributes for richness ranking (all owners).
 * Preferred keys first, then any other reportable property on the feature.
 */
export function countBessMeaningfulAttributes(
  props: Record<string, unknown> | null | undefined,
): number {
  if (!props) return 0;
  const counted = new Set<string>();
  let count = 0;
  for (const key of BESS_ATTRIBUTE_SCORE_FIELDS) {
    if (hasDisplayableFieldValue(lookupProp(props, key))) {
      counted.add(key.toLowerCase());
      count += 1;
    }
  }
  for (const key of Object.keys(props)) {
    if (!isBessReportColumnKey(key)) continue;
    if (counted.has(key.toLowerCase())) continue;
    if (hasDisplayableFieldValue(props[key])) {
      counted.add(key.toLowerCase());
      count += 1;
    }
  }
  return count;
}

export function resolveBessDisplayBucket(
  feature: Feature | null | undefined,
): BessCategoryBucket {
  const cat = bessFeatureCategory(propsFromFeature(feature));
  if (cat === 'charging') return 'charging';
  if (cat === 'discharging') return 'discharging';
  return 'other';
}

export function sortBessFeaturesByAttributeRichness<T extends Feature>(features: T[]): T[] {
  return [...features].sort((a, b) => {
    const pa = propsFromFeature(a);
    const pb = propsFromFeature(b);
    const scoreDiff = countBessMeaningfulAttributes(pb) - countBessMeaningfulAttributes(pa);
    if (scoreDiff !== 0) return scoreDiff;
    return distanceFromEdgeFromProps(pa) - distanceFromEdgeFromProps(pb);
  });
}

function limitBucketFeatures<T extends Feature>(
  features: T[],
  limit: number,
): T[] {
  const eligible = features.filter((f) =>
    isBessEligibleForDisplay(propsFromFeature(f)),
  );
  return sortBessFeaturesByAttributeRichness(eligible).slice(0, limit);
}

/**
 * Category-wise BESS selection for every owner_name: up to `limit` charging +
 * discharging + other. No hard hosting/voltage gate (Central Hudson and other
 * utilities still populate tables). Map / screenshot use `displayFeatures`.
 */
export function limitBessFeaturesByCategoryForDisplay<T extends Feature>(
  features: T[],
  limit: number = ELECTRICAL_DISTRIBUTION_DISPLAY_LIMIT,
): BessCategoryLimitedResult<T> {
  const valid = features.filter((f) => f != null);
  const totalCount = valid.length;

  const buckets: Record<BessCategoryBucket, T[]> = {
    charging: [],
    discharging: [],
    other: [],
  };
  valid.forEach((f) => {
    buckets[resolveBessDisplayBucket(f)].push(f);
  });

  const order: BessCategoryBucket[] = ['charging', 'discharging', 'other'];
  const groups: BessCategoryLimitedGroup<T>[] = order.map((bucket) => {
    const pool = buckets[bucket];
    const eligible = pool.filter((f) =>
      isBessEligibleForDisplay(propsFromFeature(f)),
    );
    return {
      bucket,
      totalInBuffer: pool.length,
      eligibleCount: eligible.length,
      displayFeatures: limitBucketFeatures(pool, limit),
    };
  });

  const displayFeatures = groups.flatMap((g) => g.displayFeatures);
  const eligibleCount = groups.reduce((sum, g) => sum + g.eligibleCount, 0);
  const isTruncated = groups.some(
    (g) => g.totalInBuffer > g.displayFeatures.length,
  );

  return {
    totalCount,
    eligibleCount,
    displayFeatures,
    groups,
    isTruncated,
  };
}

/** @deprecated Prefer limitBessFeaturesByCategoryForDisplay for category-wise reports. */
export function limitBessFeaturesForDisplay<T extends Feature>(
  features: T[],
  limit: number = ELECTRICAL_DISTRIBUTION_DISPLAY_LIMIT,
): {
  totalCount: number;
  eligibleCount: number;
  displayFeatures: T[];
  isTruncated: boolean;
} {
  const byCategory = limitBessFeaturesByCategoryForDisplay(features, limit);
  return {
    totalCount: byCategory.totalCount,
    eligibleCount: byCategory.eligibleCount,
    displayFeatures: byCategory.displayFeatures,
    isTruncated: byCategory.isTruncated,
  };
}

export function bessTableTruncationNote(
  totalCount: number,
  displayCount: number,
  limit: number = ELECTRICAL_DISTRIBUTION_DISPLAY_LIMIT,
): string | null {
  if (totalCount <= 0) return null;
  if (totalCount <= displayCount && displayCount <= limit) return null;
  return (
    `Showing up to ${limit} most attribute-complete facilities per category ` +
    `(charging / discharging / other) ` +
    `(${totalCount.toLocaleString()} identified within 1 mile; ${displayCount.toLocaleString()} shown on map and tables).`
  );
}

export function bessCategorySectionNote(
  group: BessCategoryLimitedGroup,
  limit: number = ELECTRICAL_DISTRIBUTION_DISPLAY_LIMIT,
): string | null {
  if (group.totalInBuffer <= 0) return null;
  if (group.totalInBuffer <= group.displayFeatures.length) return null;
  const label =
    group.bucket === 'charging'
      ? 'charging'
      : group.bucket === 'discharging'
        ? 'discharging'
        : 'uncategorized';
  return (
    `Showing ${group.displayFeatures.length} of ${group.totalInBuffer.toLocaleString()} ` +
    `${label} facilities (top ${limit} by data completeness).`
  );
}
