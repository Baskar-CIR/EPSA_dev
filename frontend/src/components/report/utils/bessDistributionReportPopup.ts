/**
 * Report-map BESS hover popup: same curated attributes + labels as the
 * BESS Distribution layer tables (not the main-map GetFeatureInfo popup).
 */

import type { Feature } from 'geojson';
import {
  buildBessDistributionTableColumns,
  formatBessAttributeLabel,
} from './bessDistributionReportFields';
import {
  propsFromFeature,
  type BessCategoryBucket,
} from './bessDistributionDisplayLimit';
import { bessFeatureCategory } from './bessDistributionUtils';
import { hasDisplayableFieldValue } from './partitionConstantVaryingFields';

export type BessReportPopupField = { label: string; value: string };

export type BessReportPopupBlock = {
  /** Optional sub-heading (e.g. sub_category or circuit id) when multiple segments share a category. */
  heading?: string;
  fields: BessReportPopupField[];
};

export type BessReportPopupSection = {
  categoryTitle: string;
  blocks: BessReportPopupBlock[];
};

const CATEGORY_TITLE: Record<BessCategoryBucket, string> = {
  charging: 'Charging',
  discharging: 'Discharging',
  other: 'Other / Uncategorized',
};

const CATEGORY_ORDER: BessCategoryBucket[] = ['charging', 'discharging', 'other'];

function resolveBucket(props: Record<string, unknown>): BessCategoryBucket {
  const cat = bessFeatureCategory(props);
  if (cat === 'charging') return 'charging';
  if (cat === 'discharging') return 'discharging';
  return 'other';
}

function formatPopupValue(value: unknown): string {
  if (!hasDisplayableFieldValue(value)) return '-';
  if (typeof value === 'number') {
    if (Number.isInteger(value)) return value.toString();
    return value.toFixed(2);
  }
  const text = String(value);
  if (/^https?:\/\//i.test(text)) {
    return `<a href="${text}" target="_blank" rel="noopener">${text}</a>`;
  }
  return text;
}

function fieldsFromProps(props: Record<string, unknown>): BessReportPopupField[] {
  const availableKeys = new Set<string>();
  Object.keys(props).forEach((key) => {
    if (key === 'raw') return;
    if (hasDisplayableFieldValue(props[key])) availableKeys.add(key);
  });

  const columns = buildBessDistributionTableColumns(availableKeys, [props]);
  return columns.map((key) => ({
    label: formatBessAttributeLabel(key),
    value: formatPopupValue(props[key]),
  }));
}

function blockHeading(props: Record<string, unknown>): string | undefined {
  const sub = props.sub_category;
  if (hasDisplayableFieldValue(sub)) return formatBessAttributeLabel('sub_category') + `: ${String(sub)}`;
  const circuit = props.circuit_id;
  if (hasDisplayableFieldValue(circuit)) return `Circuit Id: ${String(circuit)}`;
  return undefined;
}

function signature(fields: BessReportPopupField[]): string {
  return fields.map((f) => `${f.label}=${f.value}`).join('|');
}

/**
 * Build category-wise popup sections from overlapping report-map BESS features.
 * Only whitelist attributes appear, with the same labels as the layer tables.
 */
export function buildBessReportMapPopupSections(
  features: Array<{ properties?: Record<string, unknown> | null } | Feature | null | undefined>,
): BessReportPopupSection[] {
  type Acc = { blocks: BessReportPopupBlock[]; seen: Set<string> };
  const buckets: Record<BessCategoryBucket, Acc> = {
    charging: { blocks: [], seen: new Set() },
    discharging: { blocks: [], seen: new Set() },
    other: { blocks: [], seen: new Set() },
  };

  features.forEach((f) => {
    if (!f) return;
    const props = propsFromFeature(f as Feature);
    const bucket = resolveBucket(props);
    const fields = fieldsFromProps(props);
    if (!fields.length) return;

    const sig = signature(fields);
    const acc = buckets[bucket];
    if (acc.seen.has(sig)) return;
    acc.seen.add(sig);
    acc.blocks.push({
      heading: blockHeading(props),
      fields,
    });
  });

  return CATEGORY_ORDER.filter((b) => buckets[b].blocks.length > 0).map((bucket) => {
    const blocks = buckets[bucket].blocks;
    // Single block in a category: no sub-heading needed (fields already include sub_category).
    if (blocks.length === 1) {
      return {
        categoryTitle: CATEGORY_TITLE[bucket],
        blocks: [{ fields: blocks[0].fields }],
      };
    }
    return {
      categoryTitle: CATEGORY_TITLE[bucket],
      blocks,
    };
  });
}
