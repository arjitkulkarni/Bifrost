import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { RateLimitBucket } from '../src/db/models';
import { drainBackground } from '../src/lib/background';
import { logger } from '../src/lib/logger';
import { apiKeyFor, failure, withKey } from './admin.support';
import { client, loginAs, resetDatabase, testApp } from './helpers';
import { fakes, resetFakes } from './setup';

/** The limits of 5.11, with a clock that the tests move. Addresses come from the trusted proxy. */

const ORG = '/api/v1/org';
const AUTH = '/api/v1/auth';
const START = new Date('2026-06-01T10:00:15.000Z');

const from = (address: string, path: string, body: object = {}) =>
  request(testApp()).post(`${AUTH}${path}`).set('X-Forwarded-For', address).send(body);
const login = (address: string, email: string) =>
  from(address, '/login', { email, password: 'wrong-password-1' });

/** Sends requests one after the other and returns the status of each. */
async function statuses(times: number, send: (i: number) => request.Test): Promise<number[]> {
  const result: number[] = [];
  for (let i = 0; i < times; i++) result.push((await send(i)).status);
  return result;
}

/** Pretends that the counters whose keys start like this have already reached `count`. */
const used = (prefix: string, count: number) =>
  RateLimitBucket.updateMany({ key: { $regex: `^${prefix}` } }, { $set: { count } });

beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  fakes.now = START;
  setConfigForTests({ RATE_LIMIT_ENABLED: 'true' });
});
afterEach(async () => {
  vi.restoreAllMocks();
  setConfigForTests({ RATE_LIMIT_ENABLED: 'false' });
  await drainBackground(5_000);
});

describe('the API limit', () => {
  it('turns a user away after 600 requests in one minute and says when to return', async () => {
    const user = await loginAs('viewer');
    expect((await client(user).get(ORG)).status).toBe(200);
    await used('api:user:', 599);
    expect((await client(user).get(ORG)).status).toBe(200);
    const res = await client(user).get(ORG);
    expect(failure(res, 429)).toBe('Too many requests. Try again in 45 seconds.');
    expect(res.headers['retry-after']).toBe('45');
    expect(res.headers['access-control-expose-headers']).toContain('Retry-After');
    expect(res.body.error.code).toBe('rate_limited');

    fakes.now = new Date('2026-06-01T10:00:59.990Z');
    expect((await client(user).get(ORG)).headers['retry-after']).toBe('1');
    fakes.now = new Date('2026-06-01T10:01:00.000Z');
    expect((await client(user).get(ORG)).status).toBe(200);
  });

  it('counts users, keys and addresses separately', async () => {
    const owner = await loginAs('owner');
    const colleague = await loginAs('viewer', { organizationId: owner.organizationId });
    const key = await apiKeyFor(owner, ['jobs:sweep']);
    const anonymous = () => request(testApp()).get(ORG).set('X-Forwarded-For', '203.0.113.9');
    await client(owner).get(ORG);
    await withKey(key, 'get', ORG);
    await anonymous();
    await used('api:', 600);
    expect((await client(owner).get(ORG)).status).toBe(429);
    expect((await withKey(key, 'get', ORG)).status).toBe(429);
    expect((await anonymous()).status).toBe(429);
    expect((await client(colleague).get(ORG)).status).toBe(200);
    expect((await request(testApp()).get(ORG).set('X-Forwarded-For', '203.0.113.10')).status).toBe(
      401,
    );
  });

  it('is not free for requests with a wrong key or a broken body', async () => {
    const guess = () =>
      request(testApp())
        .get(ORG)
        .set('X-Forwarded-For', '203.0.113.7')
        .set('Authorization', 'Bearer bfk_guess');
    const broken = () =>
      request(testApp())
        .post(ORG)
        .set('X-Forwarded-For', '203.0.113.7')
        .set('Content-Type', 'application/json')
        .send('{"a":');
    expect([(await guess()).status, (await broken()).status]).toEqual([401, 400]);
    expect((await RateLimitBucket.findOne().lean())!.count).toBe(2);
    await used('api:ip:203.0.113.7', 600);
    expect([(await guess()).status, (await broken()).status]).toEqual([429, 429]);
    // Whoever has a working key is not affected by somebody behind the same address.
    const owner = await loginAs('owner');
    expect((await client(owner).get(ORG).set('X-Forwarded-For', '203.0.113.7')).status).toBe(200);
  });

  it('counts every request of a burst', async () => {
    const user = await loginAs('viewer');
    const answers = await Promise.all(Array.from({ length: 40 }, () => client(user).get(ORG)));
    expect(new Set(answers.map((r) => r.status))).toEqual(new Set([200]));
    const buckets = await RateLimitBucket.find().lean();
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({
      count: 40,
      resetAt: new Date('2026-06-01T10:01:00.000Z'),
    });
  });
});

