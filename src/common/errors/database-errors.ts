import { AppError } from './app-error.js';

/**
 * Maps the PostgreSQL errors a request can cause into API errors. Anything else is returned
 * unchanged, so it reaches the problem filter as a 500 without leaking database detail.
 */
export function translateDatabaseError(error: unknown): unknown {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === '23505') {
    return new AppError(409, 'ALREADY_EXISTS', 'That record already exists.');
  }
  if (code === '23503') {
    return new AppError(
      422,
      'REFERENCE_NOT_FOUND',
      'A referenced record does not exist.',
    );
  }
  return error;
}
