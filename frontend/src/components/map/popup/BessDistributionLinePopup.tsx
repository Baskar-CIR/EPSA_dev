import { GroupedProperties } from '../BasePopup';
import { escapeHtml, removeEmptyGroups, safeHttpUrl } from '../popupUtils';

const toTitle = (k: string) =>
  k
    .replace(/[_\s]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());

/** Uppercase known engineering units inside parentheses, e.g. (Mw) → (MW). */
const PARENT_UNIT: Record<string, string> = {
  mw: 'MW',
  kw: 'KW',
  kvll: 'KVLL',
  mva: 'MVA',
};

const normalizeParentheticalUnits = (label: string): string =>
  label.replace(/\(([^)]+)\)/g, (_match, inner: string) => {
    const canon = PARENT_UNIT[inner.trim().toLowerCase()];
    return canon ? `(${canon})` : `(${inner.trim()})`;
  });

const RAW_KEY_UNIT_SUFFIXES: Array<{ re: RegExp; unit: string }> = [
  { re: /_kvll$/i, unit: '(KVLL)' },
  { re: /_mva$/i, unit: '(MVA)' },
  { re: /_mw$/i, unit: '(MW)' },
  { re: /_kw$/i, unit: '(KW)' },
];

/** Human label for a raw JSON key: title case + normalized unit suffixes. */
export const labelFromRawKey = (key: string): string => {
  for (const { re, unit } of RAW_KEY_UNIT_SUFFIXES) {
    if (re.test(key)) {
      const base = key.replace(re, '');
      return normalizeParentheticalUnits(`${toTitle(base)} ${unit}`);
    }
  }
  return normalizeParentheticalUnits(toTitle(key));
};

const val = (v: unknown) => (v === null || v === undefined || v === '' ? '-' : v);

/** Format as MM/DD/YYYY for stable display and parsing. */
const fmtDateMdY = (d: Date): string => {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const yyyy = String(d.getFullYear());
  return `${mm}/${dd}/${yyyy}`;
};

const fmtDate = (v: unknown) => {
  const raw = typeof v === 'string' ? v.trim() : v;
  if (raw === undefined || raw === null || raw === '') return '-';

  if (typeof raw === 'number') {
    const ms = raw > 1e12 ? raw : raw * 1000;
    return fmtDateMdY(new Date(ms));
  }
  if (typeof raw === 'string' && /^\d{10,13}$/.test(raw)) {
    const n = parseInt(raw, 10);
    const ms = raw.length >= 13 ? n : n * 1000;
    return fmtDateMdY(new Date(ms));
  }

  // Already MM/DD/YYYY or M/D/YYYY — normalize to MM/DD/YYYY when valid.
  if (typeof raw === 'string') {
    const m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) {
      const month = parseInt(m[1], 10);
      const day = parseInt(m[2], 10);
      const year = parseInt(m[3], 10);
      const d = new Date(year, month - 1, day);
      if (
        !Number.isNaN(d.getTime()) &&
        d.getFullYear() === year &&
        d.getMonth() === month - 1 &&
        d.getDate() === day
      ) {
        return fmtDateMdY(d);
      }
    }
  }

  const parsed = Date.parse(String(raw));
  if (!Number.isNaN(parsed)) {
    return fmtDateMdY(new Date(parsed));
  }
  return val(raw);
};

/** Parse MM/DD/YYYY (or M/D/YYYY) display dates to epoch ms; null if unparseable. */
export const parseMdYToMs = (s: string): number | null => {
  const trimmed = String(s || '').trim();
  const m = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const month = parseInt(m[1], 10);
  const day = parseInt(m[2], 10);
  const year = parseInt(m[3], 10);
  const d = new Date(year, month - 1, day);
  if (
    Number.isNaN(d.getTime()) ||
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }
  return d.getTime();
};

const hasText = (v: unknown): v is string | number =>
  v !== null && v !== undefined && typeof v !== 'object' && String(v).trim() !== '';