describe('the limits on signing in', () => {
  it('allow 20 attempts per minute and address on login, register and refresh together', async () => {
    expect(await statuses(8, (i) => login('198.51.100.1', `a${i}@example.test`))).not.toContain(
      429,
    );
    expect(await statuses(6, () => from('198.51.100.1', '/register'))).not.toContain(429);
    expect(await statuses(6, () => from('198.51.100.1', '/refresh'))).not.toContain(429);
    const res = await from('198.51.100.1', '/refresh/');
    expect(failure(res, 429)).toContain('Too many attempts from this address');
    expect(res.headers['retry-after']).toBe('45');
    expect((await login('198.51.100.1', 'new@example.test')).status).toBe(429);
    expect((await login('198.51.100.2', 'new@example.test')).status).toBe(401);
    // Signing out and reading the own account are no attempts to get in.
    expect((await from('198.51.100.1', '/logout')).status).toBe(204);
  });

  it('allow 10 attempts per minute and account, wherever they come from', async () => {
    const { email } = await loginAs('owner');
    const spelled = [email, email.toUpperCase(), ` ${email} `];
    const answers = await statuses(10, (i) => login(`198.51.100.${i}`, spelled[i % 3]!));
    expect(new Set(answers)).toEqual(new Set([401]));
    const res = await login('198.51.100.99', email);
    expect(failure(res, 429)).toContain('sign in to this account');
    expect((await login('198.51.100.99', 'other@example.test')).status).toBe(401);
    // Not even the right password helps, otherwise the limit would tell which guess was right.
    const right = { email, password: 'correct-horse-9' };
    expect((await from('198.51.100.98', '/login', right)).status).toBe(429);
    fakes.now = new Date(START.getTime() + 60_000);
    expect((await from('198.51.100.98', '/login', right)).status).toBe(200);
  });

  it('do not let one blocked address lock an account', async () => {
    const { email } = await loginAs('owner');
    await statuses(20, () => from('198.51.100.1', '/refresh'));
    expect(new Set(await statuses(12, () => login('198.51.100.1', email)))).toEqual(new Set([429]));
    expect((await login('198.51.100.2', email)).status).toBe(401);
  });

  it('treat the network of one IPv6 customer as one address', async () => {
    const statusesOf = await statuses(20, (i) => from(`2001:db8:1:2:${i + 1}::1`, '/refresh'));
    expect(statusesOf).not.toContain(429);
    expect((await from('2001:db8:1:2:ffff::9', '/refresh')).status).toBe(429);
    expect((await from('2001:db8:1:3::1', '/refresh')).status).toBe(401);
  });

  it('ignore an address that the client wrote itself', async () => {
    // Only the last entry was added by the proxy in front of this server.
    const answers = await statuses(21, (i) => from(`10.0.0.${i}, 198.51.100.1`, '/refresh'));
    expect(answers.at(-1)).toBe(429);
  });

  it('store no e-mail address', async () => {
    await login('198.51.100.1', 'Ada.Lovelace@example.test');
    const stored = JSON.stringify(await RateLimitBucket.find().lean());
    expect(stored).toContain('account:');
    expect(stored.toLowerCase()).not.toMatch(/ada|lovelace|example/);
  });
});

describe('connecting tokens', () => {
  it('is limited, so that nobody tests stolen tokens here', async () => {
    const admin = await loginAs('admin');
    const connect = () =>
      client(admin).put('/api/v1/integrations/github', { token: `ghp_${'a1B2'.repeat(9)}` });
    expect(new Set(await statuses(10, connect))).toEqual(new Set([200]));
    expect(failure(await connect(), 429)).toContain('Too many tokens');
    expect((await client(await loginAs('admin')).get('/api/v1/integrations')).status).toBe(200);
  });
});

describe('when requests cannot be counted', () => {
  it('lets them through and writes it to the log', async () => {
    const user = await loginAs('viewer');
    const log = vi.spyOn(logger, 'error');
    vi.spyOn(RateLimitBucket, 'findOneAndUpdate').mockReturnValue({
      lean: () => Promise.reject(new Error('quota exceeded')),
    } as never);
    expect((await client(user).get(ORG)).status).toBe(200);
    expect((await login('198.51.100.1', 'ada@example.test')).status).toBe(401);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 'api' }),
      expect.stringContaining('rate limit not applied'),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('ada@example.test');
  });

  it('does not wait long for a database that does not answer', async () => {
    const user = await loginAs('viewer');
    vi.spyOn(RateLimitBucket, 'findOneAndUpdate').mockReturnValue({
      lean: () => new Promise(() => undefined),
    } as never);
    const started = Date.now();
    expect((await client(user).get(ORG)).status).toBe(200);
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it('survives two first requests that both want to create the counter', async () => {
    const user = await loginAs('viewer');
    const original = RateLimitBucket.findOneAndUpdate.bind(RateLimitBucket) as (
      ...a: unknown[]
    ) => never;
    vi.spyOn(RateLimitBucket, 'findOneAndUpdate')
      .mockImplementationOnce((() => ({
        lean: () => Promise.reject(Object.assign(new Error('E11000'), { code: 11000 })),
      })) as never)
      .mockImplementation(original as never);
    expect((await client(user).get(ORG)).status).toBe(200);
    expect((await RateLimitBucket.findOne().lean())!.count).toBe(1);
  });
});

it('counts nothing while the limits are switched off', async () => {
  setConfigForTests({ RATE_LIMIT_ENABLED: 'false' });
  await client(await loginAs('viewer')).get(ORG);
  await login('198.51.100.1', 'ada@example.test');
  expect(await RateLimitBucket.countDocuments()).toBe(0);
});
