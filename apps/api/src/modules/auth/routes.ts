import { Router, type Request, type Response } from 'express';
import { loginSchema, registerSchema, switchOrgSchema } from '@bifrost/shared';
import { getUser } from '../../middleware/auth';
import { isAppError } from '../../lib/errors';
import { parseBody } from '../../lib/validation';
import { recordAudit } from '../audit/service';
import { isUsableCsrfToken, setAccessCookie, setCsrfCookie } from './cookies';
import { requestIp, requestUserAgent } from './requestContext';
import {
  ACCESS_COOKIE,
  CSRF_COOKIE,
  REFRESH_COOKIE,
  clearAuthCookies,
  newCsrfToken,
  setAuthCookies,
  verifyAccessToken,
} from './tokens';
import {
  buildMe,
  login,
  logout,
  refreshSession,
  registerAccount,
  switchOrganization,
  type ClientInfo,
} from './service';

/**
 * /api/v1/auth — browser sessions.
 *
 * Cookies carry the session (httpOnly access + refresh tokens, readable CSRF token); response
 * bodies never contain a token other than the CSRF value the SPA must echo back. Failed refreshes
 * clear every auth cookie so a broken session cannot loop. Brute-force protection for
 * login/register/refresh is applied in app.ts (authRateLimit).
 */
export const authRouter: Router = Router();

const clientInfo = (req: Request): ClientInfo => ({
  userAgent: requestUserAgent(req),
  ip: requestIp(req),
});

const cookie = (req: Request, name: string): string | undefined => {
  const value: unknown = req.cookies?.[name];
  return typeof value === 'string' && value ? value : undefined;
};

authRouter.post('/register', async (req, res) => {
  const input = parseBody(req, registerSchema);
  const result = await registerAccount(input, clientInfo(req));
  setAuthCookies(res, result.tokens);
  res.status(201).json(result.me);
});

authRouter.post('/login', async (req, res) => {
  const input = parseBody(req, loginSchema);
  const result = await login(input, clientInfo(req));
  setAuthCookies(res, result.tokens);
  res.json(result.me);
});

authRouter.post('/refresh', async (req: Request, res: Response) => {
  const existingCsrf = cookie(req, CSRF_COOKIE);
  try {
    const result = await refreshSession(
      cookie(req, REFRESH_COOKIE),
      clientInfo(req),
      isUsableCsrfToken(existingCsrf) ? existingCsrf : null,
    );
    setAuthCookies(res, result.tokens);
    res.json(result.me);
  } catch (err) {
    if (isAppError(err) && err.status === 401) clearAuthCookies(res);
    throw err;
  }
});

authRouter.post('/logout', async (req, res) => {
  const claims = verifyAccessToken(cookie(req, ACCESS_COOKIE));
  const ended = await logout({
    refreshToken: cookie(req, REFRESH_COOKIE),
    access: claims ? { userId: claims.sub, familyId: claims.sid } : null,
  });
  if (ended) {
    await recordAudit({
      organizationId: ended.organizationId,
      action: 'auth.logout',
      actor: {
        type: 'user',
        id: String(ended.userId),
        name: req.auth?.kind === 'user' ? req.auth.name : null,
      },
      target: { type: 'session_family', id: ended.familyId },
      metadata: {},
      ip: requestIp(req),
    });
  }
  clearAuthCookies(res);
  res.status(204).end();
});

authRouter.get('/me', async (req, res) => {
  const user = getUser(req);
  let csrf = cookie(req, CSRF_COOKIE);
  if (!isUsableCsrfToken(csrf)) {
    csrf = newCsrfToken();
    setCsrfCookie(res, csrf);
  }
  res.json(await buildMe(user.userId, user.organizationId, csrf));
});

authRouter.post('/switch-org', async (req, res) => {
  const user = getUser(req);
  const { organizationId } = parseBody(req, switchOrgSchema);
  const claims = verifyAccessToken(cookie(req, ACCESS_COOKIE));
  let csrf = cookie(req, CSRF_COOKIE);
  if (!isUsableCsrfToken(csrf)) {
    csrf = newCsrfToken();
    setCsrfCookie(res, csrf);
  }
  const previous = String(user.organizationId);
  const result = await switchOrganization(user, organizationId, claims?.sid ?? '', csrf);
  setAccessCookie(res, result.accessToken);
  await recordAudit({
    organizationId: result.me.activeOrganizationId,
    action: 'auth.switch_org',
    actor: { type: 'user', id: String(user.userId), name: user.name },
    target: { type: 'organization', id: result.me.activeOrganizationId },
    metadata: { from: previous },
    ip: requestIp(req),
  });
  res.json(result.me);
});
