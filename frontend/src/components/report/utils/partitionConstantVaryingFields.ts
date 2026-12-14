/**
 * Split report attribute keys into:
 * - constant: one meaningful value across rows → show once as Attribute / Value rows
 * - varying: 2+ meaningful unique values → keep as table columns
 * - omit: no meaningful values (null / blank / '-' / 0 only)
 *
 * Segment-attribute rows can then be collapsed to unique value combinations
 * (with a segment count) without changing Common attributes or map layers.
 */

export type ConstantField = {
  key: string;
  value: unknown;
};

export type PartitionResult = {
  constantFields: ConstantField[];
  varyingKeys: string[];
};

/** Synthetic column for unique segment-attribute rows (display / PDF only). */
export const BESS_SEGMENT_COUNT_FIELD = 'segment_count';

export type UniqueSegmentAttributeRow = {
  /** Representative values for each varying key (first meaningful raw preferred). */
  values: Record<string, unknown>;
  segmentCount: number;
  /** Min distance_from_edge among members (for stable sort). */
  sortDistance: number;
};

/**
 * Meaningful = non-empty after trim, not '-', not nullish, not numeric zero.
 * Non-zero numeric strings normalize to a fixed precision so 11260.5 === 11260.50.
 */
export function normalizeFieldCompareValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';

  if (typeof value === 'number') {
    if (Number.isNaN(value) || value === -999999 || value === 0) return '';
    return Number.isInteger(value) ? String(value) : value.toFixed(6);
  }

  const s = String(value).trim();
  if (
    s === '' ||
    s === '-' ||
    s === 'null' ||
    s === 'undefined' ||
    s === '0' ||
    s === '0.0' ||
    s === '0.00'
  ) {
    return '';
  }

  const asNum = Number(s);
  if (!Number.isNaN(asNum) && Number.isFinite(asNum)) {
    if (asNum === 0) return '';
    return Number.isInteger(asNum) ? String(asNum) : asNum.toFixed(6);
  }

  return s;
}

export function hasDisplayableFieldValue(value: unknown): boolean {
  return normalizeFieldCompareValue(value) !== '';
}

function distanceSortKey(row: Record<string, unknown>): number {
  const d = row.distance_from_edge;
  if (typeof d === 'number' && !Number.isNaN(d)) return d;
  if (typeof d === 'string' && d.trim() !== '') {
    const n = Number(d);
    if (!Number.isNaN(n)) return n;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * @param rows - Display rows already limited (e.g. BESS attribute-rich 100).
 * @param candidateKeys - Ordered keys to consider (whitelist / sticky order).
 */
export function partitionConstantVsVaryingFields(
  rows: Array<Record<string, unknown>>,
  candidateKeys: string[],
): PartitionResult {
  if (!candidateKeys.length) {
    return { constantFields: [], varyingKeys: [] };
  }
  if (!rows.length) {
    return { constantFields: [], varyingKeys: [...candidateKeys] };
  }

  const constantFields: ConstantField[] = [];
  const varyingKeys: string[] = [];

  for (const key of candidateKeys) {
    const unique = new Map<string, unknown>();
    for (const row of rows) {
      const raw = row[key];
      const norm = normalizeFieldCompareValue(raw);
      if (norm === '') continue;
      if (!unique.has(norm)) {
        unique.set(norm, raw);
      }
    }

    if (unique.size === 0) {
      continue;
    }

    if (unique.size === 1) {
      const only = unique.values().next().value;
      constantFields.push({ key, value: only });
    } else {
      varyingKeys.push(key);
    }
  }

  return { constantFields, varyingKeys };
}

/**
 * Collapse segment rows to unique combinations of `varyingKeys` values.
 * Does not change Common attributes; map/export still use full segment lists.
 */
export function dedupeUniqueSegmentAttributeRows(
  rows: Array<Record<string, unknown>>,
  varyingKeys: string[],
): UniqueSegmentAttributeRow[] {
  if (!varyingKeys.length || !rows.length) return [];

  type Acc = {
    values: Record<string, unknown>;
    segmentCount: number;
    sortDistance: number;
  };

  const bySignature = new Map<string, Acc>();

  for (const row of rows) {
    const parts: string[] = [];
    for (const key of varyingKeys) {
      parts.push(`${key}=${normalizeFieldCompareValue(row[key])}`);
    }
    const signature = parts.join('|');
    const existing = bySignature.get(signature);
    const dist = distanceSortKey(row);

    if (!existing) {
      const values: Record<string, unknown> = {};
      for (const key of varyingKeys) {
        values[key] = row[key];
      }
      bySignature.set(signature, {
        values,
        segmentCount: 1,
        sortDistance: dist,
      });
    } else {
      existing.segmentCount += 1;
      if (dist < existing.sortDistance) {
        existing.sortDistance = dist;
        for (const key of varyingKeys) {
          existing.values[key] = row[key];
        }
      }
    }
  }

  return [...bySignature.values()].sort((a, b) => {
    if (a.sortDistance !== b.sortDistance) return a.sortDistance - b.sortDistance;
    return a.segmentCount - b.segmentCount;
  });
}
