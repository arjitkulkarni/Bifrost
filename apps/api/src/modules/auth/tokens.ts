import type { CookieOptions, Response } from 'express';
import jwt from 'jsonwebtoken';
import { getConfig } from '../../config/env';
import { randomToken } from '../../lib/crypto';

/**
 * Session token primitives shared by the auth routes and the authentication middleware.
 *
 * - Access token: short-lived HS256 JWT in an httpOnly cookie, scoped to `/api`.
 * - Refresh token: opaque random string in an httpOnly cookie scoped to `/api/v1/auth`;
 *   only its SHA-256 is stored (Session.tokenHash). Rotated on every refresh.
 * - CSRF token: random value in a readable cookie; the SPA echoes it in `X-Bifrost-CSRF`
 *   on every state-changing request (double-submit pattern).
 */

export const ACCESS_COOKIE = 'bf_at';
export const REFRESH_COOKIE = 'bf_rt';
export const CSRF_COOKIE = 'bf_csrf';
export const CSRF_HEADER = 'x-bifrost-csrf';

const ISSUER = 'bifrost';
const AUDIENCE = 'bifrost-web';

export interface AccessClaims {
  sub: string; // user id
  org: string; // active organisation id
  sid: string; // session family id
}

export function signAccessToken(claims: AccessClaims): string {
  const cfg = getConfig();
  return jwt.sign({ org: claims.org, sid: claims.sid }, cfg.jwtAccessSecret, {
    algorithm: 'HS256',
    subject: claims.sub,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: cfg.ACCESS_TOKEN_TTL_SECONDS,
  });
}

/** Returns the claims, or null when the token is missing, malformed, expired or forged. */
export function verifyAccessToken(token: string | undefined): AccessClaims | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, getConfig().jwtAccessSecret, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    if (typeof payload === 'string' || !payload.sub || typeof payload.org !== 'string') return null;
    return { sub: payload.sub, org: payload.org, sid: String(payload.sid ?? '') };
  } catch {
    return null;
  }
}

const baseCookie = (): CookieOptions => ({
  httpOnly: true,
  secure: getConfig().cookieSecure,
  sameSite: 'lax',
});

export function setAuthCookies(
  res: Response,
  tokens: { accessToken: string; refreshToken: string; csrfToken: string },
) {
  const cfg = getConfig();
  const refreshMaxAge = cfg.REFRESH_TOKEN_TTL_DAYS * 24 * 3600 * 1000;
  res.cookie(ACCESS_COOKIE, tokens.accessToken, {
    ...baseCookie(),
    path: '/api',
    maxAge: cfg.ACCESS_TOKEN_TTL_SECONDS * 1000,
  });
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    ...baseCookie(),
    path: '/api/v1/auth',
    maxAge: refreshMaxAge,
  });
  res.cookie(CSRF_COOKIE, tokens.csrfToken, {
    ...baseCookie(),
    httpOnly: false,
    path: '/',
    maxAge: refreshMaxAge,
  });
}

export function clearAuthCookies(res: Response) {
  res.clearCookie(ACCESS_COOKIE, { ...baseCookie(), path: '/api' });
  res.clearCookie(REFRESH_COOKIE, { ...baseCookie(), path: '/api/v1/auth' });
  res.clearCookie(CSRF_COOKIE, { ...baseCookie(), httpOnly: false, path: '/' });
}

export const newRefreshToken = () => randomToken(32);
export const newCsrfToken = () => randomToken(24);
