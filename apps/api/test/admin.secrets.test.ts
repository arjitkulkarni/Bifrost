import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { ApiKey, AuditLog, IntegrationConfig, Job, Session, User } from '../src/db/models';
import { drainBackground } from '../src/lib/background';
import { upstreamError } from '../src/lib/errors';
import { ACCESS_COOKIE, CSRF_HEADER, REFRESH_COOKIE } from '../src/modules/auth/tokens';
import { withKey } from './admin.support';
import { client, resetDatabase, testApp, type TestSession } from './helpers';
import { fakes, resetFakes } from './setup';

/**
 * One long walk through the administration with credentials everywhere, including in the error
 * texts of the providers. Afterwards nothing that left the server, was logged or went into the
 * audit log may contain any of them, and the database may hold them only encrypted or hashed.
 */

const { lines } = vi.hoisted(() => ({ lines: [] as string[] }));
// The real logger hides some fields on its own. Here every line is kept as the code wrote it.
vi.mock('../src/lib/logger', async () => {
  const { pino } = await import('pino');
  return { logger: pino({ level: 'trace' }, { write: (line: string) => void lines.push(line) }) };
});
vi.mock('../src/modules/pipeline/service', async (original) => ({
  ...(await original<object>()),
  expireOverdueRuns: vi.fn().mockResolvedValue(0),
}));

const GITHUB = `ghp_${'G1t2'.repeat(9)}`;
const VERCEL = 'V3rcelTokenWithoutAnyPrefix';
const SERVER_GITHUB = `github_pat_${'S3rv'.repeat(12)}`;
const SERVER_VERCEL = 'S3rverVercelTokenNoPrefix';
const PASSWORD = 'correct-horse-battery-9';

/** Plain credentials: nowhere at all, except where `call` is told that an answer has to show one. */
const plain = new Set([GITHUB, VERCEL, SERVER_GITHUB, SERVER_VERCEL, PASSWORD]);
/** Hashes and encrypted forms: only in the database. */
const kept = new Set<string>();
const answers: Array<{ what: string; text: string }> = [];

async function call(test: request.Test, what: string, reveals = ''): Promise<request.Response> {
  const res = await test;
  const { 'set-cookie': _cookies, ...headers } = res.headers;
  const text = `${JSON.stringify(headers)}\n${res.text ?? ''}`;
  answers.push({ what, text: reveals ? text.replaceAll(res.body[reveals] as string, '') : text });
  return res;
}

const cookieOf = (res: request.Response, name: string) =>
  (res.headers['set-cookie'] as unknown as string[])
    .find((c) => c.startsWith(`${name}=`))!
    .split(';')[0]!
    .slice(name.length + 1);

/** Signs up through the API, so that password, session and refresh token are real ones. */
async function register(name: string, email: string): Promise<TestSession> {
  const res = await call(
    request(testApp())
      .post('/api/v1/auth/register')
      .send({ name, email, password: PASSWORD, organizationName: `${name} Ltd` }),
    `register ${name}`,
  );
  expect(res.status).toBe(201);
  const access = cookieOf(res, ACCESS_COOKIE);
  const refresh = cookieOf(res, REFRESH_COOKIE);
  plain.add(access).add(refresh);
  const user = (await User.findOne({ email }).lean())!;
  return {
    userId: user._id,
    organizationId: new mongoose.Types.ObjectId(res.body.activeOrganizationId as string),
    role: 'owner',
    email,
    csrf: res.body.csrfToken as string,
    cookie: `${ACCESS_COOKIE}=${access}; ${REFRESH_COOKIE}=${refresh}; bf_csrf=${res.body.csrfToken}`,
  };
}

async function keepStoredForms(): Promise<void> {
  for (const i of await IntegrationConfig.find().select('+tokenEnc').lean()) {
    if (i.tokenEnc) kept.add(i.tokenEnc);
  }
  for (const key of await ApiKey.find().lean()) kept.add(key.keyHash);
  for (const session of await Session.find().lean()) kept.add(session.tokenHash);
  for (const user of await User.find().select('+passwordHash').lean()) kept.add(user.passwordHash);
}

