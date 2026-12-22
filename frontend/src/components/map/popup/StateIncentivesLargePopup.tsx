import React, { useEffect, useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import {
  fetchStatePrograms,
  loadedStatePrograms,
  type IncentiveProgram,
  type IncentiveTechnology,
  type JsonValue,
  type StatePrograms,
} from '../stateIncentives';
import { parseParameterSets } from '../incentiveParameters';

export interface StateIncentivesPopupTarget {
  stateCode: string;
  stateName: string;
}

const TECHNOLOGIES: IncentiveTechnology[] = ['solar', 'bess'];
const TECHNOLOGY_LABELS: Record<IncentiveTechnology, string> = { solar: 'Solar', bess: 'BESS' };

interface StateIncentivesLargePopupProps {
  target: StateIncentivesPopupTarget | null;
  onClose: () => void;
}

const isUrl = (value: string) => /^https?:\/\//i.test(value.trim());

const KEY_LABELS: Record<string, string> = { parameter_sets: 'Parameters' };

/** "eligible_technologies" -> "Eligible Technologies" (raw_data keys only). */
const humanizeKey = (key: string) =>
  KEY_LABELS[key] ?? key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** raw_data.parameter_sets as one card per set: amounts, who it applies to, technologies. */
function ParameterSets({ value }: { value: JsonValue | undefined }) {
  const sets = parseParameterSets(value);
  if (sets.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="space-y-2">
      {sets.map((set, i) => {
        const rows: Array<[string, string]> = [
          ...set.values.map((r): [string, string] => [r.label, r.value]),
          ...(set.sectors.length ? [['Applies to', set.sectors.join(', ')] as [string, string]] : []),
          ...(set.technologies.length ? [['Technologies', set.technologies.join(', ')] as [string, string]] : []),
        ];
        return (
          <div key={i} className="rounded-md border border-white/10 bg-white/5 px-3 py-2">
            <table className="w-full text-sm">
              <tbody>
                {rows.map(([label, text], j) => (
                  <tr key={j}>
                    <th scope="row" className="w-32 text-left align-top font-medium text-primary pr-4 py-1">
                      {label}
                    </th>
                    <td className="align-top py-1 text-foreground break-words">{text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}

/** "https://www.entergy.com/contact/?_gl=…" -> "entergy.com". */
const linkLabel = (href: string) => {
  try {
    return new URL(href).hostname.replace(/^www\./i, '');
  } catch {
    return 'Open link';
  }
};

/** A link shown as its site name + icon, like "Program website ↗"; hover shows the full URL. */
function ExternalLinkLabel({ href, label }: { href: string; label?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={href}
      className="inline-flex items-center gap-1 text-primary hover:text-primary/80 underline transition-colors"
    >
      {label ?? linkLabel(href)} <ExternalLink className="h-3.5 w-3.5 shrink-0" />
    </a>
  );
}

const isEmpty = (value: JsonValue | undefined) =>
  value === null ||
  value === undefined ||
  value === '' ||
  (Array.isArray(value) && value.length === 0) ||
  (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0);

/** Any JSON value; React escapes all text, links are limited to http(s). */
function Value({ value, humanize }: { value: JsonValue | undefined; humanize: boolean }) {
  if (isEmpty(value)) return <span className="text-muted-foreground">—</span>;
  if (Array.isArray(value)) {
    if (value.every((v) => v === null || typeof v !== 'object')) {
      return <span>{value.map((v) => (v === null ? '—' : String(v))).join(', ')}</span>;
    }
    return (
      <div className="space-y-2">
        {value.map((v, i) => (
          <div key={i} className="border-l-2 border-white/15 pl-3">
            <Value value={v} humanize={humanize} />
          </div>
        ))}
      </div>
    );
  }
  if (typeof value === 'object' && value !== null) {
    return <FieldTable entries={Object.entries(value)} humanize={humanize} nested />;
  }
  if (typeof value === 'boolean') return <span>{value ? 'Yes' : 'No'}</span>;
  const text = String(value);
  if (isUrl(text)) return <ExternalLinkLabel href={text.trim()} />;
  return <span className="whitespace-pre-line break-words">{text}</span>;
}

function FieldTable({
  entries,
  humanize,
  nested = false,
}: {
  entries: Array<[string, JsonValue]>;
  humanize: boolean;
  nested?: boolean;
}) {
  return (
    <table className={`w-full text-sm ${nested ? '' : 'border-collapse'}`}>
      <tbody>
        {entries.map(([key, v]) => (
          <tr key={key} className={nested ? '' : 'border-b border-white/10 last:border-0 hover:bg-white/5 transition-colors'}>
            <th
              scope="row"
              className={`text-left align-top font-medium text-primary pr-4 py-2 ${nested ? 'w-40' : 'w-56 pl-2'}`}
            >
              {humanize ? humanizeKey(key) : key}
            </th>
            <td className="align-top py-2 pr-2 text-foreground">
              {humanize && !nested && key === 'parameter_sets' ? (
                <ParameterSets value={v} />
              ) : (
                <Value value={v} humanize={humanize} />
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ProgramDetail({ program }: { program: IncentiveProgram }) {
  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-xl font-semibold text-foreground">{program.name || 'Unnamed program'}</h3>
        <p className="text-sm text-muted-foreground mt-1">
          {[program.incentive_type, program.technology, program.status].filter(Boolean).join(' · ')}
        </p>
        {program.website && isUrl(program.website) && (
          <div className="text-sm mt-2">
            <ExternalLinkLabel href={program.website} label="Program website" />
          </div>
        )}
      </div>
      <ProgramTables program={program} />
    </div>
  );
}

/**
 * The program's "Program" table (every column, table order) and "Program Details" table
 * (every raw_data field). Shared with the report's State Incentives tab so both show the same.
 */
export function ProgramTables({ program }: { program: Pick<IncentiveProgram, 'columns' | 'raw_data'> }) {
  return (
    <>
      <section>
        <h4 className="text-xs font-semibold uppercase tracking-wider text-sky-300 border-t border-white/15 pt-3 px-2 mb-1">Program</h4>
        <FieldTable entries={Object.entries(program.columns || {})} humanize={false} />
      </section>
      <section>
        <h4 className="text-xs font-semibold uppercase tracking-wider text-sky-300 border-t border-white/15 pt-3 px-2 mb-1">Program Details</h4>
        <FieldTable entries={Object.entries(program.raw_data || {})} humanize />
      </section>
    </>
  );
}

/**
 * Large State Energy Incentives popup, following SentimentAnalysisLargePopup: a centred
 * modal over the map (map interactions paused while open) with the state's programs on
 * the left and every column and raw_data field of the selected program on the right.
 */
export const StateIncentivesLargePopup: React.FC<StateIncentivesLargePopupProps> = ({ target, onClose }) => {
  const [data, setData] = useState<StatePrograms | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  // Solar/BESS switch: starts on Solar and keeps the last choice for the next state clicked.
  const [technology, setTechnology] = useState<IncentiveTechnology>('solar');
  const isOpen = target !== null;

  useEffect(() => {
    if (!target) return;
    setError(null);
    setSelected(0);
    // One request per state brings Solar and BESS together, so after the first load a
    // switch (or reopening the state) shows the stored list without a loading frame.
    const loaded = loadedStatePrograms(target.stateCode, technology);
    if (loaded) {
      setData(loaded);
      return;
    }
    let cancelled = false;
    setData(null);
    fetchStatePrograms(target.stateCode, technology)
      .then((result) => !cancelled && setData(result))
      .catch(() => !cancelled && setError('Could not load incentive programs. Please try again.'));
    return () => {
      cancelled = true;
    };
  }, [target, technology]);

  // Same as SentimentAnalysisLargePopup: no page scroll and no map clicks behind the modal.
  useEffect(() => {
    if (!isOpen) return;
    const originalOverflow = window.getComputedStyle(document.body).overflow;
    document.body.style.overflow = 'hidden';
    document.body.classList.add('modal-open');
    const mapContainer = document.querySelector('.mapboxgl-map') as HTMLElement | null;
    if (mapContainer) mapContainer.style.pointerEvents = 'none';
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = originalOverflow;
      document.body.classList.remove('modal-open');
      const container = document.querySelector('.mapboxgl-map') as HTMLElement | null;
      if (container) container.style.pointerEvents = 'auto';
      window.removeEventListener('keydown', onKey);
    };
  }, [isOpen, onClose]);

  if (!target) return null;
  const programs = data?.programs ?? [];
  const current = programs[selected];

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/20"
      onClick={onClose}
      style={{ pointerEvents: 'auto' }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="state-incentives-title"
        className="bg-background/70 backdrop-blur-md border border-white/10 text-foreground rounded-lg shadow-lg w-[65vw] max-w-5xl h-[75vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onMouseUp={(e) => e.stopPropagation()}
        style={{ pointerEvents: 'auto' }}
      >
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-white/10">
          <div className="min-w-0">
            <h2 id="state-incentives-title" className="text-xl font-semibold">
              {TECHNOLOGY_LABELS[technology]} Incentives – {data?.state_name || target.stateName}
            </h2>
            <p className="text-sm text-muted-foreground mt-0.5 min-h-[1.25rem]">
              {data ? `${programs.length} program${programs.length === 1 ? '' : 's'}` : ''}
            </p>
          </div>
          <div className="ml-auto inline-flex rounded-lg border border-white/10 bg-background/10 backdrop-blur-md p-0.5" role="group" aria-label="Technology">
            {TECHNOLOGIES.map((tech) => (
              <button
                key={tech}
                type="button"
                aria-pressed={technology === tech}
                onClick={() => setTechnology(tech)}
                className={`px-4 py-1.5 text-sm font-medium rounded transition-colors ${
                  technology === tech
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground hover:bg-white/10'
                }`}
              >
                {TECHNOLOGY_LABELS[tech]}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 inline-flex items-center justify-center rounded text-foreground hover:bg-white/10 transition-colors"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && <div className="p-6 text-destructive">{error}</div>}
        {!error && !data && <div className="p-6 text-muted-foreground">Loading programs…</div>}
        {data && programs.length === 0 && (
          <div className="p-6 text-muted-foreground">{data.message || 'No programs for this technology.'}</div>
        )}

        {data && programs.length > 0 && (
          <div className="flex flex-1 min-h-0">
            <ul className="w-72 shrink-0 overflow-y-auto border-r border-white/10 py-2">
              {programs.map((program, index) => (
                <li key={`${program.name}-${index}`}>
                  <button
                    type="button"
                    onClick={() => setSelected(index)}
                    className={`w-full text-left px-4 py-2.5 text-sm transition-colors ${
                      index === selected
                        ? 'bg-white/10 text-primary font-medium border-l-2 border-primary'
                        : 'text-foreground hover:bg-white/5 border-l-2 border-transparent'
                    }`}
                  >
                    <span className="block">{program.name || 'Unnamed program'}</span>
                    <span className="block text-xs text-muted-foreground mt-0.5">
                      {[program.incentive_type, program.technology].filter(Boolean).join(' · ')}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex-1 overflow-y-auto p-6">{current && <ProgramDetail program={current} />}</div>
          </div>
        )}
      </div>
    </div>
  );
};
