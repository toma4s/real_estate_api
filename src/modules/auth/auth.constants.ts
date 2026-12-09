/** Policy values from architecture Section 6 and api-spec Section 2. Change them here only. */
export const AUTH_POLICY = {
  passwordMinLength: 12,
  /** bcrypt uses at most 72 bytes of input. Longer passwords would be silently truncated. */
  passwordMaxBytes: 72,
  bcryptCostFactor: 12,
  lockAfterFailedAttempts: 10,
  lockDurationMinutes: 15,
  refreshIdleDays: 14,
  refreshAbsoluteDays: 30,
  emailVerificationHours: 24,
  passwordResetMinutes: 30,
} as const;

export const REFRESH_COOKIE_NAME = 'rt';
export const REFRESH_COOKIE_PATH = '/api/v1/auth';
export const SPA_REQUEST_HEADER = 'x-requested-with';
export const SPA_REQUEST_HEADER_VALUE = 'spa';

export const MAILER = Symbol('MAILER');
export const AUTH_REPOSITORY = Symbol('AUTH_REPOSITORY');
