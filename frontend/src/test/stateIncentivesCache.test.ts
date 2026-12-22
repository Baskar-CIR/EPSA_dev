/** The incentives responses are pack-gated: one user's must never be served to the next on the same tab. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { apiGet, auth } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  auth: { currentUser: null as { uid: string } | null },
}));
vi.mock('@/lib/api', () => ({ apiClient: { get: apiGet } }));
vi.mock('@/lib/firebase', () => ({ auth }));

import {
  clearIncentivesCache,
  fetchIncentivesGeojson,
  fetchStatePrograms,
  loadedStatePrograms,
} from '@/components/map/stateIncentives';

const programs = { state_code: 'TX', state_name: 'Texas', technologies: ['solar', 'bess'], programs: [], message: null };
const signIn = (uid: string) => (auth.currentUser = { uid });
const signOut = () => {
  auth.currentUser = null;
  clearIncentivesCache();
};

describe('incentives cache', () => {
  beforeEach(() => {
    signOut();
    apiGet.mockReset();
    apiGet.mockResolvedValue({ data: programs });
    signIn('user-a');
  });

  it('keeps one response per user session', async () => {
    await fetchIncentivesGeojson();
    await fetchIncentivesGeojson();
    await fetchStatePrograms('TX', 'solar');
    await fetchStatePrograms('tx', 'bess');
    expect(apiGet).toHaveBeenCalledTimes(2);
    expect(loadedStatePrograms('TX', 'solar')).toBeDefined();
  });

  it('is emptied on sign-out, even when the same user returns', async () => {
    await fetchIncentivesGeojson();
    await fetchStatePrograms('TX', 'solar');
    signOut();
    signIn('user-a');
    expect(loadedStatePrograms('TX', 'solar')).toBeUndefined();
    await fetchIncentivesGeojson();
    await fetchStatePrograms('TX', 'solar');
    expect(apiGet).toHaveBeenCalledTimes(4);
  });

  it('is not shared when the user changes without a sign-out event', async () => {
    await fetchIncentivesGeojson();
    await fetchStatePrograms('TX', 'solar');
    signIn('user-b');
    expect(loadedStatePrograms('TX', 'solar')).toBeUndefined();
    apiGet.mockRejectedValue(new Error('403'));
    await expect(fetchIncentivesGeojson()).rejects.toThrow('403');
    await expect(fetchStatePrograms('TX', 'solar')).rejects.toThrow('403');
  });

  it('is not refilled by a request that finishes after sign-out', async () => {
    let finish!: (value: unknown) => void;
    apiGet.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const pending = fetchStatePrograms('TX', 'solar');
    signOut();
    signIn('user-b');
    finish({ data: programs });
    await pending;
    expect(loadedStatePrograms('TX', 'solar')).toBeUndefined();
    await fetchStatePrograms('TX', 'solar');
    expect(apiGet).toHaveBeenCalledTimes(2);
  });
});
