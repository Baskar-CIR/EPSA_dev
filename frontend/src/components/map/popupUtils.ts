import { GroupedProperties } from './BasePopup';

// Formats land/crop cover data coming from API. Handles objects, JSON strings,
// and empty values gracefully. Returns '-' when there is no usable data.
export const formatCoverData = (input: unknown): string => {
  // Nullish → '-'
  if (input === null || input === undefined) return '-';

  // Object provided directly
  if (typeof input === 'object') {
    const entries = Object.entries(input as Record<string, unknown>)
      .filter(([, v]) => typeof v === 'number' && isFinite(v as number));
    if (entries.length === 0) return '-';
    return entries
      .map(([type, value]) => `${type}: ${Number(value as number).toFixed(2)}%`)
      .join('<br/>');
  }

  // String value (may be JSON)
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.length === 0) return '-';
    const lower = trimmed.toLowerCase();
    if (lower === 'n/a' || lower === 'na' || lower === 'null' || lower === 'undefined') return '-';
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        const entries = Object.entries(parsed as Record<string, unknown>)
          .filter(([, v]) => typeof v === 'number' && isFinite(v as number));
        if (entries.length === 0) return '-';
        return entries
          .map(([type, value]) => `${type}: ${Number(value as number).toFixed(2)}%`)
          .join('<br/>');
      }
      // Not JSON object: return original string
      return trimmed;
    } catch {
      // Not JSON: return as-is
      return trimmed;
    }
  }

  // Numbers or other types
  if (typeof input === 'number') return isFinite(input) ? String(input) : '-';
  return '-';
};

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escape text for use in HTML element content or a quoted attribute value. */
export const escapeHtml = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

/** Normalised URL when `value` is an absolute http(s) URL; null for javascript:, data:, malformed, etc. */
export const safeHttpUrl = (value: string): string | null => {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
};

export const createLink = (url: string, text: string): string => {
  return `<a href="${url}" target="_blank" class="text-primary hover:text-primary/80 underline">${text}</a>`;
};

export const removeEmptyGroups = (groups: GroupedProperties): GroupedProperties => {
  const result = { ...groups };
  Object.keys(result).forEach(key => {
    // Remove keys with missing/placeholder values
    Object.keys(result[key]).forEach(propKey => {
      const v = (result[key] as any)[propKey];
      const isEmpty = v === null || v === undefined || v === '-' || (typeof v === 'string' && v.trim() === '');
      if (isEmpty) delete (result[key] as any)[propKey];
    });

    if (Object.keys(result[key]).length === 0) {
      delete result[key];
    }
  });
  return result;
}; 