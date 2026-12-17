import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { Types } from 'mongoose';
import { ROLE_RANK, type ApiKeyScope, type Role } from '@bifrost/shared';
import { ApiKey, Membership, User } from '../db/models';
import { AppError, forbidden, unauthorized } from '../lib/errors';
import { safeEqual, sha256Hex } from '../lib/crypto';
import {
  ACCESS_COOKIE,
  CSRF_COOKIE,
  CSRF_HEADER,
  REFRESH_COOKIE,
  verifyAccessToken,
} from '../modules/auth/tokens';
import type { AuthContext } from '../types/express';

/**
 * Authentication & authorisation.
 *
 * `authenticate` runs on every /api/v1 request and resolves either a browser session (access
 * cookie) or a machine API key (`Authorization: Bearer bfk_...`). The membership is re-read on
 * every request so role changes and removals take effect immediately, not at token expiry.
 */

export const API_KEY_PREFIX = 'bfk_';

async function fromApiKey(raw: string): Promise<AuthContext | null> {
  if (!raw.startsWith(API_KEY_PREFIX)) return null;
  const key = await ApiKey.findOne({ keyHash: sha256Hex(raw), revokedAt: null }).lean();
  if (!key) return null;
  if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) return null;
  // Throttle lastUsedAt writes to once a minute per key.
  if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) {
    void ApiKey.updateOne({ _id: key._id }, { $set: { lastUsedAt: new Date() } }).catch(
      () => undefined,
    );
  }
  return {
    kind: 'api_key',
    apiKeyId: key._id,
    organizationId: key.organizationId,
    name: key.name,
    scopes: key.scopes,
  };
}

async function fromSession(token: string | undefined): Promise<AuthContext | null> {
  const claims = verifyAccessToken(token);
  if (!claims || !Types.ObjectId.isValid(claims.sub) || !Types.ObjectId.isValid(claims.org))
    return null;
  const [membership, user] = await Promise.all([
    Membership.findOne({ userId: claims.sub, organizationId: claims.org }).lean(),
    User.findById(claims.sub).select('name email').lean(),
  ]);
  if (!membership || !user) return null;
  return {
    kind: 'user',
    userId: user._id,
    organizationId: membership.organizationId,
    role: membership.role,
    name: user.name,
    email: user.email,
  };
}

export const authenticate: RequestHandler = async (req, _res, next) => {
  try {
    const header = req.headers.authorization;
    if (header?.startsWith('Bearer ')) {
      const ctx = await fromApiKey(header.slice(7).trim());
      if (!ctx) throw unauthorized('Invalid or revoked API key');
      req.auth = ctx;
    } else {
      req.auth = (await fromSession(req.cookies?.[ACCESS_COOKIE])) ?? undefined;
    }
    next();
  } catch (err) {
    next(err);
  }
};

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Double-submit CSRF check for cookie-authenticated, state-changing requests. Requests that
 * carry an API key are not cookie-authenticated and are exempt; so are unauthenticated
 * requests to login/register (there is no session to ride).
 */
export const csrfProtection: RequestHandler = (req, _res, next) => {
  if (!UNSAFE.has(req.method)) return next();
  if (req.headers.authorization?.startsWith('Bearer ')) return next();
  const hasSessionCookie = Boolean(req.cookies?.[ACCESS_COOKIE] || req.cookies?.[REFRESH_COOKIE]);
  if (!hasSessionCookie) return next();
  const cookie = req.cookies?.[CSRF_COOKIE];
  const header = req.get(CSRF_HEADER);
  if (typeof cookie !== 'string' || typeof header !== 'string' || !safeEqual(cookie, header)) {
    return next(forbidden('Missing or invalid CSRF token'));
  }
  next();
};

/** The organisation that a browser tab shows. */
export const ORGANIZATION_HEADER = 'x-bifrost-organization';

/**
 * The tabs of a browser share one session, and switching the organisation in one of them switches
 * it for all. A tab that names the organisation it shows is therefore refused when another one is
 * active: it would read, or worse change, something else than what the person is looking at.
 */
export const sameOrganization: RequestHandler = (req, _res, next) => {
  const shown = req.get(ORGANIZATION_HEADER);
  const isSame = !shown || req.auth?.kind !== 'user' || shown === String(req.auth.organizationId);
  if (isSame) return next();
  next(
    new AppError(
      409,
      'organization_changed',
      'Another organisation is active now. Reload the page to see it.',
    ),
  );
};

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth) return next(unauthorized());
  next();
}

/** Browser users only, with at least `min` role in the active organisation. */
export function requireRole(min: Role): RequestHandler {
  return (req, _res, next) => {
    const auth = req.auth;
    if (!auth) return next(unauthorized());
    if (auth.kind !== 'user') return next(forbidden('This action requires a signed-in user'));
    if (ROLE_RANK[auth.role] < ROLE_RANK[min])
      return next(forbidden(`Requires the ${min} role or higher`));
    next();
  };
}

/** Users with at least `minRole`, or API keys holding `scope`. Used by n8n-facing endpoints. */
export function requireRoleOrScope(minRole: Role, scope: ApiKeyScope): RequestHandler {
  return (req, _res, next) => {
    const auth = req.auth;
    if (!auth) return next(unauthorized());
    if (auth.kind === 'api_key') {
      return auth.scopes.includes(scope)
        ? next()
        : next(forbidden(`API key lacks the ${scope} scope`));
    }
    if (ROLE_RANK[auth.role] < ROLE_RANK[minRole])
      return next(forbidden(`Requires the ${minRole} role or higher`));
    next();
  };
}

/** The authenticated context; call only behind requireAuth/requireRole. */
export function getAuth(req: Request): AuthContext {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

/** The authenticated *user*; throws 403 for API keys. */
export function getUser(req: Request): Extract<AuthContext, { kind: 'user' }> {
  const auth = getAuth(req);
  if (auth.kind !== 'user') throw forbidden('This action requires a signed-in user');
  return auth;
}

/** Audit actor for the current request. */
export function actorOf(req: Request) {
  const auth = req.auth;
  if (!auth) return { type: 'system' as const, id: null, name: null };
  return auth.kind === 'user'
    ? { type: 'user' as const, id: String(auth.userId), name: auth.name }
    : { type: 'api_key' as const, id: String(auth.apiKeyId), name: auth.name };
}