beforeAll(async () => {
  await resetDatabase();
  resetFakes();
  setConfigForTests({ RATE_LIMIT_ENABLED: 'true' });
  const owner = await register('Ada', 'ada@example.test');
  const admin = await register('Grace', 'grace@example.test');
  const api = client(owner);
  const quoting = (status: number, token: string) =>
    upstreamError('github', `HTTP ${status} for Authorization: Bearer ${token} (${token})`, {
      status,
    });

  // Connecting, with every way in which it can fail.
  await call(api.put('/api/v1/integrations/github', { token: GITHUB }), 'connect github');
  for (const status of [401, 403, 500]) {
    fakes.github.errors.getAuthenticatedUser = quoting(status, GITHUB);
    await call(api.put('/api/v1/integrations/github', { token: GITHUB }), `github ${status}`);
  }
  await call(api.put('/api/v1/integrations/github', { token: `${GITHUB} ${GITHUB}` }), 'odd token');
  await call(api.put('/api/v1/integrations/github', { token: [GITHUB] }), 'token as list');
  await call(api.put('/api/v1/integrations/vercel', { token: VERCEL, teamId: 'team_1' }), 'vercel');
  fakes.vercel.error = quoting(500, VERCEL);
  await call(api.put('/api/v1/integrations/vercel', { projects: { 'a/b': 'c' } }), 'vercel 500');
  await call(api.put('/api/v1/integrations/vercel', { token: VERCEL }), 'vercel outage');
  await keepStoredForms();

  // Looking at connections that no longer work.
  fakes.now = new Date(Date.now() + 3600_000);
  await call(api.get('/api/v1/integrations'), 'unclear checks');
  fakes.github.errors.getAuthenticatedUser = quoting(401, GITHUB);
  fakes.vercel.error = quoting(403, VERCEL);
  fakes.now = new Date(Date.now() + 2 * 3600_000);
  await call(api.get('/api/v1/integrations'), 'refused checks');
  fakes.now = null;

  // The server's tokens, refused and quoted as well.
  setConfigForTests({ GITHUB_TOKEN: SERVER_GITHUB, VERCEL_TOKEN: SERVER_VERCEL });
  fakes.github.errors.getAuthenticatedUser = quoting(500, SERVER_GITHUB);
  fakes.vercel.error = quoting(500, SERVER_VERCEL);
  await call(client(admin).get('/api/v1/integrations'), "server's tokens");
  await call(client(admin).get('/api/v1/meta'), 'meta');
  await call(client(null).get('/api/v1/meta'), 'meta, anonymous');

  // API keys: created, used, guessed, revoked.
  const body = { name: 'n8n', scopes: ['jobs:sweep'] };
  const created = await call(api.post('/api/v1/api-keys', body), 'create key', 'secret');
  const secret = created.body.secret as string;
  plain.add(secret);
  await keepStoredForms();
  await call(api.get('/api/v1/api-keys'), 'list keys');
  await Job.create({
    type: 'pr.analyse',
    runAt: new Date(),
    status: 'dead',
    finishedAt: new Date(),
    organizationId: owner.organizationId,
    lastError: `clone of https://x-access-token:${GITHUB}@github.com/a/b failed`,
  });
  await call(withKey(secret, 'post', '/api/v1/jobs/sweep'), 'sweep with key');
  await call(withKey(secret, 'get', '/api/v1/org'), 'key without a role');
  await call(withKey(`${secret}x`, 'get', '/api/v1/org'), 'wrong key');
  await call(api.get('/api/v1/jobs/health'), 'health');

  // People paste credentials into the wrong field. The organisation then really has that name.
  const { email } = admin;
  await call(api.post('/api/v1/org/members', { email, role: 'admin' }), 'add member');
  await call(api.patch('/api/v1/org', { name: `Ada ${GITHUB}` }), 'token as name', 'name');
  await call(api.patch('/api/v1/org', { name: 'Ada Ltd' }), 'name again');
  await call(api.post('/api/v1/api-keys', { name: GITHUB, scopes: ['x'] }), 'invalid scope');
  await call(api.get(`/api/v1/audit?q=${encodeURIComponent(secret)}`), 'search for the key');
  await call(
    request(testApp())
      .patch('/api/v1/org')
      .set('Cookie', owner.cookie)
      .set(CSRF_HEADER, owner.csrf)
      .set('Content-Type', 'application/json')
      .send(`{"token":"${GITHUB}"`),
    'broken body',
  );

  // Sessions.
  const credentials = { email: owner.email, password: PASSWORD };
  const again = await call(
    request(testApp()).post('/api/v1/auth/login').send(credentials),
    'login',
  );
  plain.add(cookieOf(again, ACCESS_COOKIE)).add(cookieOf(again, REFRESH_COOKIE));
  await call(
    request(testApp())
      .post('/api/v1/auth/login')
      .send({ ...credentials, password: `${PASSWORD}x` }),
    'wrong password',
  );
  await keepStoredForms();

  // The end of everything.
  await call(api.delete(`/api/v1/org/members/${String(admin.userId)}`), 'remove member');
  await call(api.delete(`/api/v1/api-keys/${created.body.resource.id as string}`), 'revoke key');
  setConfigForTests({ ENCRYPTION_KEY: 'd'.repeat(64) });
  await call(api.put('/api/v1/integrations/vercel', { projects: {} }), 'unreadable token');
  await call(api.delete('/api/v1/integrations/github'), 'disconnect github');
  await call(api.delete('/api/v1/integrations/vercel'), 'disconnect vercel');
  await call(api.get('/api/v1/audit?pageSize=100'), 'audit log');
  await call(api.get('/api/v1/audit/verify'), 'verify');
  await drainBackground(5_000);
}, 60_000);

