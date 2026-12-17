import type { CookieOptions, Response } from 'express';
import { getConfig } from '../../config/env';
import { ACCESS_COOKIE, CSRF_COOKIE } from './tokens';

/**
 * Single-cookie setters for flows that must not touch the refresh cookie.
 *
 * `setAuthCookies` (tokens.ts) writes all three cookies at once and needs the plaintext refresh
 * token, which the server only ever holds at login/refresh time. Switching organisation and
 * re-issuing a missing CSRF cookie only replace one cookie, so these mirror the exact attributes
 * (path, httpOnly, sameSite, secure, maxAge) used by tokens.ts — keeping them identical matters
 * because `clearAuthCookies` must be able to remove whatever was set here.
 */

const base = (): CookieOptions => ({
  httpOnly: true,
  secure: getConfig().cookieSecure,
  sameSite: 'lax',
});

export function setAccessCookie(res: Response, accessToken: string): void {
  res.cookie(ACCESS_COOKIE, accessToken, {
    ...base(),
    path: '/api',
    maxAge: getConfig().ACCESS_TOKEN_TTL_SECONDS * 1000,
  });
}

export function setCsrfCookie(res: Response, csrfToken: string): void {
  res.cookie(CSRF_COOKIE, csrfToken, {
    ...base(),
    httpOnly: false,
    path: '/',
    maxAge: getConfig().REFRESH_TOKEN_TTL_DAYS * 24 * 3600 * 1000,
  });
}

/** A CSRF cookie value we issued (base64url, at least 16 chars) — anything else is replaced. */
export function isUsableCsrfToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value);
}
