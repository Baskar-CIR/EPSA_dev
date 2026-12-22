/**
 * State Energy Incentives layer (Market Intelligence → Incentives).
 *
 * One GeoJSON fill of state polygons coloured by `incentive_count`: the number of
 * Solar and BESS programs in the state, each program counted once. Loaded from the
 * authenticated `/state-incentives/map/*` endpoints. Programs whose technology is
 * blank in the source data apply to both and show as "Solar + BESS".
 * Clicking a state opens StateIncentivesLargePopup (popup/StateIncentivesLargePopup.tsx).
 */
import { apiClient } from '@/lib/api';
import { auth } from '@/lib/firebase';
import type { Expression } from 'mapbox-gl';

export type IncentiveTechnology = 'solar' | 'bess';

export const INCENTIVES_LAYER_KEY = 'incentives';
export const INCENTIVES_SOURCE_ID = 'incentives';
export const INCENTIVES_FILL_LAYER_ID = 'incentives-fill';
export const INCENTIVES_OUTLINE_LAYER_ID = 'incentives-outline';

/** Colour steps by number of programs; shared by the layer paint and the legend. */
export const INCENTIVE_COLOR_STEPS: Array<{ min: number; color: string; label: string }> = [
  { min: 0, color: '#E5E7EB', label: 'No programs' },
  { min: 1, color: '#C7E9C0', label: '1–2 programs' },
  { min: 3, color: '#74C476', label: '3–5 programs' },
  { min: 6, color: '#31A354', label: '6–10 programs' },
  { min: 11, color: '#006D2C', label: '11+ programs' },
];

/** Mapbox `step` expression over `incentive_count` built from INCENTIVE_COLOR_STEPS. */
export const incentiveFillColor = (): Expression => {
  const [first, ...rest] = INCENTIVE_COLOR_STEPS;
  return ['step', ['coalesce', ['get', 'incentive_count'], 0], first.color, ...rest.flatMap((s) => [s.min, s.color])];
};

export const INCENTIVE_LEGEND_ITEMS = INCENTIVE_COLOR_STEPS.map(({ color, label }) => ({ color, label }));

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface IncentiveProgram {
  name: string | null;
  technology: string;
  incentive_type: string | null;
  status: string | null;
  website: string | null;
  /** Every table column except state_name, in table order. */
  columns: Record<string, JsonValue>;
  /** The full raw_data object. */
  raw_data: Record<string, JsonValue>;
}

export interface StatePrograms {
  state_code: string;
  state_name: string | null;
  technologies: IncentiveTechnology[];
  programs: IncentiveProgram[];
  message: string | null;
}

// Responses kept for the signed-in user's session. The data is pack-gated, so it must never
// reach the next user of the tab: a different uid, or clearIncentivesCache() on sign-out,
// starts a new object. A request still in flight then writes to the old, unused one.
interface IncentivesCache {
  uid: string | null;
  /** The polygons never change during a session; keep the one response. */
  geojson: Promise<GeoJSON.FeatureCollection> | null;
  /** One request per state, and its response once loaded. */
  programs: Map<string, Promise<StatePrograms>>;
  loaded: Map<string, StatePrograms>;
}

const newCache = (uid: string | null): IncentivesCache => ({ uid, geojson: null, programs: new Map(), loaded: new Map() });

let currentCache = newCache(null);

function userCache(): IncentivesCache {
  const uid = auth.currentUser?.uid ?? null;
  if (currentCache.uid !== uid) currentCache = newCache(uid);
  return currentCache;
}

/** Forget every cached incentives response; called on sign-out. */
export function clearIncentivesCache(): void {
  currentCache = newCache(null);
}

/** State polygons with the number of Solar and BESS programs (each program once). */
export function fetchIncentivesGeojson(): Promise<GeoJSON.FeatureCollection> {
  const cache = userCache();
  if (!cache.geojson) {
    const pending = apiClient
      .get<GeoJSON.FeatureCollection>('/state-incentives/map/geojson', {
        params: { technology: ['solar', 'bess'] },
        paramsSerializer: { indexes: null }, // technology=solar&technology=bess
      })
      .then(({ data }) => data);
    pending.catch(() => {
      cache.geojson = null; // let a later toggle retry
    });
    cache.geojson = pending;
  }
  return cache.geojson;
}

const TECHNOLOGY_LABEL: Record<IncentiveTechnology, string> = { solar: 'Solar', bess: 'BESS' };
// A program stored under both technologies, or with none (it applies to both).
const BOTH_LABEL = 'Solar + BESS';

// One request per state: its Solar and BESS programs together (technology=solar&technology=bess),
// kept for the session like the polygons. The popup splits it per technology, so switching
// between Solar and BESS, or reopening the state, needs no request.
function fetchBothTechnologies(stateCode: string): Promise<StatePrograms> {
  const key = stateCode.toUpperCase();
  const cache = userCache();
  let pending = cache.programs.get(key);
  if (!pending) {
    pending = apiClient
      .get<StatePrograms>('/state-incentives/map/programs', {
        params: { state: stateCode, technology: ['solar', 'bess'] },
        paramsSerializer: { indexes: null }, // technology=solar&technology=bess
      })
      .then(({ data }) => {
        cache.loaded.set(key, data);
        return data;
      });
    pending.catch(() => cache.programs.delete(key)); // let a later click retry
    cache.programs.set(key, pending);
  }
  return pending;
}

/**
 * One technology's programs from a Solar + BESS response: those labelled with that
 * technology or "Solar + BESS". Matches a single-technology request for every state.
 */
export function programsForTechnology(data: StatePrograms, technology: IncentiveTechnology): StatePrograms {
  return {
    ...data,
    technologies: [technology],
    programs: data.programs.filter((p) => p.technology === TECHNOLOGY_LABEL[technology] || p.technology === BOTH_LABEL),
  };
}

/** One state's programs for one technology (one request per state per session). */
export async function fetchStatePrograms(stateCode: string, technology: IncentiveTechnology): Promise<StatePrograms> {
  return programsForTechnology(await fetchBothTechnologies(stateCode), technology);
}

/** Already-loaded programs, so the popup can show them without a loading frame. */
export function loadedStatePrograms(stateCode: string, technology: IncentiveTechnology): StatePrograms | undefined {
  const data = userCache().loaded.get(stateCode.toUpperCase());
  return data && programsForTechnology(data, technology);
}