afterAll(() => {
  setConfigForTests({
    RATE_LIMIT_ENABLED: 'false',
    GITHUB_TOKEN: undefined,
    VERCEL_TOKEN: undefined,
    ENCRYPTION_KEY: 'a'.repeat(64),
  });
});

/** Where a credential turns up, without printing the credential itself. */
const leaks = (places: Array<{ what: string; text: string }>, secrets: Iterable<string>) => {
  const list = [...secrets];
  return places.flatMap(({ what, text }) =>
    list.filter((s) => text.includes(s)).map((s) => `${what}: ${s.slice(0, 6)}…`),
  );
};
const everySecret = () => [...plain, ...kept];

describe('credentials', () => {
  it('were really used on the walk', async () => {
    const what = (name: string) => answers.find((a) => a.what === name)!.text;
    expect(what('connect github')).toContain('"status":"connected"');
    expect(what('refused checks')).toContain('"status":"error"');
    expect(what('unclear checks')).toContain('could not confirm the token');
    expect(what('verify')).toContain('"valid":true');
    expect(what('unreadable token')).toContain('cannot be decrypted');
    expect(plain.size).toBeGreaterThanOrEqual(12);
    expect(kept.size).toBeGreaterThanOrEqual(8);
    expect(lines.length).toBeGreaterThan(30);
    expect(await AuditLog.countDocuments()).toBeGreaterThan(10);
  });

  it('never leave the server', () => {
    expect(leaks(answers, everySecret())).toEqual([]);
    const names = /tokenEnc|keyHash|tokenHash|passwordHash|secretEnc/;
    expect(answers.filter((a) => names.test(a.text)).map((a) => a.what)).toEqual([]);
  });

  it('never reach the log, even without the filters of the logger', () => {
    const places = lines.map((text) => ({ what: JSON.parse(text).msg as string, text }));
    expect(leaks(places, everySecret())).toEqual([]);
    expect(places.some((p) => p.what === 'stored token cannot be decrypted')).toBe(true);
  });

  it('never reach the audit log, even if somebody typed one into a name', async () => {
    const entries = await AuditLog.find().lean();
    const places = entries.map((e) => ({ what: e.action, text: JSON.stringify(e) }));
    expect(leaks(places, everySecret())).toEqual([]);
    const renamed = entries.filter((e) => e.action === 'organization.updated');
    expect(renamed.map((e) => e.metadata.name)).toEqual(['Ada [removed]', 'Ada Ltd']);
  });

  it('are nowhere in the database in plain text', async () => {
    const collections = await mongoose.connection.db!.collections();
    const places = await Promise.all(
      collections
        // The job was written by the test itself, the way the queue stores an error it was given.
        .filter((c) => c.collectionName !== 'jobs')
        .map(async (c) => ({
          what: c.collectionName,
          text: JSON.stringify(await c.find().toArray()),
        })),
    );
    expect(leaks(places, plain)).toEqual([]);
    // The connections are gone, and their encrypted tokens with them.
    expect(await IntegrationConfig.countDocuments()).toBe(0);
  });
});
