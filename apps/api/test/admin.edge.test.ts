import { createHash } from 'node:crypto';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { connectDatabase, databaseState } from '../src/db/connect';
import { Membership, Organization } from '../src/db/models';
import { apiKeyFor, failure, metaDto, organizationDto, withKey } from './admin.support';
import { client, loginAs, resetDatabase, testApp, type TestSession } from './helpers';
import { fakes, resetFakes } from './setup';

/** What app.ts itself answers for: probes, /meta, headers and the order of the middleware. */

vi.mock('../src/db/connect', async (original) => {
  const real = await original<typeof import('../src/db/connect')>();
  return {
    ...real,
    connectDatabase: vi.fn(real.connectDatabase),
    databaseState: vi.fn(real.databaseState),
  };
});

const META = '/api/v1/meta';
const ORG = '/api/v1/org';

beforeEach(async () => {
  await resetDatabase();
  resetFakes();
});
afterEach(() => {
  vi.mocked(databaseState).mockReset();
  setConfigForTests({
    NODE_ENV: 'test',
    MONGODB_URI: 'memory',
    ALLOW_LOCAL_REPOS: 'true',
    ALLOW_LOCAL_RUNNER: 'true',
    GITHUB_TOKEN: undefined,
    VERCEL_TOKEN: undefined,
    SERVER_TOKEN_ORGS: undefined,
  });
});

describe('probes', () => {
  it('say that the server is alive and whether it can work', async () => {
    const health = await request(testApp()).get('/api/health');
    expect(health.body).toMatchObject({ status: 'ok', version: '1.0.0' });
    const ready = await request(testApp()).get('/api/ready');
    expect([ready.status, ready.body]).toEqual([200, { status: 'ready', database: 'connected' }]);
  });

  it('do not claim to be ready when the database does not answer', async () => {
    vi.mocked(databaseState).mockReturnValue('disconnected');
    vi.mocked(connectDatabase).mockResolvedValueOnce({
      connection: {
        getClient: () => ({ db: () => ({ command: () => Promise.reject(new Error('gone')) }) }),
      },
    } as never);
    const lost = await request(testApp()).get('/api/ready');
    expect([lost.status, lost.body]).toEqual([
      503,
      { status: 'not_ready', database: 'disconnected' },
    ]);
    vi.mocked(connectDatabase).mockRejectedValueOnce(new Error('no server at mongodb://u:p@host'));
    const never = await request(testApp()).get('/api/ready');
    expect(never.status).toBe(503);
    expect(never.text).not.toContain('mongodb://');
  });

  it('do not take a process that was asleep for an outage', async () => {
    // Without a recent heartbeat the driver calls itself disconnected, but the database answers.
    vi.mocked(databaseState).mockReturnValue('disconnected');
    const ready = await request(testApp()).get('/api/ready');
    expect([ready.status, ready.body]).toEqual([200, { status: 'ready', database: 'connected' }]);
    expect((await request(testApp()).get(META)).status).toBe(200);
  });

  it('turn an unreachable database into a 503 that can be tried again', async () => {
    vi.mocked(connectDatabase).mockRejectedValueOnce(new Error('no server at mongodb://u:p@host'));
    const res = await request(testApp()).get(META);
    expect(failure(res, 503)).toContain('database cannot be reached');
    expect(res.text).not.toContain('mongodb://');
    expect((await request(testApp()).get(META)).status).toBe(200);
  });
});

describe('GET /meta', () => {
  const features = async (session: TestSession | null) =>
    metaDto.parse((await client(session).get(META)).body).features;
  const tokens = { GITHUB_TOKEN: `ghp_${'server'.repeat(6)}`, VERCEL_TOKEN: 'serverVercelToken' };

  it('answers before anyone has signed in', async () => {
    setConfigForTests(tokens);
    const res = await client(null).get(META);
    expect(metaDto.parse(res.body)).toEqual({
      version: '1.0.0',
      environment: 'test',
      features: {
        grokConfigured: false,
        githubServerToken: false,
        vercelServerToken: false,
        localRepositories: true,
        localRunner: true,
        inMemoryDatabase: true,
        workerMode: 'off',
      },
    });
    fakes.ai.configured = true;
    expect((await features(null)).grokConfigured).toBe(true);
  });

  it("offers the server's tokens only to organisations that may use them", async () => {
    const [listed, other] = [await loginAs('viewer'), await loginAs('owner')];
    const { slug } = (await Organization.findById(listed.organizationId).lean())!;
    expect(await features(listed)).toMatchObject({
      githubServerToken: false,
      vercelServerToken: false,
    });
    setConfigForTests(tokens);
    expect(await features(other)).toMatchObject({
      githubServerToken: true,
      vercelServerToken: true,
    });
    setConfigForTests({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb://unused',
      ALLOW_LOCAL_REPOS: 'false',
      ALLOW_LOCAL_RUNNER: 'false',
      VERCEL_TOKEN: undefined,
      SERVER_TOKEN_ORGS: slug,
    });
    expect(await features(listed)).toMatchObject({
      githubServerToken: true,
      vercelServerToken: false,
      localRepositories: false,
    });
    expect(await features(other)).toMatchObject({ githubServerToken: false });
    expect(await features(null)).toMatchObject({ githubServerToken: false });
    const key = await withKey(await apiKeyFor(listed, ['analytics:read']), 'get', META);
    expect(metaDto.parse(key.body).features.githubServerToken).toBe(true);
    expect(key.text).not.toContain(tokens.GITHUB_TOKEN);
  });
});

