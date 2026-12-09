import type { Request, Response } from 'express';
import { AppError } from '../../../common/errors/app-error.js';
import {
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  SPA_REQUEST_HEADER,
  SPA_REQUEST_HEADER_VALUE,
} from '../auth.constants.js';
import type {
  RequestContext,
  SessionResult,
} from '../services/auth.service.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Client details recorded with sessions and audit events. */
export function requestContext(request: Request): RequestContext {
  const requestId = request.get('x-request-id');
  return {
    ipAddress: request.ip ?? null,
    userAgent: request.get('user-agent') ?? null,
    requestId: requestId && UUID_PATTERN.test(requestId) ? requestId : null,
  };
}

/**
 * Cookie-authenticated endpoints need two checks against cross-site requests:
 * a custom header that a plain HTML form cannot send, and an Origin on the allowlist.
 */
export function assertSpaRequest(
  request: Request,
  allowedOrigins: readonly string[],
): void {
  const origin = request.get('origin');
  const headerOk = request.get(SPA_REQUEST_HEADER) === SPA_REQUEST_HEADER_VALUE;
  if (!headerOk || !origin || !allowedOrigins.includes(origin)) {
    throw new AppError(
      403,
      'CSRF_CHECK_FAILED',
      'The request was not made by the application.',
    );
  }
}

export function setRefreshCookie(
  response: Response,
  session: SessionResult,
  secure: boolean,
): void {
  response.cookie(
    REFRESH_COOKIE_NAME,
    session.refreshToken,
    refreshCookieOptions(secure, session.refreshTokenMaxAgeSeconds * 1000),
  );
}

export function clearRefreshCookie(response: Response, secure: boolean): void {
  response.clearCookie(REFRESH_COOKIE_NAME, refreshCookieOptions(secure));
}

function refreshCookieOptions(secure: boolean, maxAgeMs?: number) {
  return {
    httpOnly: true,
    secure,
    sameSite: 'strict' as const,
    path: REFRESH_COOKIE_PATH,
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

/** Response body for sign-in and refresh. The refresh token is only in the cookie. */
export function toSessionResponse(session: SessionResult) {
  return {
    accessToken: session.accessToken,
    tokenType: session.tokenType,
    expiresIn: session.expiresIn,
    user: session.user,
  };
}