/** Returns popup-ready HTML: every branch escapes feature data before it is inserted. */
const formatScalar = (label: string, value: unknown): string => {
  if (label.toLowerCase().includes('date')) {
    return escapeHtml(fmtDate(value));
  }
  if (typeof value === 'string') {
    const href = safeHttpUrl(value);
    if (href) {
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(value)}</a>`;
    }
  }
  return escapeHtml(val(value));
};

/** Escape labels for display; run after rename/hide overrides, which match on raw label text. */
const escapeLabels = (fields: Record<string, string>): Record<string, string> => {
  const out: Record<string, string> = {};
  Object.entries(fields).forEach(([label, value]) => {
    out[escapeHtml(label)] = value;
  });
  return out;
};

const parseRawFields = (properties: Record<string, unknown>): Record<string, unknown> => {
  try {
    const raw = properties.raw;
    if (typeof raw === 'string' && raw.trim().length) {
      return JSON.parse(raw) as Record<string, unknown>;
    }
    if (typeof raw === 'object' && raw !== null) {
      return raw as Record<string, unknown>;
    }
  } catch {
    /* ignore */
  }
  return {};
};

/** Popup label produced for feeder_dg_refresh_date */
const FEEDER_DG_REFRESH_DATE_LABEL = 'Feeder Dg Refresh Date';
/** Popup label produced for feeder_installed_dg_mw */
const FEEDER_INSTALLED_DG_MW_LABEL = 'Feeder Installed Dg (MW)';

const isFeederDgRefreshDateLabel = (label: string): boolean =>
  label.replace(/\s+/g, ' ').trim().toLowerCase() === FEEDER_DG_REFRESH_DATE_LABEL.toLowerCase();

const collectRawFields = (rawFields: Record<string, unknown>): Record<string, string> => {
  const fields: Record<string, string> = {};
  Object.entries(rawFields).forEach(([key, value]) => {
    if (value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value)) {
      Object.entries(value as Record<string, unknown>).forEach(([nestedKey, nestedValue]) => {
        if (nestedValue !== null && nestedValue !== undefined && typeof nestedValue === 'object') {
          return;
        }
        if (!hasText(nestedValue) && nestedValue !== 0) return;
        const label = labelFromRawKey(nestedKey);
        if (!(label in fields)) {
          fields[label] = formatScalar(label, nestedValue);
        }
      });
      return;
    }
    if (!hasText(value) && value !== 0) return;
    const label = labelFromRawKey(key);
    if (!(label in fields)) {
      fields[label] = formatScalar(label, value);
    }
  });
  return fields;
};

type BessLabelOverride = {
  rename: Record<string, string>;
  hide: string[];
};

/**
 * Display-only label overrides for National Grid + Charging by sub_category.
 * Keys/values are the auto title-cased labels from {@link labelFromRawKey}.
 */
const NATIONAL_GRID_CHARGING_LABEL_OVERRIDES: Record<string, BessLabelOverride> = {
  'feeder level': {
    rename: {
      'Feeder Voltage Kv': 'Feeder Voltage (kV)',
      'Feeder Dg Connected Since Refresh': 'Feeder Dg Connected Since Refresh (MW)',
      'Feeder Circuit Designation File': 'Feeder ID',
    },
    hide: [
      'Gridforce Feeder Url',
      'Gridforce Substation Url',
      'Master Circuit Designation File',
    ],
  },
  'primary level': {
    rename: {
      'Primary Id': 'Primary ID',
      'Feeder Rating': 'Feeder Rating (MW)',
      'Primary Voltage Kv': 'Primary Voltage (kV)',
      'Substation Bank Rating': 'Substation Bank Rating (MW)',
      'Feeder Circuit Designation File': 'Feeder ID',
    },
    hide: [
      'Gridforce Feeder Url',
      'Distance To Substation',
      'Master Circuit Designation File',
    ],
  },
  'substation level': {
    rename: {
      'Feeder Circuit Designation File': 'Feeder ID',
      'Substation Bank Dg Connected Since Refresh':
        'Substation Bank Dg Connected Since Refresh (MW)',
    },
    hide: ['Gridforce Substation Url', 'Master Circuit Designation File'],
  },
};

/**
 * Display-only label overrides for National Grid + Discharging by sub_category.
 */
const NATIONAL_GRID_DISCHARGING_LABEL_OVERRIDES: Record<string, BessLabelOverride> = {
  'feeder level': {
    rename: {
      'Feeder Voltage Kv': 'Feeder Voltage (kV)',
      'Feeder Circuit Designation File': 'Feeder ID',
    },
    hide: [
      'Gridforce Feeder Url',
      'Gridforce Substation Url',
      'Master Circuit Designation File',
    ],
  },
  'primary level': {
    rename: {
      'Primary Voltage Kv': 'Primary Voltage (kV)',
      'Feeder Rating': 'Feeder Rating (MW)',
    },
    hide: [
      'Gridforce Feeder Url',
      'Gridforce Substation Url',
      'Master Circuit Designation File',
      'Distance To Substation',
    ],
  },
  'substation level': {
    rename: {
      'Primary Voltage Kv': 'Primary Voltage (kV)',
      'Feeder Circuit Designation File': 'Feeder ID',
      'Substation Bank Dg Connected Since Refresh':
        'Substation Bank Dg Connected Since Refresh (MW)',
    },
    hide: [
      'Gridforce Feeder Url',
      'Gridforce Substation Url',
      'Master Circuit Designation File',
    ],
  },
};

const isSingleOwnerNamed = (owners: Set<string>, displayName: string): boolean =>
  owners.size === 1 && toTitle(Array.from(owners)[0]) === displayName;

const isNationalGridOwner = (owners: Set<string>): boolean =>
  isSingleOwnerNamed(owners, 'National Grid');

const isCentralHudsonOwner = (owners: Set<string>): boolean =>
  isSingleOwnerNamed(owners, 'Central Hudson');

const isOrangeAndRocklandOwner = (owners: Set<string>): boolean =>
  owners.size === 1 &&
  toTitle(Array.from(owners)[0]).toLowerCase() === 'orange and rockland';

const isComedOwner = (owners: Set<string>): boolean =>
  owners.size === 1 && toTitle(Array.from(owners)[0]).toLowerCase() === 'comed';

/** Display-only overrides for Central Hudson + Charging (all sub_categories). */
const CENTRAL_HUDSON_CHARGING_LABEL_OVERRIDE: BessLabelOverride = {
  rename: {
    'Section Id': 'Section ID',
  },
  hide: ['Shape Length', 'Object Id', 'Distance To Substation'],
};

/** Display-only overrides for Central Hudson + Discharging (all sub_categories). */
const CENTRAL_HUDSON_DISCHARGING_LABEL_OVERRIDE: BessLabelOverride = {
  rename: {
    'Section Id': 'Section ID',
  },
  hide: ['Subnameid', 'Object Id', 'Distance To Substation'],
};

/**
 * Display-only renames for Orange and Rockland Charging + Discharging.
 * Includes Charged/Discharged source labels so both categories map cleanly.
 */
const ORANGE_AND_ROCKLAND_LABEL_OVERRIDE: BessLabelOverride = {
  rename: {
    Flicker: 'Flicker (MW)',
    'Voltage Kv': 'Circuit Voltage (kV)',
    'Over Voltage Kv': 'Over Voltage (kV)',
    'Charged Voltage Deviation': 'Charged Voltage Deviation (MW)',
    'Discharged Voltage Deviation': 'Discharged Voltage Deviation (MW)',
    'Charged Regulator Deviation': 'Charged Regulator Deviation (MW)',
    'Discharged Regulator Deviation': 'Discharged Regulator Deviation (MW)',
  },
  hide: [],
};

/** Display-only overrides for ComEd Charging + Discharging (all sub_categories). */
const COMED_LABEL_OVERRIDE: BessLabelOverride = {
  rename: {
    'Buffer Distance': 'Buffer Distance (f)',
    'Feeder Queue Capacity': 'Feeder Queue Capacity (kW)',
  },
  hide: ['Objectid', 'Object Id'],
};

const applyFlatBessLabelOverride = (
  fields: Record<string, string>,
  override: BessLabelOverride,
): Record<string, string> => {
  const hide = new Set(override.hide.map((label) => label.toLowerCase()));
  const rename = new Map(
    Object.entries(override.rename).map(([from, to]) => [from.toLowerCase(), to]),
  );

  const out: Record<string, string> = {};
  Object.entries(fields).forEach(([label, value]) => {
    if (hide.has(label.toLowerCase())) return;
    const nextLabel = rename.get(label.toLowerCase()) ?? label;
    if (!(nextLabel in out)) {
      out[nextLabel] = value;
    }
  });
  return out;
};

const applyBessLabelOverrides = (
  fields: Record<string, string>,
  overrideMap: Record<string, BessLabelOverride>,
  subCategoryTitle: string,
): Record<string, string> => {
  const override = overrideMap[subCategoryTitle.trim().toLowerCase()];
  if (!override) return fields;
  return applyFlatBessLabelOverride(fields, override);
};

/** Rename / hide popup labels for National Grid Charging sub_category sections. */
export const applyNationalGridChargingLabelOverrides = (
  fields: Record<string, string>,
  subCategoryTitle: string,
): Record<string, string> =>
  applyBessLabelOverrides(fields, NATIONAL_GRID_CHARGING_LABEL_OVERRIDES, subCategoryTitle);

/** Rename / hide popup labels for National Grid Discharging sub_category sections. */
export const applyNationalGridDischargingLabelOverrides = (
  fields: Record<string, string>,
  subCategoryTitle: string,
): Record<string, string> =>
  applyBessLabelOverrides(fields, NATIONAL_GRID_DISCHARGING_LABEL_OVERRIDES, subCategoryTitle);

/** Rename / hide popup labels for Central Hudson Charging sections. */
export const applyCentralHudsonChargingLabelOverrides = (
  fields: Record<string, string>,
): Record<string, string> =>
  applyFlatBessLabelOverride(fields, CENTRAL_HUDSON_CHARGING_LABEL_OVERRIDE);

/** Rename / hide popup labels for Central Hudson Discharging sections. */
export const applyCentralHudsonDischargingLabelOverrides = (
  fields: Record<string, string>,
): Record<string, string> =>
  applyFlatBessLabelOverride(fields, CENTRAL_HUDSON_DISCHARGING_LABEL_OVERRIDE);

/** Rename popup labels for Orange and Rockland Charging / Discharging sections. */
export const applyOrangeAndRocklandLabelOverrides = (
  fields: Record<string, string>,
): Record<string, string> =>
  applyFlatBessLabelOverride(fields, ORANGE_AND_ROCKLAND_LABEL_OVERRIDE);

/** Rename / hide popup labels for ComEd Charging / Discharging sections. */
export const applyComedLabelOverrides = (
  fields: Record<string, string>,
): Record<string, string> => applyFlatBessLabelOverride(fields, COMED_LABEL_OVERRIDE);

type FeatureContribution = {
  /** Epoch ms of Feeder Dg Refresh Date, or null if missing/unparseable */
  refreshMs: number | null;
  fields: Record<string, string>;
};

/**
 * Among overlapping segments in one sub_category, keep the contribution whose
 * Feeder Dg Refresh Date is most recent (MM/DD/YYYY). That also selects the
 * matching Feeder Installed Dg (MW) and the rest of that segment's raw fields.
 * If no refresh dates exist, keep the first contribution.
 */
export const pickLatestRefreshContribution = (
  contributions: FeatureContribution[],
): Record<string, string> => {
  if (!contributions.length) return {};

  let best = contributions[0];
  for (let i = 1; i < contributions.length; i += 1) {
    const cur = contributions[i];
    if (cur.refreshMs == null) continue;
    if (best.refreshMs == null || cur.refreshMs > best.refreshMs) {
      best = cur;
    }
  }
  return { ...best.fields };
};

export type BessCategoryBucket = 'charging' | 'discharging' | 'other';

export const resolveBessCategoryBucket = (
  properties: Record<string, unknown> | null | undefined,
): BessCategoryBucket => {
  if (!properties) return 'other';
  const category = String(properties.category ?? '').trim().toLowerCase();
  if (category.includes('discharg')) return 'discharging';
  if (category.includes('charg')) return 'charging';
  const sub = String(properties.sub_category ?? '').toLowerCase();
  if (sub.includes('discharg')) return 'discharging';
  if (sub.includes('charg')) return 'charging';
  return 'other';
};

const BUCKET_TITLE: Record<BessCategoryBucket, string> = {
  charging: 'BESS — Charging',
  discharging: 'BESS — Discharging',
  other: 'BESS Distribution Line',
};

const BUCKET_CATEGORY_LABEL: Record<BessCategoryBucket, string> = {
  charging: 'Charging',
  discharging: 'Discharging',
  other: 'Not specified',
};

/**
 * Single-feature popup (legacy / tests). Prefer {@link processBessDistributionLineFeatureGroups}
 * for map clicks so Charging/Discharging collapse to at most two ◀ ▶ tabs.
 */
export const processBessDistributionLineProperties = (properties: Record<string, unknown>): GroupedProperties => {
  const groups = processBessDistributionLineFeatureGroups([
    { properties } as { properties?: Record<string, unknown> },
  ]);
  return groups[0]?.grouped ?? {};
};

export interface BessPopupTab {
  key: string;
  title: string;
  /** Representative feature for highlight (first in the bucket). */
  feature: any;
  grouped: GroupedProperties;
}

/**
 * Collapse many GetFeatureInfo hits into at most two CombinedPopup tabs
 * (Charging / Discharging). Within each tab, every distinct `sub_category`
 * becomes its own "Other Details — {Sub-category}" section.
 *
 * When several segments share a sub_category, the segment with the most recent
 * Feeder Dg Refresh Date wins — including its Feeder Installed Dg (MW) value.
 */
export const processBessDistributionLineFeatureGroups = (
  features: Array<{ properties?: Record<string, unknown> | null } | null | undefined>,
): BessPopupTab[] => {
  type Acc = {
    owners: Set<string>;
    /** sub_category title (or '') → per-feature contributions */
    bySub: Map<string, FeatureContribution[]>;
    firstFeature: any;
  };

  const buckets: Record<BessCategoryBucket, Acc> = {
    charging: { owners: new Set(), bySub: new Map(), firstFeature: null },
    discharging: { owners: new Set(), bySub: new Map(), firstFeature: null },
    other: { owners: new Set(), bySub: new Map(), firstFeature: null },
  };

  features.forEach((f) => {
    if (!f) return;
    const props = (f.properties || {}) as Record<string, unknown>;
    const bucket = resolveBessCategoryBucket(props);
    const acc = buckets[bucket];
    if (!acc.firstFeature) acc.firstFeature = f;

    if (hasText(props.owner_name)) {
      acc.owners.add(String(props.owner_name));
    }

    const subKey = hasText(props.sub_category) ? toTitle(String(props.sub_category)) : '';
    if (!acc.bySub.has(subKey)) {
      acc.bySub.set(subKey, []);
    }

    const fields = collectRawFields(parseRawFields(props));
    const refreshLabel = Object.keys(fields).find(isFeederDgRefreshDateLabel);
    const refreshMs = refreshLabel ? parseMdYToMs(fields[refreshLabel]) : null;

    acc.bySub.get(subKey)!.push({ refreshMs, fields });
  });

  const order: BessCategoryBucket[] = ['charging', 'discharging', 'other'];
  const tabs: BessPopupTab[] = [];

  order.forEach((bucket) => {
    const acc = buckets[bucket];
    if (!acc.firstFeature) return;

    const siteInfo: Record<string, string> = {
      'Owner Name': acc.owners.size
        ? Array.from(acc.owners).map((o) => escapeHtml(toTitle(o))).join(' · ')
        : '-',
      Category: BUCKET_CATEGORY_LABEL[bucket],
    };

    const grouped: GroupedProperties = {
      'Site Information': siteInfo,
    };

    const subKeys = Array.from(acc.bySub.keys()).sort((a, b) => {
      if (!a) return 1;
      if (!b) return -1;
      return a.localeCompare(b);
    });

    const isNgOwner = isNationalGridOwner(acc.owners);
    const isChOwner = isCentralHudsonOwner(acc.owners);
    const isOrOwner = isOrangeAndRocklandOwner(acc.owners);
    const isComed = isComedOwner(acc.owners);
    const applyNgChargingOverrides = bucket === 'charging' && isNgOwner;
    const applyNgDischargingOverrides = bucket === 'discharging' && isNgOwner;
    const applyChChargingOverrides = bucket === 'charging' && isChOwner;
    const applyChDischargingOverrides = bucket === 'discharging' && isChOwner;
    const applyOrOverrides =
      isOrOwner && (bucket === 'charging' || bucket === 'discharging');
    // ComEd features often lack category → "other" tab ("BESS Distribution Line")
    const applyComedOverrides = isComed;

    subKeys.forEach((subKey) => {
      const contributions = acc.bySub.get(subKey) || [];
      let fields = pickLatestRefreshContribution(contributions);
      if (applyNgChargingOverrides) {
        fields = applyNationalGridChargingLabelOverrides(fields, subKey);
      } else if (applyNgDischargingOverrides) {
        fields = applyNationalGridDischargingLabelOverrides(fields, subKey);
      } else if (applyChChargingOverrides) {
        fields = applyCentralHudsonChargingLabelOverrides(fields);
      } else if (applyChDischargingOverrides) {
        fields = applyCentralHudsonDischargingLabelOverrides(fields);
      } else if (applyOrOverrides) {
        fields = applyOrangeAndRocklandLabelOverrides(fields);
      } else if (applyComedOverrides) {
        fields = applyComedLabelOverrides(fields);
      }
      // subKey stays raw for the override lookups above; only the displayed copy is escaped.
      const safeSubKey = escapeHtml(subKey);
      if (Object.keys(fields).length === 0) {
        if (subKey) {
          grouped[`Other Details — ${safeSubKey}`] = { 'Sub-category': safeSubKey };
        }
        return;
      }
      const sectionName = subKey
        ? `Other Details — ${safeSubKey}`
        : 'Other Details';
      grouped[sectionName] = escapeLabels(fields);
    });

    const cleaned = removeEmptyGroups(grouped);
    if (!Object.keys(cleaned).length) return;

    tabs.push({
      key: `bessDistributionLine-${bucket}`,
      title: BUCKET_TITLE[bucket],
      feature: acc.firstFeature,
      grouped: cleaned,
    });
  });

  return tabs;
};

// Exported for tests / clarity — labels derived from raw keys.
export const BESS_FEEDER_FIELD_LABELS = {
  refreshDate: FEEDER_DG_REFRESH_DATE_LABEL,
  installedDgMw: FEEDER_INSTALLED_DG_MW_LABEL,
} as const;
