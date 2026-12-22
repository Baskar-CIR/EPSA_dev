/**
 * State Incentives tab of the Financial Incentives report section.
 *
 * The backend adds `stateIncentives` to the financial incentives result: the state
 * programs that apply to the project's Solar and/or BESS parts, listed per technology
 * (a program covering both is listed under each). A data-center-only project has no
 * technologies, and a report generated before this tab existed has no `stateIncentives`:
 * neither shows the tab.
 */

import type { JsonValue } from '@/components/map/stateIncentives';

export const STATE_INCENTIVES_TAB_ID = 'state-incentives';

/**
 * Report tabs that are not in SECTION_CONFIGS, by section id: the backend worker captures their
 * screenshot (screenshot_capture_service.py), so the old in-browser capture must not.
 */
export const EXTRA_REPORT_TABS: Record<string, string[]> = {
  financial_incentives: [STATE_INCENTIVES_TAB_ID],
};

/** Fill colour by number of programs; the map's Incentives layer (map/stateIncentives.ts) uses the same steps. */
const INCENTIVE_COLOR_STEPS: Array<[number, string]> = [
  [0, '#E5E7EB'],
  [1, '#C7E9C0'],
  [3, '#74C476'],
  [6, '#31A354'],
  [11, '#006D2C'],
];

export const incentiveColor = (count: unknown): string => {
  const n = Number(count) || 0;
  return INCENTIVE_COLOR_STEPS.reduce((color, [min, c]) => (n >= min ? c : color), INCENTIVE_COLOR_STEPS[0][1]);
};

export type StateIncentiveTechnology = 'solar' | 'bess';

export const STATE_INCENTIVE_TECH_LABELS: Record<StateIncentiveTechnology, string> = {
  solar: 'Solar',
  bess: 'BESS',
};

export interface ReportStateIncentiveProgram {
  name: string | null;
  technology: string | null;
  incentive_type: string | null;
  category: string | null;
  status: string | null;
  applicable_sector: string | null;
  implementing_jurisdiction: string | null;
  description: string | null;
  details: Record<string, unknown>;
  website: string | null;
  /** Every table column (as in the map popup's "Program" table). */
  columns?: Record<string, JsonValue>;
  /** The raw_data object (the popup's "Program Details" table), hidden fields removed. */
  raw_data?: Record<string, JsonValue>;
}

/** Shown when the project's state could not be resolved (mirrors the backend message). */
export const STATE_UNKNOWN_MESSAGE =
  "The project's state could not be determined, so its state incentive programs could not be looked up.";

export interface ReportStateIncentives {
  state_code: string | null;
  state_name: string | null;
  technologies: StateIncentiveTechnology[];
  programs: Partial<Record<StateIncentiveTechnology, ReportStateIncentiveProgram[]>>;
  /** The project's state with incentive_count and fillColor (null when unknown). */
  state_geojson?: GeoJSON.FeatureCollection | null;
  message?: string | null;
}

/** The section's state incentives when the tab should show, else null. */
export function reportStateIncentives(data: unknown): ReportStateIncentives | null {
  const value = (data as { stateIncentives?: unknown } | null | undefined)?.stateIncentives;
  if (!value || typeof value !== 'object') return null;
  const si = value as ReportStateIncentives;
  const technologies = (Array.isArray(si.technologies) ? si.technologies : []).filter(
    (t): t is StateIncentiveTechnology => t === 'solar' || t === 'bess',
  );
  if (technologies.length === 0) return null;
  return { ...si, technologies, programs: si.programs && typeof si.programs === 'object' ? si.programs : {} };
}

/** The project's state polygon for the report map, with its fill colour set. */
export function stateIncentivesMapFeatures(data: unknown): GeoJSON.Feature[] {
  const si = reportStateIncentives(data);
  const features = si?.state_geojson?.features ?? [];
  return features
    .filter((f) => f && f.geometry)
    .map((f) => ({
      ...f,
      properties: {
        ...(f.properties || {}),
        fillColor: f.properties?.fillColor || incentiveColor(f.properties?.incentive_count),
      },
    }));
}

/** Legend for the State Incentives map, e.g. "Colorado: 22 Solar programs". */
export function stateIncentivesLegend(si: ReportStateIncentives): { color: string; label: string } | null {
  const props = si.state_geojson?.features?.[0]?.properties;
  if (!props) return null;
  const state = si.state_name || String(props.name || 'State');
  const parts = si.technologies.map((t) => {
    const n = (si.programs[t] || []).length;
    return `${n} ${STATE_INCENTIVE_TECH_LABELS[t]} program${n === 1 ? '' : 's'}`;
  });
  return {
    color: String(props.fillColor || incentiveColor(props.incentive_count)),
    label: parts.length ? `${state}: ${parts.join(', ')}` : state,
  };
}
