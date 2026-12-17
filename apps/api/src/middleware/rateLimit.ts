import { setTimeout as after } from 'node:timers/promises';
import {
  Router,
  type ErrorRequestHandler,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { loginSchema } from '@bifrost/shared';
import { getConfig } from '../config/env';
import { providers } from '../context';
import { RateLimitBucket } from '../db/models';
import { hmacSha256Hex } from '../lib/crypto';
import { isDuplicateKeyError, tooManyRequests } from '../lib/errors';
import { logger } from '../lib/logger';
import { requestIp } from '../modules/auth/requestContext';

/**
 * Rate limits: fixed windows of one minute, counted in MongoDB. Several processes or serverless
 * instances answer at the same time, and a counter in memory would give each of them a limit of its
 * own. The key of a counter contains the start of its window, so counting is one atomic update and
 * old counters expire by themselves.
 *
 * A limit protects the service and must not be the reason why it is down. If the request cannot be
 * counted, it is allowed and the failure is logged.
 */

const WINDOW_MS = 60_000;
/** A slow database must not add its whole timeout to every request. */
const COUNT_WITHIN_MS = 2_000;

interface Limit {
  name: string;
  perMinute: number;
  /** First sentence of the answer. The second one says when to try again. */
  message: string;
}

const API: Limit = { name: 'api', perMinute: 600, message: 'Too many requests.' };
const SIGN_IN: Limit = {
  name: 'sign-in',
  perMinute: 20,
  message: 'Too many attempts from this address.',
};
const ACCOUNT: Limit = {
  name: 'account',
  perMinute: 10,
  message: 'Too many attempts to sign in to this account.',
};
const TOKEN_CHECK: Limit = {
  name: 'token-check',
  perMinute: 10,
  message: 'Too many tokens tried in a short time.',
};

async function count(limit: Limit, caller: string, windowStart: number): Promise<number> {
  const add = () =>
    RateLimitBucket.findOneAndUpdate(
      { key: `${limit.name}:${caller}:${windowStart}` },
      { $inc: { count: 1 }, $setOnInsert: { resetAt: new Date(windowStart + WINDOW_MS) } },
      { upsert: true, returnDocument: 'after' },
    ).lean();
  // Two first requests of a window may both want to insert. The second one then counts up.
  const counted = add().catch((err: unknown) => {
    if (isDuplicateKeyError(err)) return add();
    throw err;
  });
  const bucket = await Promise.race([counted, after(COUNT_WITHIN_MS, null, { ref: false })]);
  if (!bucket) throw new Error('the counter did not answer in time');
  return bucket.count;
}

/** Counts this request for `caller` and refuses it when the limit of the current minute is used up. */
async function enforce(res: Response, limit: Limit, caller: string): Promise<void> {
  if (!getConfig().RATE_LIMIT_ENABLED) return;
  const now = providers().now().getTime();
  const windowStart = now - (now % WINDOW_MS);
  let used: number;
  try {
    used = await count(limit, caller, windowStart);
  } catch (err) {
    logger.error({ err, limit: limit.name }, 'request not counted, rate limit not applied');
    return;
  }
  if (used <= limit.perMinute) return;
  const seconds = Math.max(1, Math.ceil((windowStart + WINDOW_MS - now) / 1000));
  res.setHeader('Retry-After', String(seconds));
  throw tooManyRequests(
    `${limit.message} Try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`,
  );
}

/** One IPv6 customer gets a whole /64 network, so its addresses count as one. */
const addressOf = (req: Request) => `ip:${ipKeyGenerator(requestIp(req) ?? 'unknown', 64)}`;

function callerOf(req: Request): string {
  const { auth } = req;
  if (!auth) return addressOf(req);
  return auth.kind === 'user' ? `user:${String(auth.userId)}` : `key:${String(auth.apiKeyId)}`;
}

/** Every API request, per user or API key. Needs `authenticate` before it. */
export const apiRateLimit: RequestHandler = async (req, res, next) => {
  await enforce(res, API, callerOf(req));
  next();
};

/**
 * Requests that fail before anyone knows who sent them, because the API key is wrong or the body is
 * not JSON, never reach `apiRateLimit`. They count for the address, otherwise they would be free.
 */
export const refusedRateLimit: ErrorRequestHandler = async (err, req, res, next) => {
  const status: unknown = (err as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && status < 500) await enforce(res, API, addressOf(req));
  next(err);
};

const signIn = Router();
signIn.post(['/login', '/register', '/refresh'], async (req, res, next) => {
  await enforce(res, SIGN_IN, addressOf(req));
  next();
});
signIn.post('/login', async (req, res, next) => {
  // Addresses are cheap to change, so guessing the password of one account is limited as well. The
  // counter is stored under a keyed hash, because it should not tell who signs in here.
  const email = loginSchema.shape.email.safeParse((req.body as { email?: unknown } | null)?.email);
  if (email.success) {
    await enforce(res, ACCOUNT, hmacSha256Hex(getConfig().jwtAccessSecret, email.data));
  }
  next();
});

/** Guessing passwords and creating accounts. Mount it where the routes of the auth module are. */
export const authRateLimit: RequestHandler = signIn;

/**
 * Connecting a token makes this server present it to GitHub or Vercel. Without a limit somebody
 * could test stolen tokens here until the providers stop answering this server at all.
 */
export const tokenCheckRateLimit: RequestHandler = async (req, res, next) => {
  await enforce(res, TOKEN_CHECK, `org:${String(req.auth?.organizationId)}`);
  next();
};
