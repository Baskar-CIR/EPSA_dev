/**
 * Readable view of a program's `raw_data.parameter_sets` for the State Incentives popup.
 *
 * Each set holds parameters ({amount, units, qualifier, source, id}), sectors and
 * technologies; only the amounts, sector names and technology names mean anything to a
 * reader, so ids and flags are dropped and amounts are written the way people say them:
 * "$3,000", "Up to 50% of cost", "6.99% – 10.99%", "System size: Up to 25 kW-DC".
 */
import type { JsonValue } from './stateIncentives';

export interface ParameterRow {
  label: string;
  value: string;
}

export interface ParameterSetView {
  values: ParameterRow[];
  sectors: string[];
  technologies: string[];
}

type JsonObject = { [key: string]: JsonValue };

const isObject = (v: JsonValue | undefined): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const asArray = (v: JsonValue | undefined): JsonValue[] => (Array.isArray(v) ? v : []);
const asText = (v: JsonValue | undefined): string => (v === null || v === undefined ? '' : String(v).trim());

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

/** "3000.0000" -> "3,000"; "0.2635" -> "0.2635"; anything non-numeric is returned as written. */
export function formatAmount(amount: string): string {
  const raw = amount.trim();
  const n = Number(raw);
  return raw !== '' && Number.isFinite(n) ? numberFormat.format(n) : raw;
}

/** An amount with its units where people expect them: "$3,000", "50% of cost", "$0.3/kWh", "25 kW". */
export function formatWithUnits(amount: string, units: string): string {
  const a = formatAmount(amount);
  const u = units.trim();
  if (!u) return a;
  if (u === '$') return `$${a}`;
  if (u.startsWith('$/')) return `$${a}/${u.slice(2)}`;
  if (u.startsWith('$')) return `$${a} ${u.slice(1).trim()}`;
  if (u === '%') return `${a}%`;
  if (u.startsWith('%')) return `${a}% ${u.slice(1).trim()}`;
  if (/^years?$/i.test(u)) return `${a} ${Number(amount) === 1 ? 'year' : 'years'}`;
  return `${a} ${u}`;
}

function withQualifier(text: string, qualifier: string): string {
  const q = qualifier.toLowerCase();
  if (q === 'max') return `Up to ${text}`;
  if (q === 'min') return `At least ${text}`;
  return q ? `${text} (${qualifier})` : text;
}

function labelFor(source: string): string {
  if (source.toLowerCase() === 'system') return 'System size';
  return source || 'Value';
}

interface Param {
  amount: string;
  units: string;
  qualifier: string;
  source: string;
}

/** Parameters as rows; a lone min + max with the same source and units become one range. */
export function formatParameters(params: Param[]): ParameterRow[] {
  const groups = new Map<string, Param[]>();
  for (const p of params) {
    const key = `${p.source}\u0000${p.units}`;
    const group = groups.get(key);
    if (group) group.push(p);
    else groups.set(key, [p]);
  }
  const rows: ParameterRow[] = [];
  for (const group of groups.values()) {
    const label = labelFor(group[0].source);
    const min = group.filter((p) => p.qualifier.toLowerCase() === 'min');
    const max = group.filter((p) => p.qualifier.toLowerCase() === 'max');
    if (group.length === 2 && min.length === 1 && max.length === 1) {
      const lo = formatWithUnits(min[0].amount, min[0].units);
      const hi = formatWithUnits(max[0].amount, max[0].units);
      rows.push({ label, value: `${lo} – ${hi}` });
      continue;
    }
    for (const p of group) {
      rows.push({ label, value: withQualifier(formatWithUnits(p.amount, p.units), p.qualifier) });
    }
  }
  return rows;
}

const names = (items: JsonValue | undefined): string[] =>
  Array.from(new Set(asArray(items).filter(isObject).map((i) => asText(i.name)).filter(Boolean)));

/** `raw_data.parameter_sets` -> one card per set; anything unexpected is skipped, never thrown. */
export function parseParameterSets(value: JsonValue | undefined): ParameterSetView[] {
  return asArray(value)
    .filter(isObject)
    .map((set) => ({
      values: formatParameters(
        asArray(set.parameters)
          .filter(isObject)
          .map((p) => ({
            amount: asText(p.amount),
            units: asText(p.units),
            qualifier: asText(p.qualifier),
            source: asText(p.source),
          }))
          .filter((p) => p.amount !== ''),
      ),
      sectors: names(set.sectors),
      technologies: names(set.technologies),
    }))
    .filter((s) => s.values.length || s.sectors.length || s.technologies.length);
}
