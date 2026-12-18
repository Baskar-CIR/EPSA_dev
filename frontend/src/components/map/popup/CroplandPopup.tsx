import { GroupedProperties } from '../BasePopup';
import { removeEmptyGroups } from '../popupUtils';
import { CDL_CLASSES } from '@/components/report-builder/cdl';

/** GeoServer returns the CDL class code as PALETTE_INDEX for this paletted raster. */
export const getCroplandClassCode = (properties: Record<string, any>): number | null => {
  const raw = properties?.PALETTE_INDEX ?? properties?.GRAY_INDEX ?? properties?.palette_index ?? properties?.class;
  const code = Number(raw);
  return Number.isFinite(code) ? code : null;
};

export const getCroplandClassName = (properties: Record<string, any>): string | null => {
  const named = properties?.Class_Name ?? properties?.class_name ?? properties?.category ?? properties?.crop;
  if (typeof named === 'string' && named.trim()) return named.trim();
  const code = getCroplandClassCode(properties);
  if (code == null) return null;
  return CDL_CLASSES.find((entry) => entry.codes.includes(code))?.label ?? null;
};

export const processCroplandProperties = (properties: Record<string, any>): GroupedProperties => {
  const groups: GroupedProperties = {
    'Cropland': {}
  };

  const years = Array.isArray(properties?.years) ? properties.years : null;
  if (years) {
    for (const row of years) {
      if (row?.year && row?.name) groups['Cropland'][`crop_${row.year}`] = row.name;
    }
  } else {
    const name = getCroplandClassName(properties);
    if (name) groups['Cropland']['Crop'] = name;
  }
  groups['Cropland']['Source'] = 'USDA NASS Cropland Data Layer';

  return removeEmptyGroups(groups);
};
