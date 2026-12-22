import { describe, expect, it } from 'vitest';
import {
  CONSTRAINT_MAP_FAILED_MESSAGE,
  CONSTRAINT_MAP_LARGE_AREA_TIMEOUT_MESSAGE,
  CONSTRAINT_MAP_TIMEOUT_MESSAGE,
  CONSTRAINT_MAP_TOO_LARGE_MESSAGE,
  constraintFailedUserMessage,
  constraintMapProgressMessage,
  constraintMapUserErrorMessage,
} from '@/components/map/constraintMapErrors';

describe('constraint map user-facing errors', () => {
  it('does not surface raw exception text', () => {
    expect(constraintMapUserErrorMessage(new Error('HTTP error! status: 500'))).toBe(
      CONSTRAINT_MAP_FAILED_MESSAGE,
    );
    expect(constraintMapUserErrorMessage(new TypeError('Cannot read properties of undefined'))).toBe(
      CONSTRAINT_MAP_FAILED_MESSAGE,
    );
    expect(
      constraintMapUserErrorMessage(
        new Error('Database connection failed: password authentication failed'),
      ),
    ).toBe(CONSTRAINT_MAP_FAILED_MESSAGE);
  });

  it('keeps the fixed timeout and size messages', () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    expect(constraintMapUserErrorMessage(abortError)).toBe(CONSTRAINT_MAP_TIMEOUT_MESSAGE);
    expect(
      constraintMapUserErrorMessage(new Error('Generation timed out - no progress for 5 minutes')),
    ).toBe(CONSTRAINT_MAP_LARGE_AREA_TIMEOUT_MESSAGE);
    expect(constraintMapUserErrorMessage(new Error('Area too large to process'))).toBe(
      CONSTRAINT_MAP_TOO_LARGE_MESSAGE,
    );
  });

  it('uses a fixed message for a failed constraint instead of the SSE text', () => {
    expect(constraintFailedUserMessage('federalWetlands')).toBe(
      'Failed to generate federalWetlands',
    );
    expect(
      constraintMapProgressMessage(
        'constraint_failed',
        'roads',
        'Failed to generate roads: relation "public.us_roads" does not exist',
      ),
    ).toBe('Failed to generate roads');
    expect(
      constraintMapProgressMessage('error', undefined, 'Error: traceback details'),
    ).toBe(CONSTRAINT_MAP_FAILED_MESSAGE);
    expect(
      constraintMapProgressMessage('processing', undefined, 'Validating AOI geometry...'),
    ).toBe('Validating AOI geometry...');
  });
});
