import { useState } from 'react';
import { ChevronRight, ExternalLink } from 'lucide-react';
import { ProgramTables } from '@/components/map/popup/StateIncentivesLargePopup';
import {
  STATE_INCENTIVE_TECH_LABELS,
  STATE_UNKNOWN_MESSAGE,
  stateIncentivesLegend,
  type ReportStateIncentiveProgram,
  type ReportStateIncentives,
} from '../utils/stateIncentivesReport';

const isHttpUrl = (value: string | null | undefined): value is string =>
  !!value && /^https?:\/\//i.test(value.trim());

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value).trim());

const countPhrase = (count: number) => `${count} state incentive program${count === 1 ? '' : 's'}`;

function ProgramCard({ program }: { program: ReportStateIncentiveProgram }) {
  const details = Object.entries(program.details || {}).filter(([, v]) => text(v));
  const meta = [program.incentive_type, program.status].map(text).filter(Boolean).join(' · ');
  return (
    <details className="group rounded-md border border-white/10 bg-background/40">
      <summary className="flex cursor-pointer list-none items-start gap-2 px-3 py-2 hover:bg-white/5 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
        <span className="min-w-0">
          <span className="block text-sm font-medium text-foreground">{program.name || 'Unnamed program'}</span>
          {meta && <span className="block text-xs text-muted-foreground">{meta}</span>}
        </span>
      </summary>
      <div className="space-y-3 border-t border-white/10 px-3 py-3 text-sm">
        {program.columns ? (
          // Same Program / Program Details tables as the map's Incentives popup.
          <div className="space-y-6">
            {isHttpUrl(program.website) && (
              <a
                href={program.website.trim()}
                target="_blank"
                rel="noopener noreferrer"
                title={program.website}
                className="inline-flex items-center gap-1 text-primary underline transition-colors hover:text-primary/80"
              >
                Program website <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              </a>
            )}
            <ProgramTables program={{ columns: program.columns, raw_data: program.raw_data || {} }} />
          </div>
        ) : (
        <>
        {text(program.description) && (
          <p className="whitespace-pre-line break-words text-foreground">{text(program.description)}</p>
        )}
        <table className="w-full text-sm">
          <tbody>
            {[
              ['Applicable Sector', program.applicable_sector],
              ['Implementing Jurisdiction', program.implementing_jurisdiction],
              ...details,
            ]
              .filter(([, v]) => text(v))
              .map(([label, v]) => (
                <tr key={String(label)} className="border-b border-white/10 last:border-0">
                  <th scope="row" className="w-48 py-1.5 pr-4 text-left align-top font-medium text-primary">
                    {String(label)}
                  </th>
                  <td className="whitespace-pre-line break-words py-1.5 align-top text-foreground">{text(v)}</td>
                </tr>
              ))}
          </tbody>
        </table>
        {isHttpUrl(program.website) && (
          <a
            href={program.website.trim()}
            target="_blank"
            rel="noopener noreferrer"
            title={program.website}
            className="inline-flex items-center gap-1 text-primary underline transition-colors hover:text-primary/80"
          >
            Program website <ExternalLink className="h-3.5 w-3.5 shrink-0" />
          </a>
        )}
        </>
        )}
      </div>
    </details>
  );
}

/** State Incentives tab: the state's programs for the project's Solar and/or BESS parts. */
export function StateIncentivesReport({ data, screenshot }: { data: ReportStateIncentives; screenshot?: string }) {
  const stateName = data.state_name || data.state_code || "the project's state";
  const groups = data.technologies.map((tech) => ({
    tech,
    label: STATE_INCENTIVE_TECH_LABELS[tech],
    programs: data.programs[tech] || [],
  }));
  const techPhrase = groups.map((g) => g.label).join(' and ');
  const legend = stateIncentivesLegend(data);
  // Which technology's programs are shown; starts on the first (Solar when the project has it).
  const [selectedTech, setSelectedTech] = useState(groups[0]?.tech);
  const active = groups.find((g) => g.tech === selectedTech) ?? groups[0];

  if (!data.state_code && !data.state_name) {
    // The project's location did not name a known state: say so rather than "no programs found".
    return (
      <div className="bg-muted p-4 rounded-lg space-y-4">
        <h3 className="text-lg font-semibold text-foreground">State Incentives</h3>
        <div className="text-sm">{data.message || STATE_UNKNOWN_MESSAGE}</div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-muted p-4 rounded-lg space-y-4">
        <h3 className="text-lg font-semibold text-foreground">State Incentives</h3>
        <div className="text-sm">
          In addition to federal incentives, states offer their own programs for clean energy projects, such as tax
          credits and exemptions, rebates, grants, loans and performance-based incentives. The programs below are
          offered in {stateName} for {techPhrase} projects. Eligibility, amounts and deadlines change often; confirm
          the current terms with the program administrator before relying on an incentive.
          <br />
          <br />
          <b>
            {groups
              .map((g) => `${countPhrase(g.programs.length)} in ${stateName} appl${g.programs.length === 1 ? 'ies' : 'y'} to ${g.label} projects`)
              .join('; ')}
            .
          </b>
        </div>
      </div>
      {screenshot && (
        <div className="bg-muted p-4 rounded-lg space-y-4">
          <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
            <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
              <img src={screenshot} alt={`State incentive programs in ${stateName}`} className="w-full h-full object-contain" />
            </div>
          </div>
          {legend && (
            <div className="flex items-center gap-2">
              <span className="inline-block w-4 h-4 rounded" style={{ backgroundColor: legend.color }} />
              <span className="text-sm">{legend.label}</span>
            </div>
          )}
        </div>
      )}
      {active && (
        <div className="bg-muted p-4 rounded-lg space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <h4 className="text-base font-semibold text-foreground">
              {active.label} Incentives – {stateName}
              <span className="ml-2 text-sm font-normal text-muted-foreground">
                {active.programs.length} program{active.programs.length === 1 ? '' : 's'}
              </span>
            </h4>
            {groups.length > 1 && (
              // Solar/BESS switch, styled like the map's Incentives popup. Both lists arrive
              // in the one report payload, so switching makes no request.
              <div
                className="ml-auto inline-flex rounded-lg border border-white/10 bg-background/10 p-0.5"
                role="group"
                aria-label="Technology"
              >
                {groups.map((g) => (
                  <button
                    key={g.tech}
                    type="button"
                    aria-pressed={active.tech === g.tech}
                    onClick={() => setSelectedTech(g.tech)}
                    className={`px-4 py-1.5 text-sm font-medium rounded transition-colors ${
                      active.tech === g.tech
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground hover:bg-white/10'
                    }`}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          {active.programs.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No state incentive programs for {active.label} projects were found in {stateName}.
            </p>
          ) : (
            <div className="space-y-2">
              {active.programs.map((p, i) => (
                <ProgramCard key={`${active.tech}-${p.name}-${i}`} program={p} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
