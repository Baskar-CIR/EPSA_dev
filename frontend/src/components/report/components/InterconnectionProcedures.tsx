import React from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { InterconnectionProcedure } from '../types/reportSectionTypes';
import { ProcessFlowFigures, ReviewLevelsFigure } from './InterconnectionFigures';

interface InterconnectionProceduresProps {
  /** undefined: saved before procedures existed; null: the lookup failed. */
  procedures?: InterconnectionProcedure[] | null;
  /** How the site's utility was found. */
  source?: 'service_territory' | 'coverage_map' | 'unidentified' | null;
}

// Section order follows the DDR "Interconnection Procedure" layout.
const SECTIONS = [
  ['Small Generator and Large Generator Interconnection Framework', ['small_generator_interconnection_framework']],
  ['Qualification for Application', ['qualification_for_application']],
  ['Application and Fees', ['application_and_fees']],
  ['Pre-Application, Online Application and Documentation', ['pre_application_report', 'online_application_and_documentation']],
] as const;

const LEVEL_FEE = /^(Level [^:;]+): (\$[^;]+)$/;
const LINK = /^(?:\d+\.\s*)?(.+?), (https?:\/\/\S+?)\.?$/;

/** First letter upper-case, leaving units ("kVA"), e-mail addresses and links as written. */
const capitalise = (value: string) => {
  const first = value.split(' ')[0];
  return first === first.toLowerCase() && !/@|:\/\//.test(first) ? value.charAt(0).toUpperCase() + value.slice(1) : value;
};

const Bullets = ({ items }: { items: string[] }) => (
  <ul className="list-disc pl-5 text-sm leading-relaxed">
    {items.map((item, i) => <li key={i}>{capitalise(item)}</li>)}
  </ul>
);

const textLines = (value?: string | null) => (value || '').split('\n').map((line) => line.trim()).filter(Boolean);

/** Lines become paragraphs; "Intro: a; b; c" becomes bullets and level fees a table. */
const ProcedureText = ({ value }: { value: string }) => (
  <>
    {textLines(value).map((line, i) => {
      const fees = line.split('; ').map((item) => item.trim().match(LEVEL_FEE));
      if (fees.length > 1 && fees.every(Boolean)) {
        return <DataTable key={i} headers={['Level', 'Application fee']} rows={fees.map((match) => [match![1], match![2]])} />;
      }
      // The utility's list of web links is left out of reports.
      if (line.split('; ').every((item) => LINK.test(item.trim()))) return null;
      const colon = line.indexOf(': ');
      const items = colon > 0 ? line.slice(colon + 2).split('; ') : [];
      if (items.length > 2) {
        return (
          <div key={i}>
            <p className="text-sm leading-relaxed">{line.slice(0, colon)}:</p>
            <Bullets items={items} />
          </div>
        );
      }
      return <p key={i} className="text-sm leading-relaxed">{line}</p>;
    })}
  </>
);

const Heading = ({ children }: { children: React.ReactNode }) => (
  <h5 className="font-semibold text-sm text-primary">{children}</h5>
);

const stated = (value: string | number | null | undefined) =>
  value === null || value === undefined || String(value).trim() === '' ? 'Not stated' : value;

const Notice = ({ children }: { children: React.ReactNode }) => (
  <div className="bg-muted p-4 rounded-lg">
    <p className="text-sm leading-relaxed text-foreground">{children}</p>
  </div>
);

