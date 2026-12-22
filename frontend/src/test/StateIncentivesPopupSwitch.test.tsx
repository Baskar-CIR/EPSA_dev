import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const apiGet = vi.fn();
vi.mock('@/lib/api', () => ({ apiClient: { get: (...a: unknown[]) => apiGet(...a) } }));
vi.mock('@/lib/firebase', () => ({ auth: { currentUser: { uid: 'user-a' } } }));

import { StateIncentivesLargePopup } from '@/components/map/popup/StateIncentivesLargePopup';
import { clearIncentivesCache, programsForTechnology, type StatePrograms } from '@/components/map/stateIncentives';

const program = (name: string, technology: string) => ({
  name, technology, incentive_type: null, status: null, website: null, columns: {}, raw_data: {},
});

// What /map/programs?state=CO&technology=solar&technology=bess returns
const colorado: StatePrograms = {
  state_code: 'CO',
  state_name: 'Colorado',
  technologies: ['solar', 'bess'],
  programs: [program('Solar Rebate', 'Solar'), program('Storage Grant', 'BESS'), program('Both Credit', 'Solar + BESS')],
  message: null,
};

describe('programsForTechnology', () => {
  it('keeps the programs labelled with that technology or Solar + BESS', () => {
    expect(programsForTechnology(colorado, 'solar').programs.map((p) => p.name)).toEqual(['Solar Rebate', 'Both Credit']);
    expect(programsForTechnology(colorado, 'bess').programs.map((p) => p.name)).toEqual(['Storage Grant', 'Both Credit']);
    expect(programsForTechnology(colorado, 'bess').technologies).toEqual(['bess']);
  });
});

describe('State Incentives popup Solar/BESS switch', () => {
  afterEach(cleanup);

  beforeEach(() => {
    clearIncentivesCache();
    apiGet.mockReset();
    apiGet.mockResolvedValue({ data: colorado });
  });

  it('loads Solar and BESS in one request, so switching needs none', async () => {
    render(<StateIncentivesLargePopup target={{ stateCode: 'CO', stateName: 'Colorado' }} onClose={() => {}} />);
    expect(await screen.findByRole('button', { name: /Solar Rebate/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Storage Grant/ })).toBeNull();

    expect(apiGet).toHaveBeenCalledTimes(1);
    const [url, opts] = apiGet.mock.calls[0];
    expect(url).toBe('/state-incentives/map/programs');
    expect(opts.params).toEqual({ state: 'CO', technology: ['solar', 'bess'] });
    expect(opts.paramsSerializer).toEqual({ indexes: null }); // technology=solar&technology=bess

    fireEvent.click(screen.getByRole('button', { name: 'BESS' }));
    // shown straight away from the same response, no "Loading programs…" in between
    expect(screen.getByRole('button', { name: /Storage Grant/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Both Credit/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Solar Rebate/ })).toBeNull();
    expect(screen.queryByText('Loading programs…')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Solar' }));
    expect(screen.getByRole('button', { name: /Solar Rebate/ })).toBeTruthy();
    expect(apiGet).toHaveBeenCalledTimes(1); // still the one request
  });

  it('reopening the same state makes no request', async () => {
    const first = render(<StateIncentivesLargePopup target={{ stateCode: 'CO', stateName: 'Colorado' }} onClose={() => {}} />);
    await screen.findByRole('button', { name: /Solar Rebate/ });
    first.unmount();
    render(<StateIncentivesLargePopup target={{ stateCode: 'co', stateName: 'Colorado' }} onClose={() => {}} />);
    expect(screen.getByRole('button', { name: /Solar Rebate/ })).toBeTruthy();
    expect(apiGet).toHaveBeenCalledTimes(1);
  });

  it('retries after a failed load', async () => {
    apiGet.mockRejectedValueOnce(new Error('network'));
    const { unmount } = render(<StateIncentivesLargePopup target={{ stateCode: 'CO', stateName: 'Colorado' }} onClose={() => {}} />);
    expect(await screen.findByText(/Could not load incentive programs/)).toBeTruthy();
    unmount();
    render(<StateIncentivesLargePopup target={{ stateCode: 'CO', stateName: 'Colorado' }} onClose={() => {}} />);
    expect(await screen.findByRole('button', { name: /Solar Rebate/ })).toBeTruthy();
    expect(apiGet).toHaveBeenCalledTimes(2);
  });
});
