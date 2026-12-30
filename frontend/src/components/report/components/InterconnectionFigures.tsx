import React from 'react';
import { InterconnectionLevel, InterconnectionStep } from '../types/reportSectionTypes';

// Same layout as the PDF figures (pdf_interconnection_figures.py).
const WIDTH = 640;
const STEPS_PER_FIGURE = 10;
const PER_ROW = 5;
const LANES = [
  ['customer', 'Customer / contractor'],
  ['both', 'Customer & utility'],
  ['utility', 'Utility'],
  ['authority', 'Local authority / inspector'],
  ['', 'Actor not stated'],
] as const;
const BLUE = '#2DA9DE';
const DARK = '#1B7E97';
const GREY = '#6B6B6B';
const INK = '#222222';

const laneOf = (step: InterconnectionStep) =>
  LANES.some(([key]) => key === step.actor) ? (step.actor as string) : '';

const wrap = (text: string, chars: number) =>
  text.split(/\s+/).reduce<string[]>((lines, word) => {
    const last = lines[lines.length - 1];
    if (last && `${last} ${word}`.length <= chars) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(...(word.match(new RegExp(`.{1,${chars}}`, 'g')) || []));
    return lines;
  }, []);

export const reviewDaysNumber = (value?: string | null) => {
  if (!value || /week|month|year|hour/i.test(value)) return null;
  const match = value.match(/\d[\d,]*/);
  return match ? Number(match[0].replace(/,/g, '')) : null;
};

const Lines = ({ x, y, lines, size, color = INK, anchor = 'start', bold = false }: {
  x: number; y: number; lines: string[]; size: number; color?: string; anchor?: 'start' | 'middle' | 'end'; bold?: boolean;
}) => (
  <text x={x} y={y} fontSize={size} fill={color} textAnchor={anchor} fontWeight={bold ? 700 : 400}>
    {lines.map((line, i) => (
      <tspan key={i} x={x} dy={i === 0 ? 0 : size * 1.2}>{line}</tspan>
    ))}
  </text>
);

const Figure = ({ title, height, caption, children }: {
  title: string; height: number; caption: string; children: React.ReactNode;
}) => (
  <figure className="space-y-1">
    <div className="rounded-lg border bg-white p-2">
      <svg viewBox={`0 22 ${WIDTH} ${height - 22}`} width="100%" role="img" aria-label={title}>
        {children}
      </svg>
    </div>
    <figcaption className="text-xs text-center text-muted-foreground">{caption}</figcaption>
  </figure>
);

const ProcessFlowFigure = ({ steps, start, caption }: {
  steps: InterconnectionStep[]; start: number; caption: string;
}) => {
  const labelWidth = 108;
  const gap = 28;
  const size = 10;
  const slot = Math.min((WIDTH - labelWidth) / Math.min(steps.length, PER_ROW), 132);
  const boxWidth = slot - 18;
  const rows = Array.from({ length: Math.ceil(steps.length / PER_ROW) }, (_, i) =>
    steps.slice(i * PER_ROW, (i + 1) * PER_ROW));
  const texts = steps.map((step) => wrap(step.step || 'Not stated', Math.floor((boxWidth - 8) / (size * 0.52))));
  const laneHeight = Math.max(72, 44 + Math.max(...texts.map((lines) => lines.length)) * size * 1.2);
  const boxHeight = laneHeight - 14;

  let y = 24;
  const lanes: React.ReactNode[] = [];
  const boxes: { row: number; x: number; y: number }[] = [];
  const rowBottoms: number[] = [];
  rows.forEach((row, r) => {
    const middle: Record<string, number> = {};
    LANES.filter(([key]) => row.some((step) => laneOf(step) === key)).forEach(([key, label], i) => {
      lanes.push(
        <g key={`${r}-${key}`}>
          <rect x={0} y={y} width={WIDTH} height={laneHeight} fill={i % 2 ? '#FFFFFF' : '#F4F8FA'} />
          <line x1={0} x2={WIDTH} y1={y + laneHeight} y2={y + laneHeight} stroke="#D5DCE0" />
          <Lines x={4} y={y + laneHeight / 2 - (wrap(label, 16).length - 1) * 6 + 4}
            lines={wrap(label, 16)} size={10} color={DARK} bold />
        </g>,
      );
      middle[key] = y + laneHeight / 2;
      y += laneHeight;
    });
    rowBottoms.push(y);
    row.forEach((step, c) => boxes.push({ row: r, x: labelWidth + slot * c + slot / 2, y: middle[laneOf(step)] }));
    y += gap;
  });
  const footerTop = y - gap + 14;
  const inferred = steps.some((step) => step.actor_inferred);

  const connector = (from: (typeof boxes)[number], to: (typeof boxes)[number]) => {
    if (from.row !== to.row) {
      const middle = rowBottoms[from.row] + gap / 2;
      return `M${from.x} ${from.y + boxHeight / 2}V${middle}H${to.x}V${to.y - boxHeight / 2}`;
    }
    const bend = (from.x + to.x) / 2;
    return `M${from.x + boxWidth / 2} ${from.y}H${bend}V${to.y}H${to.x - boxWidth / 2}`;
  };

  return (
    <Figure title={caption} height={inferred ? footerTop + 6 : footerTop - 12} caption={caption}>
      <defs>
        <marker id="interconnection-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0 0L8 4L0 8z" fill={GREY} />
        </marker>
      </defs>
      {lanes}
      {boxes.slice(1).map((box, i) => (
        <path key={i} d={connector(boxes[i], box)} fill="none" stroke={GREY} markerEnd="url(#interconnection-arrow)" />
      ))}
      {boxes.map((box, i) => (
        <g key={i}>
          <rect x={box.x - boxWidth / 2} y={box.y - boxHeight / 2} width={boxWidth} height={boxHeight} rx={6}
            fill="#FFFFFF" stroke={BLUE} strokeWidth={1.3}
            strokeDasharray={steps[i].actor_inferred ? '4 3' : undefined} />
          <circle cx={box.x - boxWidth / 2 + 11} cy={box.y - boxHeight / 2 + 11} r={8} fill={DARK} />
          <Lines x={box.x - boxWidth / 2 + 11} y={box.y - boxHeight / 2 + 14} lines={[String(start + i + 1)]}
            size={9} color="#FFFFFF" anchor="middle" bold />
          <Lines x={box.x} y={box.y - ((texts[i].length - 1) * size * 1.2) / 2 + 12} lines={texts[i]}
            size={size} anchor="middle" />
        </g>
      ))}
      {inferred && (
        <Lines x={0} y={footerTop} size={9} color={GREY}
          lines={['Dashed outline: who performs the step is inferred from the source, not stated.']} />
      )}
    </Figure>
  );
};