const DataTable = ({ headers, rows }: { headers: string[]; rows: React.ReactNode[][] }) =>
  rows.length === 0 ? (
    <p className="text-sm text-muted-foreground">Not stated</p>
  ) : (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="border-b text-left">
            {headers.map((header) => (
              <th key={header} className="p-2 font-semibold">{header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, row) => (
            <tr key={row} className="border-b align-top">
              {cells.map((cell, column) => (
                <td key={column} className="p-2">{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

const ProcedureCard = ({ procedure }: { procedure: InterconnectionProcedure }) => (
  <div className="bg-muted p-4 rounded-lg space-y-4">
    <div>
      <h4 className="font-semibold">
        Distribution Interconnection Procedure: {procedure.operator_name} ({procedure.state})
      </h4>
    </div>
    <p className="text-sm leading-relaxed">
      This section summarizes how {procedure.operator_name} reviews requests to connect generation and storage to
      its distribution system: the application steps, who performs each one, review levels, timelines and fees. The
      information is taken from the utility's published documents and should be confirmed with the utility before
      relying on it.
    </p>

    <ProcessFlowFigures steps={procedure.process_flow || []} name={procedure.operator_name} />
    <ReviewLevelsFigure levels={procedure.timeline || []} name={procedure.operator_name} />

    {SECTIONS.map(([title, keys]) => {
      const values = keys.map((key) => procedure[key]).filter((value): value is string => !!value?.trim());
      return (
        <div key={title} className="space-y-2">
          <Heading>{title}</Heading>
          {values.length === 0 && <p className="text-sm">Not stated</p>}
          {values.map((value, i) => <ProcedureText key={i} value={value} />)}
        </div>
      );
    })}

    <div className="space-y-2">
      <Heading>Process Steps and Timelines</Heading>
      <DataTable
        headers={['Step no.', 'Step', 'Performed by']}
        rows={(procedure.process_flow || []).map((step) => [
          step.order,
          stated(step.step),
          <>{step.actor ? capitalise(step.actor) : 'Not stated'}{step.actor_inferred && <span className="text-muted-foreground"> (inferred)</span>}</>,
        ])}
      />

      <DataTable
        headers={['Level', 'Size limit', 'Review timeline', 'Application fee']}
        rows={(procedure.timeline || []).map((level) => [
          stated(level.level),
          stated(level.size_limit),
          stated(level.review_days),
          stated(level.fee),
        ])}
      />
    </div>

    {procedure.contacts && (
      <div className="space-y-2">
        <Heading>Mailing Address and Contacts</Heading>
        <DataTable
          headers={['Contact', 'Details']}
          rows={procedure.contacts.map((contact) => [
            <span className="font-medium whitespace-nowrap">{contact.type}</span>,
            <span className="break-words">{contact.detail}</span>,
          ])}
        />
      </div>
    )}

    <div className="space-y-2">
      <Heading>Summary of Findings</Heading>
      {textLines(procedure.summary_of_findings).length === 0
        ? <p className="text-sm">Not stated</p>
        : <Bullets items={textLines(procedure.summary_of_findings)} />}
    </div>
    </div>
);

export const InterconnectionProcedures: React.FC<InterconnectionProceduresProps> = ({
  procedures,
  source,
}) => {
  if (procedures === undefined) {
    return <Notice>This report was generated before interconnection procedures were added. Generate the electrical section again to see them.</Notice>;
  }
  if (procedures === null) {
    return <Notice>Interconnection procedure information could not be loaded. Generate the electrical section again.</Notice>;
  }

  const coverageNote = source === 'coverage_map' && (
    <Notice>
      The service territory data has no utility for this site, so the utility was identified from the coverage map.
      Confirm it with the utility.
    </Notice>
  );

  if (procedures.length === 0) {
    return (
      <div className="space-y-4">
        {coverageNote}
        <Notice>
          {source === 'unidentified'
            ? 'The utility serving this site could not be identified, so no interconnection procedure is shown.'
            : 'No interconnection procedure is on file for the utility serving this site.'}
        </Notice>
      </div>
    );
  }

  if (procedures.length === 1) {
    return (
      <div className="space-y-4">
        {coverageNote}
        <ProcedureCard procedure={procedures[0]} />
      </div>
    );
  }

  return (
    <Tabs defaultValue={procedures[0].operator_id} className="space-y-4">
      {coverageNote}
      <Notice>
        The site's service territory overlaps more than one utility. Switch between them below, and confirm which
        one applies.
      </Notice>
      <TabsList className="h-auto flex-wrap justify-start">
        {procedures.map((procedure) => (
          <TabsTrigger key={procedure.operator_id} value={procedure.operator_id}>
            {procedure.operator_name}
          </TabsTrigger>
        ))}
      </TabsList>
      {procedures.map((procedure) => (
        <TabsContent key={procedure.operator_id} value={procedure.operator_id}>
          <ProcedureCard procedure={procedure} />
        </TabsContent>
      ))}
    </Tabs>
  );
};
