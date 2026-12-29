import '@testing-library/jest-dom/vitest';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { FinancialIncentives } from '@/components/report/sections_chunked/FinancialIncentives';
import type { ReapScreeningResult } from '@/components/report/components/ReapScreening';
import { TabProvider } from '@/components/report/contexts/TabContext';

const REAP_URL = 'https://www.rd.usda.gov/programs-services/energy-programs/reap#overview';
const NO_AREAS = { type: 'FeatureCollection', features: [] };

const screening = (overrides: Partial<ReapScreeningResult> = {}): ReapScreeningResult => ({
  status: 'partial',
  label: 'Partial',
  title: 'Partially within ineligible area',
  text: 'Approximately 41.9% (15.93 acres) of the property lies within a USDA-mapped ineligible area.',
  content: [
    { heading: 'About REAP (Rural Energy for America Program)', text: 'The Rural Energy for America Program (REAP).' },
    {
      heading: 'REAP Program Overview',
      columns: ['Program Criteria', 'Eligibility Details'],
      rows: [['Federal share', 'Up to 25% of project cost']],
    },
    { heading: 'Solar and storage restrictions', bullets: ['Standalone storage and storage retrofits are excluded.'] },
    {
      heading: 'Source and disclaimer',
      lines: [
        { text: 'The information is obtained from the official website of the USDA.' },
        { text: 'Official Reference:', link: { text: 'USDA Rural Energy for America Program (REAP)', url: REAP_URL } },
      ],
    },
  ],
  ...overrides,
});

const openTab = (reapScreening?: ReapScreeningResult, screenshots: Record<string, string> = {}) => {
  const data = { lowIncome: NO_AREAS, energyCommunity: NO_AREAS, opportunityZones: NO_AREAS, reapScreening };
  const view = render(
    <TabProvider>
      <FinancialIncentives data={data} screenshots={screenshots} />
    </TabProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'REAP Rural Area Screening' }));
  return view;
};

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollTo = vi.fn() as never;
});

afterEach(cleanup);

describe('REAP Rural Area Screening in the Financial Incentives report section', () => {
  it.each([
    ['Inside', 'Rural location criterion: not met'],
    ['Partial', 'Partially within ineligible area'],
    ['Verify', 'Verification required'],
    ['Outside', 'Rural location criterion: likely met'],
    ['Not assessed', 'Location not assessed'],
  ])('shows the %s result first in plain bold, above the common content', (label, title) => {
    const { container } = openTab(screening({ label, title }));
    const result = screen.getByTestId('reap-result');
    expect(result).toHaveTextContent(`${label} - ${title}`);
    expect(result).toHaveClass('font-bold');
    expect(result).not.toHaveAttribute('style');
    const text = container.textContent!;
    const order = [title, 'Approximately 41.9%', 'About REAP', 'Federal share', 'Source and disclaimer'];
    const positions = order.map((part) => text.indexOf(part));
    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('shows the program overview as the only table, under its name, without measured values', () => {
    openTab(screening());
    const table = screen.getByRole('table');
    expect(table.previousElementSibling).toHaveTextContent('REAP Program Overview');
    expect(screen.queryByText('Measured values')).not.toBeInTheDocument();
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Program Criteria', 'Eligibility Details']);
    expect(within(table).getByRole('row', { name: 'Federal share Up to 25% of project cost' })).toBeInTheDocument();
  });

  it('links the official reference to the USDA REAP page in a new tab', () => {
    openTab(screening());
    const link = screen.getByRole('link', { name: 'USDA Rural Energy for America Program (REAP)' });
    expect(link).toHaveAttribute('href', REAP_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.closest('p')).toHaveTextContent('Official Reference: USDA Rural Energy for America Program (REAP)');
  });

  it('shows the map with its legend when the report has a screenshot', () => {
    openTab(screening(), { 'reap-screening': 'https://example.test/map.jpg' });
    expect(screen.getByAltText('REAP Rural Area Screening Map')).toHaveAttribute('src', 'https://example.test/map.jpg');
    expect(screen.getByText('USDA-mapped ineligible area')).toBeInTheDocument();
  });

  it('asks for a new report when the open one was made before this check existed', () => {
    openTab(undefined);
    expect(screen.getByText(/Generate a new report to see the result/)).toBeInTheDocument();
    expect(screen.queryByTestId('reap-result')).not.toBeInTheDocument();
  });
});
