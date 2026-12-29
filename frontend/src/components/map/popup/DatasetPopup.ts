import { GroupedProperties } from '../BasePopup';
import { createLink, removeEmptyGroups } from '../popupUtils';

const SKIP = new Set(['geom', 'the_geom', 'geometry', 'bbox', 'id', 'admin1_code', 'src_attr']);
const MAX_ROWS = 18;

const label = (key: string) =>
  key.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()).trim();

const isShown = (value: unknown) =>
  value !== null && value !== undefined && typeof value !== 'object' && String(value).trim() !== '';

/**
 * Popup rows for the dataset-library layers (us_s_* / us_f_*): the flat columns,
 * then the publisher's own attributes from `src_attr`, which GeoServer returns as
 * either an object or a JSON string.
 */
export const processDatasetProperties = (title: string, properties: Record<string, any>): GroupedProperties => {
  const rows: Record<string, string> = {};
  const add = (key: string, value: unknown) => {
    if (Object.keys(rows).length < MAX_ROWS && isShown(value) && !(label(key) in rows)) {
      rows[label(key)] = String(value);
    }
  };
  Object.entries(properties).forEach(([k, v]) => !SKIP.has(k) && add(k, v));

  let attrs = properties.src_attr;
  if (typeof attrs === 'string') {
    try {
      attrs = JSON.parse(attrs);
    } catch {
      attrs = null;
    }
  }
  if (attrs && typeof attrs === 'object') {
    Object.entries(attrs as Record<string, unknown>).forEach(([k, v]) => add(k, v));
  }
  return removeEmptyGroups({ [title]: rows });
};

export const REAP_POPUP_TITLE = 'REAP (Rural Energy for America Program)';
const ONERD_URL = 'https://www.rd.usda.gov/onerdguarantee';

/** USDA REAP screening: the dataset rows, with "OneRD" linked to USDA's program page and no retrieval date. */
export const processReapScreeningProperties = (title: string, properties: Record<string, any>): GroupedProperties => {
  const grouped = processDatasetProperties(title, properties);
  const rows = grouped[title];
  if (rows?.Description) {
    rows.Description = rows.Description
      .replace(/\s*Data retrieved \d{4}-\d{2}-\d{2}\.?/, '')
      .replace('OneRD', createLink(ONERD_URL, 'OneRD'));
  }
  return grouped;
};

const RISK_CATEGORIES = ['I', 'II', 'III', 'IV'];

/** ASCE 7-22 wind raster: four bands, Risk Category I-IV, in band order (mph). */
export const processWindSpeedProperties = (properties: Record<string, any>): GroupedProperties => {
  const rows: Record<string, string> = {};
  Object.values(properties)
    .filter((v) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))))
    .slice(0, 4)
    .forEach((v, i) => {
      const mph = Number(v);
      if (mph > 0) rows[`Risk Category ${RISK_CATEGORIES[i]}`] = `${Math.round(mph)} mph`;
    });
  return removeEmptyGroups({ 'Basic Wind Speed (ASCE 7-22)': rows });
};
