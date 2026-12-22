import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

import { useAllSections } from '@/hooks/useAllSections';
import type { ReportManifest } from '@/hooks/useReportManifest';

const getCachedSection = vi.fn();
const setCachedSection = vi.fn(async () => undefined);
const apiGet = vi.fn();

vi.mock('@/lib/reportSectionCache', () => ({
  getCachedSection: (...args: unknown[]) => getCachedSection(...args),
  setCachedSection: (...args: unknown[]) => setCachedSection(...args),
}));

vi.mock('@/lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
  },
}));

const JOB_ID = 'job-bess';
const BESS_URL = 'https://signed.example/distribution-bess.png';
const SOLAR_URL = 'https://signed.example/distribution.png';

const manifest: ReportManifest = {
  project_id: 'proj-1',
  project_type: 'bess',
  sections_available: ['electrical'],
  section_urls: {},
  screenshot_urls: {},
  legacy: false,
  section_screenshots: {
    electrical: {
      screenshot_url: SOLAR_URL,
      screenshots: {
        distribution: SOLAR_URL,
        'distribution-bess': BESS_URL,
      },
    },
  },
};

afterEach(() => {
  cleanup();
  getCachedSection.mockReset();
  setCachedSection.mockReset();
  apiGet.mockReset();
});

describe('useAllSections screenshots', () => {
  it('uses manifest screenshots when a fresh cache entry has none', async () => {
    getCachedSection.mockResolvedValue({
      section: { data: { bess_distribution_1mi: { features: [] } }, timing: { time_taken: 0, status: 'completed' } },
      screenshotUrl: null,
      screenshots: {},
      cachedAt: Date.now(),
    });

    const { result } = renderHook(() => useAllSections(JOB_ID, manifest));

    await waitFor(() => {
      expect(result.current.allSections.electrical?.screenshots['distribution-bess']).toBe(BESS_URL);
    });
    expect(result.current.allSections.electrical.screenshots.distribution).toBe(SOLAR_URL);
    expect(result.current.allSections.electrical.screenshotUrl).toBe(SOLAR_URL);
    expect(apiGet).not.toHaveBeenCalled();
  });

  it('uses manifest screenshots when the section response omits them', async () => {
    getCachedSection.mockResolvedValue(null);
    apiGet.mockResolvedValue({
      data: {
        data: { bess_distribution_1mi: { features: [] } },
        screenshot_url: null,
        screenshots: {},
      },
    });

    const { result } = renderHook(() => useAllSections(JOB_ID, manifest));

    await waitFor(() => {
      expect(result.current.allSections.electrical?.screenshots['distribution-bess']).toBe(BESS_URL);
    });
    expect(apiGet).toHaveBeenCalledWith(`/reports/jobs/${JOB_ID}/sections/electrical`);
    expect(setCachedSection).toHaveBeenCalled();
  });
});
