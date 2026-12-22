import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { TabProvider } from '@/components/report/contexts/TabContext';
import { EnvironmentalDueDiligence } from '@/components/report/sections_chunked/EnvironmentalDueDiligence';
import type { EnvironmentalAnalysisData } from '@/components/report/types/reportSectionTypes';

afterEach(cleanup);

const baseData = {
  federal_wetlands_analysis: { analysis_summary: 'Federal wetlands summary' },
  land_cover_analysis: { analysis_summary: 'Land cover summary' },
} as EnvironmentalAnalysisData;

function renderSection(data: EnvironmentalAnalysisData) {
  return render(
    <TabProvider>
      <EnvironmentalDueDiligence data={data} />
    </TabProvider>,
  );
}

describe('Cropland tab availability', () => {
  it('hides Cropland on reports that have no cropland_analysis', () => {
    renderSection(baseData);

    expect(screen.queryByRole('button', { name: 'Cropland' })).not.toBeInTheDocument();
    expect(screen.queryByText('Cropland analysis data is loading...')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Land Cover' })).toBeInTheDocument();
  });

  it('shows Cropland when the report includes cropland_analysis', async () => {
    const user = userEvent.setup();
    renderSection({
      ...baseData,
      cropland_analysis: {
        total_acres: 12,
        classes: [],
        features: [],
        analysis_summary: 'Corn is the dominant class.',
      },
    });

    await user.click(screen.getByRole('button', { name: 'Cropland' }));
    expect(screen.getByText('Corn is the dominant class.')).toBeInTheDocument();
    expect(screen.queryByText('Cropland analysis data is loading...')).not.toBeInTheDocument();
  });
});