describe('every answer', () => {
  it('carries a request id and stays out of caches', async () => {
    const res = await client(null).get(ORG).set('X-Request-Id', 'trace-12345');
    expect(res.headers).toMatchObject({
      'x-request-id': 'trace-12345',
      'cache-control': 'no-store',
    });
    expect(res.body.error.requestId).toBe('trace-12345');
    const replaced = await client(null).get(ORG).set('X-Request-Id', 'bad id\tx');
    expect(replaced.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers).not.toHaveProperty('x-powered-by');
  });

  it('is readable for the web app and for no other origin', async () => {
    const get = (origin: string) => request(testApp()).get(META).set('Origin', origin);
    const own = await get('http://localhost:5173');
    expect(own.headers).toMatchObject({
      'access-control-allow-origin': 'http://localhost:5173',
      'access-control-allow-credentials': 'true',
    });
    expect((await get('https://evil.test')).headers).not.toHaveProperty(
      'access-control-allow-origin',
    );
  });

  it('explains what was wrong with a request that could not be read', async () => {
    const owner = await loginAs('owner');
    const raw = (body: string) =>
      request(testApp())
        .patch(ORG)
        .set('Cookie', owner.cookie)
        .set('X-Bifrost-CSRF', owner.csrf)
        .set('Content-Type', 'application/json')
        .send(body);
    expect(failure(await raw('{"name":'), 400)).toBe('Malformed request body');
    expect(failure(await raw(JSON.stringify({ name: 'x'.repeat(1_100_000) })), 413)).toContain(
      'too large',
    );
    expect(failure(await client(owner).get('/api/v1/nothing'), 404)).toContain('/api/v1/nothing');
    expect(failure(await request(testApp()).get('/'), 404)).toBe('No route for GET /');
    failure(await client(owner).delete(ORG), 404);
  });

  it('needs the CSRF token for changes made with a session', async () => {
    const owner = await loginAs('owner');
    const res = await request(testApp())
      .patch(ORG)
      .set('Cookie', owner.cookie)
      .send({ name: 'Taken over' });
    expect(failure(res, 403)).toContain('CSRF');
  });

  it('allows exactly the script that the API documentation needs', async () => {
    const res = await request(testApp()).get('/api/docs');
    const inline = /<script>([^<]+)<\/script>/.exec(res.text)![1]!;
    const hash = createHash('sha256').update(inline).digest('base64');
    expect(res.headers['content-security-policy']).toContain(`'sha256-${hash}'`);
  });
});

describe('access that ends during a request', () => {
  let server: Server;
  beforeEach(async () => {
    server = testApp().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
  });
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  it('is gone, however early the request was opened', async () => {
    const owner = await loginAs('owner');
    const admin = await loginAs('admin', { organizationId: owner.organizationId });
    const body = JSON.stringify({ name: 'One last change' });
    const answer = new Promise<{ status?: number; body: string }>((resolve, reject) => {
      const opened = httpRequest(
        {
          host: '127.0.0.1',
          port: (server.address() as AddressInfo).port,
          path: ORG,
          method: 'PATCH',
          headers: {
            Cookie: admin.cookie,
            'X-Bifrost-CSRF': admin.csrf,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        (res) => {
          let text = '';
          res.on('data', (chunk: Buffer) => (text += chunk.toString()));
          res.on('end', () => resolve({ status: res.statusCode, body: text }));
        },
      );
      opened.on('error', reject);
      // The headers and half of the body arrive while the person is still an admin.
      opened.write(body.slice(0, 10));
      setTimeout(() => {
        Membership.deleteOne({ userId: admin.userId }).then(
          () => opened.end(body.slice(10)),
          reject,
        );
      }, 150);
    });
    expect((await answer).status).toBe(401);
    const organization = organizationDto.parse((await client(owner).get(ORG)).body);
    expect(organization.name).not.toBe('One last change');
  });
});