export const ProcessFlowFigures = ({ steps, name }: { steps: InterconnectionStep[]; name: string }) => {
  const parts = Array.from({ length: Math.ceil(steps.length / STEPS_PER_FIGURE) }, (_, i) =>
    steps.slice(i * STEPS_PER_FIGURE, (i + 1) * STEPS_PER_FIGURE));
  return (
    <>
      {parts.map((part, i) => {
        const suffix = parts.length > 1 ? ` (part ${i + 1} of ${parts.length})` : '';
        return (
          <ProcessFlowFigure key={i} steps={part} start={i * STEPS_PER_FIGURE}
            caption={`Interconnection process ${name}${suffix}`} />
        );
      })}
    </>
  );
};

export const ReviewLevelsFigure = ({ levels, name }: { levels: InterconnectionLevel[]; name: string }) => {
  const days = levels.map((level) => reviewDaysNumber(level.review_days));
  const longest = Math.max(0, ...days.map((value) => value || 0));
  if (!longest) return null;

  const size = 10;
  const rows = levels.map((level) => [
    wrap(`${level.level || 'Not stated'}${level.size_limit ? ` (${level.size_limit})` : ''}`, 30),
    wrap(level.review_days || 'Not stated', 24),
    wrap(level.fee || 'Not stated', 24),
  ]);
  const heights = rows.map((row) => Math.max(36, Math.max(...row.map((lines) => lines.length)) * size * 1.2 + 14));
  const bottom = heights.reduce((total, height) => total + height, 44);
  let y = 44;

  return (
    <Figure title={`Interconnection review levels ${name}`}
      height={bottom + 18} caption={`Interconnection review levels ${name}`}>
      <Lines x={354} y={36} lines={['Review timeline']} size={11} color={DARK} bold />
      <Lines x={503} y={36} lines={['Application fee']} size={11} color={DARK} bold />
      {rows.map(([label, timeline, fee], i) => {
        const middle = y + heights[i] / 2;
        y += heights[i];
        const top = (lines: string[]) => middle - ((lines.length - 1) * size * 1.2) / 2 + 3;
        return (
          <g key={i}>
            <Lines x={170} y={top(label)} lines={label} size={size} anchor="end" />
            {days[i] ? <rect x={178} y={middle - 9} width={(160 * (days[i] as number)) / longest} height={18} fill={BLUE} /> : null}
            <Lines x={354} y={top(timeline)} lines={timeline} size={size} />
            <Lines x={503} y={top(fee)} lines={fee} size={size} />
          </g>
        );
      })}
      <line x1={178} x2={178} y1={44} y2={bottom} stroke={INK} />
      <Lines x={178} y={bottom + 12} lines={['Bar length: first stated number of days']} size={9} color={GREY} />
    </Figure>
  );
};
