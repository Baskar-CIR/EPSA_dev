import React from 'react';

/** Built by the backend (app/services/reap_screening.py), which also feeds the PDF. */
export interface ReapScreeningResult {
  status: 'inside' | 'partial' | 'verify' | 'outside' | 'not_assessed';
  label: string;
  title: string;
  text: string;
  content: {
    heading: string;
    text?: string;
    columns?: string[];
    rows?: string[][];
    bullets?: string[];
    lines?: { text: string; link?: { text: string; url: string } }[];
  }[];
}

interface Props {
  screening?: ReapScreeningResult;
  screenshotUrl?: string;
}

const CARD = 'bg-muted p-4 rounded-lg space-y-3';

const Rows: React.FC<{ columns: string[]; rows: string[][] }> = ({ columns, rows }) => (
  <table className="w-full border-collapse text-sm">
    <thead>
      <tr className="border-b bg-muted/50">
        {columns.map((column) => <th key={column} className="text-left p-2">{column}</th>)}
      </tr>
    </thead>
    <tbody>
      {rows.map(([name, value]) => (
        <tr key={name} className="border-t">
          <td className="p-2 font-medium">{name}</td>
          <td className="p-2">{value}</td>
        </tr>
      ))}
    </tbody>
  </table>
);

/** REAP Rural Area Screening: result, map, then the common REAP content. */
export const ReapScreening: React.FC<Props> = ({ screening, screenshotUrl }) => {
  if (!screening) {
    return (
      <div className={`${CARD} text-sm`}>
        <h3 className="text-lg font-semibold text-foreground">REAP Rural Area Screening</h3>
        <p>This report was generated before REAP Rural Area Screening was added. Generate a new report to see the result.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className={CARD}>
        <h3 className="text-lg font-semibold text-foreground">REAP Rural Area Screening</h3>
        <p data-testid="reap-result" className="text-sm font-bold text-foreground">
          {screening.label} - {screening.title}
        </p>
        <p className="text-sm">{screening.text}</p>
      </div>

      {screenshotUrl && (
        <div className={CARD}>
          <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
            <div className="absolute inset-0 bg-muted/50 rounded-lg flex items-center justify-center border overflow-hidden">
              <img src={screenshotUrl} alt="REAP Rural Area Screening Map" className="w-full h-full object-contain" />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-block w-4 h-4 rounded" style={{ backgroundColor: '#CC9900' }} />
            <span className="text-sm">USDA-mapped ineligible area</span>
          </div>
        </div>
      )}

      {screening.content.map((item) => (
        <div key={item.heading} className={CARD}>
          <h4 className="font-semibold">{item.heading}</h4>
          {item.rows && item.columns && <Rows columns={item.columns} rows={item.rows} />}
          {item.text && <p className="text-sm">{item.text}</p>}
          {item.lines?.map(({ text, link }) => (
            <p key={text} className="text-sm">
              {text}
              {link && (
                <>
                  {' '}
                  <a href={link.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                    {link.text}
                  </a>
                </>
              )}
            </p>
          ))}
          {item.bullets && (
            <ul className="list-disc pl-5 space-y-1 text-sm">
              {item.bullets.map((bullet) => <li key={bullet}>{bullet}</li>)}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
};
