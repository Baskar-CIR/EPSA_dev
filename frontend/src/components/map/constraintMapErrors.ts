export const CONSTRAINT_MAP_FAILED_MESSAGE =
  'Failed to generate constraint map. Please try again.';

export const CONSTRAINT_MAP_TIMEOUT_MESSAGE =
  'Generation timed out. Please try with a smaller area or contact support.';

export const CONSTRAINT_MAP_LARGE_AREA_TIMEOUT_MESSAGE =
  'Generation timed out due to large area size. Please try with a smaller area.';

export const CONSTRAINT_MAP_TOO_LARGE_MESSAGE =
  'Area too large to process. Please try with a smaller area.';

export function constraintFailedUserMessage(constraintType: string): string {
  const label = constraintType.trim() || 'constraint';
  return `Failed to generate ${label}`;
}

export function constraintMapUserErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return CONSTRAINT_MAP_FAILED_MESSAGE;
  }

  if (error.name === 'AbortError') {
    return CONSTRAINT_MAP_TIMEOUT_MESSAGE;
  }

  const message = error.message.toLowerCase();
  if (message.includes('timeout') || message.includes('timed out')) {
    return CONSTRAINT_MAP_LARGE_AREA_TIMEOUT_MESSAGE;
  }
  if (message.includes('memory') || message.includes('too large')) {
    return CONSTRAINT_MAP_TOO_LARGE_MESSAGE;
  }

  return CONSTRAINT_MAP_FAILED_MESSAGE;
}

export function constraintMapProgressMessage(
  status: unknown,
  constraintType: unknown,
  message: unknown,
): string {
  if (status === 'error') {
    return CONSTRAINT_MAP_FAILED_MESSAGE;
  }
  if (status === 'constraint_failed') {
    return constraintFailedUserMessage(
      typeof constraintType === 'string' ? constraintType : '',
    );
  }
  return typeof message === 'string' ? message : '';
}
