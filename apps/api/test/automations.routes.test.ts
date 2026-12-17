import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OUTBOUND_EVENT_TYPES, ROLES, type WebhookTestDTO } from '@bifrost/shared';
import { ApiKey, AuditLog, Job, OutboundDelivery, OutboundWebhook } from '../src/db/models';
import { decryptSecret, sha256Hex } from '../src/lib/crypto';
import { MAX_WEBHOOKS } from '../src/modules/automations/service';
import { upsertPullRequest } from '../src/modules/pullRequests/upsert';
import { RECEIVER, WEBHOOKS, addWebhook, auditOf, readEvent } from './automations.helpers';
import {
  client,
  createProjectFixture,
  createRepositoryFixture,
  loginAs,
  resetDatabase,
  testApp,
  type TestSession,
} from './helpers';
import { fakes, resetFakes } from './setup';

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ ...dns, default: dns }));

const PUBLIC = [{ address: '93.184.216.34', family: 4 }];
const unknownHost = () => Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });

let admin: TestSession;

beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  dns.lookup.mockReset().mockResolvedValue(PUBLIC);
  admin = await loginAs('admin');
});

describe('adding a webhook', () => {
  it('returns the webhook and, this one time, its signing secret', async () => {
    const res = await client(admin).post(WEBHOOKS, {
      name: '  Release channel ',
      url: RECEIVER,
      events: ['release.created', 'readiness.decided', 'release.created'],
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      resource: {
        id: expect.stringMatching(/^[0-9a-f]{24}$/),
        name: 'Release channel',
        url: RECEIVER,
        // Once each, in the order the web app shows them.
        events: ['readiness.decided', 'release.created'],
        active: true,
        lastDeliveryStatus: null,
        lastDeliveryAt: null,
        failureCount: 0,
        createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
      },
      secret: expect.stringMatching(/^whsec_[\w-]{43}$/),
    });
    expect(dns.lookup).toHaveBeenCalledWith('hooks.example.com', { all: true });
    // Nothing is sent to an address just because somebody typed it.
    expect(fakes.fetchCalls).toEqual([]);
  });

  it('stores the secret encrypted and never shows it again', async () => {
    const { resource, secret } = await addWebhook(admin);
    const stored = await OutboundWebhook.findById(resource.id).select('+secretEnc').lean();
    expect(stored!.secretEnc).not.toContain(secret);
    expect(decryptSecret(stored!.secretEnc)).toBe(secret);

    const list = await client(admin).get(WEBHOOKS);
    const patched = await client(admin).patch(`${WEBHOOKS}/${resource.id}`, { name: 'New name' });
    const audit = JSON.stringify(await AuditLog.find().lean());
    for (const text of [JSON.stringify(list.body), JSON.stringify(patched.body), audit]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain('secret');
    }
  });

  it('records who added what, without the address, which can be a credential', async () => {
    const url = 'https://hooks.example.com/services/T000/B000/cGF0aC10b2tlbg';
    const { resource } = await addWebhook(admin, { url, events: ['approval.recorded'] });
    expect(await auditOf(resource.id)).toEqual([
      expect.objectContaining({
        organizationId: admin.organizationId,
        action: 'webhook.created',
        actor: { type: 'user', id: String(admin.userId), name: expect.any(String) },
        target: { type: 'webhook', id: resource.id },
        metadata: { name: 'Release channel', events: ['approval.recorded'] },
      }),
    ]);
  });

  it.each([
    ['no name', { name: ' ' }, 'name'],
    ['a name that is too long', { name: 'x'.repeat(101) }, 'name'],
    ['text instead of an address', { url: 'hooks.example.com' }, 'url'],
    ['an address that is too long', { url: `https://example.com/${'x'.repeat(500)}` }, 'url'],
    ['no event', { events: [] }, 'events'],
    ['an event that does not exist', { events: ['readiness.imagined'] }, 'events.0'],
  ])('refuses %s', async (_what, input, path) => {
    const res = await client(admin).post(WEBHOOKS, {
      name: 'Release channel',
      url: RECEIVER,
      events: ['readiness.decided'],
      ...input,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual([expect.objectContaining({ path })]);
    expect(await OutboundWebhook.countDocuments()).toBe(0);
  });

  it.each([
    ['ftp://example.com/x', /start with https/],
    ['http://example.com/x', /start with https/],
    ['https://user:word@example.com/x', /user name or a password/],
    ['https://127.0.0.1/x', /private or reserved/],
    ['https://169.254.169.254/latest/meta-data', /private or reserved/],
    ['https://2130706433/', /private or reserved/],
    ['https://[::ffff:10.0.0.1]/', /private or reserved/],
    ['https://example.com:6379/', null],
    ['https://example.com:25/', /another protocol/],
  ])('checks the address %s before it is stored', async (url, message) => {
    const res = await client(admin).post(WEBHOOKS, {
      name: 'Release channel',
      url,
      events: ['readiness.decided'],
    });
    if (!message) return expect(res.status).toBe(201);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(message);
    expect(res.body.error.details).toEqual([{ path: 'url', message: res.body.error.message }]);
    expect(await OutboundWebhook.countDocuments()).toBe(0);
  });

  it('refuses a name that leads to a private network or nowhere', async () => {
    const input = { name: 'n8n', url: 'https://n8n.example.com/hook', events: ['release.created'] };
    dns.lookup.mockResolvedValueOnce([...PUBLIC, { address: '10.1.2.3', family: 4 }]);
    const internal = await client(admin).post(WEBHOOKS, input);
    expect(internal.status).toBe(422);
    expect(internal.body.error.message).toMatch(/private or reserved network/);

    dns.lookup.mockRejectedValueOnce(unknownHost());
    const unknown = await client(admin).post(WEBHOOKS, input);
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.message).toBe('The host name could not be found');
  });

  it('stores the address the way it is contacted', async () => {
    const { resource } = await addWebhook(admin, { url: 'HTTPS://Hooks.Example.com:443/A/../b' });
    expect(resource.url).toBe('https://hooks.example.com/b');
  });

  it('limits how many receivers one event can reach', async () => {
    await OutboundWebhook.insertMany(
      Array.from({ length: MAX_WEBHOOKS }, (_, i) => ({
        organizationId: admin.organizationId,
        name: `Receiver ${i}`,
        url: RECEIVER,
        events: ['readiness.decided'],
        secretEnc: 'x',
        createdBy: admin.userId,
      })),
    );
    const res = await client(admin).post(WEBHOOKS, {
      name: 'One more',
      url: RECEIVER,
      events: ['readiness.decided'],
    });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain(String(MAX_WEBHOOKS));
    // The limit of one organisation is not the limit of another.
    await expect(addWebhook(await loginAs('admin'))).resolves.toBeDefined();
  });
});

describe('who may do what', () => {
  const calls = (as: Parameters<typeof client>[0], id: string) => [
    client(as).get(WEBHOOKS),
    client(as).post(WEBHOOKS, { name: 'x', url: RECEIVER, events: ['readiness.decided'] }),
    client(as).patch(`${WEBHOOKS}/${id}`, { name: 'Taken over' }),
    client(as).post(`${WEBHOOKS}/${id}/test`),
    client(as).get(`${WEBHOOKS}/${id}/deliveries`),
    client(as).delete(`${WEBHOOKS}/${id}`),
  ];

  it.each(ROLES.filter((role) => role !== 'owner' && role !== 'admin'))(
    'keeps a %s out',
    async (role) => {
      const { resource } = await addWebhook(admin);
      const member = await loginAs(role, { organizationId: admin.organizationId });
      const statuses = (await Promise.all(calls(member, resource.id))).map((res) => res.status);
      expect(statuses).toEqual([403, 403, 403, 403, 403, 403]);
      expect(await OutboundWebhook.findById(resource.id).lean()).toMatchObject({
        name: 'Release channel',
      });
      expect(fakes.fetchCalls).toEqual([]);
    },
  );

  it('keeps visitors and API keys out', async () => {
    const { resource } = await addWebhook(admin);
    const visitor = (await Promise.all(calls(null, resource.id))).map((res) => res.status);
    expect(visitor).toEqual([401, 401, 401, 401, 401, 401]);

    const key = `bfk_${'k'.repeat(40)}`;
    await ApiKey.create({
      organizationId: admin.organizationId,
      name: 'n8n',
      prefix: key.slice(0, 8),
      keyHash: sha256Hex(key),
      scopes: ['pull_requests:read'],
      createdBy: admin.userId,
    });
    const res = await request(testApp()).get(WEBHOOKS).set('Authorization', `Bearer ${key}`);
    expect(res.status).toBe(403);
  });

  it('lets an owner do everything', async () => {
    const owner = await loginAs('owner', { organizationId: admin.organizationId });
    const { resource } = await addWebhook(owner);
    fakes.fetchRoutes.push({ prefix: RECEIVER, status: 200, body: 'ok' });
    for (const [call, status] of [
      [client(owner).get(WEBHOOKS), 200],
      [client(owner).patch(`${WEBHOOKS}/${resource.id}`, { name: 'Mine' }), 200],
      [client(owner).post(`${WEBHOOKS}/${resource.id}/test`), 200],
      [client(owner).get(`${WEBHOOKS}/${resource.id}/deliveries`), 200],
      [client(owner).delete(`${WEBHOOKS}/${resource.id}`), 204],
    ] as const) {
      expect((await call).status).toBe(status);
    }
  });

  it('treats the webhook of another organisation as missing', async () => {
    const { resource } = await addWebhook(admin);
    const stranger = await loginAs('owner');
    const [list, created, ...others] = await Promise.all(calls(stranger, resource.id));
    expect(list!.body).toEqual([]);
    expect(created!.status).toBe(201);
    for (const res of others) {
      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Webhook not found');
    }
    const stored = await OutboundWebhook.findById(resource.id).lean();
    expect(stored).toMatchObject({ name: 'Release channel', active: true });
    expect(fakes.fetchCalls).toEqual([]);
    expect(await auditOf(resource.id)).toHaveLength(1);
  });

  it('answers 404 for an id that is not one', async () => {
    const answers = await Promise.all(calls(admin, 'not-an-id').slice(2));
    expect(answers.map((res) => res.status)).toEqual([404, 404, 404, 404]);
  });
});

describe('listing webhooks', () => {
  it('shows them in the order they were added', async () => {
    for (const name of ['First', 'Second', 'Third']) await addWebhook(admin, { name });
    const res = await client(admin).get(WEBHOOKS);
    expect(res.status).toBe(200);
    expect(res.body.map((hook: { name: string }) => hook.name)).toEqual([
      'First',
      'Second',
      'Third',
    ]);
  });
});

describe('editing a webhook', () => {
  const patch = (id: string, body: object) => client(admin).patch(`${WEBHOOKS}/${id}`, body);

  it('changes what was sent and leaves the rest', async () => {
    const { resource } = await addWebhook(admin);
    const res = await patch(resource.id, { events: ['validation.failed', 'readiness.decided'] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...resource, events: ['readiness.decided', 'validation.failed'] });
    expect((await auditOf(resource.id)).at(-1)).toMatchObject({
      action: 'webhook.updated',
      metadata: { name: 'Release channel', changed: ['events'] },
    });
    // Only a new address has to be looked up.
    expect(dns.lookup).toHaveBeenCalledTimes(1);
  });

  it('records nothing when nothing changed', async () => {
    const { resource } = await addWebhook(admin, {
      events: ['readiness.decided', 'release.created'],
    });
    const same = {
      name: resource.name,
      url: resource.url,
      events: ['release.created', 'readiness.decided'],
      active: true,
    };
    for (const body of [{}, same]) {
      const res = await patch(resource.id, body);
      expect(res.status).toBe(200);
      expect(res.body).toEqual(resource);
    }
    expect(await auditOf(resource.id)).toHaveLength(1);
  });

  it('checks a new address and keeps the old one when it is refused', async () => {
    const { resource } = await addWebhook(admin);
    const refused = await patch(resource.id, { url: 'https://10.0.0.8/', name: 'New name' });
    expect(refused.status).toBe(422);
    expect(refused.body.error.details[0].path).toBe('url');
    const stored = await OutboundWebhook.findById(resource.id).lean();
    expect(stored).toMatchObject({ url: RECEIVER, name: 'Release channel' });
    expect(await auditOf(resource.id)).toHaveLength(1);
  });

  it('starts the count of failures again for a new address', async () => {
    const { resource } = await addWebhook(admin);
    await OutboundWebhook.updateOne({ _id: resource.id }, { $set: { failureCount: 7 } });
    const renamed = await patch(resource.id, { name: 'Other name' });
    expect(renamed.body.failureCount).toBe(7);
    const moved = await patch(resource.id, { url: 'https://hooks.example.com/second' });
    expect(moved.body).toMatchObject({
      url: 'https://hooks.example.com/second',
      failureCount: 0,
    });
    expect((await auditOf(resource.id)).at(-1)!.metadata).toEqual({
      name: 'Other name',
      changed: ['url'],
    });
  });

  it('pauses, and checks the address again before it switches back on', async () => {
    const { resource } = await addWebhook(admin);
    const paused = await patch(resource.id, { active: false });
    expect(paused.body).toMatchObject({ active: false });
    await OutboundWebhook.updateOne({ _id: resource.id }, { $set: { failureCount: 20 } });

    dns.lookup.mockResolvedValueOnce([{ address: '192.168.1.5', family: 4 }]);
    const refused = await patch(resource.id, { active: true });
    expect(refused.status).toBe(422);
    expect((await client(admin).get(WEBHOOKS)).body[0].active).toBe(false);

    const resumed = await patch(resource.id, { active: true });
    expect(resumed.status).toBe(200);
    expect(resumed.body).toMatchObject({ active: true, failureCount: 0 });
    expect((await auditOf(resource.id)).map((entry) => entry.metadata.changed)).toEqual([
      undefined,
      ['active'],
      ['active'],
    ]);
  });

  it.each([{ name: '' }, { events: [] }, { active: 'yes' }, { url: 'nonsense' }])(
    'refuses %j',
    async (body) => {
      const { resource } = await addWebhook(admin);
      expect((await patch(resource.id, body)).status).toBe(400);
    },
  );

  it('ignores fields that are not up to the user', async () => {
    const { resource } = await addWebhook(admin);
    const other = await loginAs('admin');
    const res = await patch(resource.id, {
      organizationId: String(other.organizationId),
      failureCount: -5,
      secretEnc: 'mine',
    });
    expect(res.body).toEqual(resource);
  });
});

describe('deleting a webhook', () => {
  it('removes it together with its delivery history', async () => {
    const { resource } = await addWebhook(admin);
    const { resource: other } = await addWebhook(admin, { name: 'Stays' });
    for (const webhook of [resource, other]) {
      await OutboundDelivery.create({
        organizationId: admin.organizationId,
        webhookId: webhook.id,
        eventId: 'event-1',
        eventType: 'readiness.decided',
        attempt: 1,
        status: 'delivered',
      });
    }
    const res = await client(admin).delete(`${WEBHOOKS}/${resource.id}`);
    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    expect((await OutboundDelivery.distinct('webhookId')).map(String)).toEqual([other.id]);
    expect((await client(admin).get(WEBHOOKS)).body).toEqual([
      expect.objectContaining({ name: 'Stays' }),
    ]);
    expect((await auditOf(resource.id)).at(-1)).toMatchObject({
      action: 'webhook.deleted',
      metadata: { name: 'Release channel' },
    });
    expect((await client(admin).delete(`${WEBHOOKS}/${resource.id}`)).status).toBe(404);
  });
});

describe('the delivery history', () => {
  it('is paged, newest first, and belongs to one webhook', async () => {
    const { resource } = await addWebhook(admin);
    const row = (attempt: number, webhookId = resource.id) => ({
      organizationId: admin.organizationId,
      webhookId,
      eventId: 'event-1',
      eventType: 'readiness.decided' as const,
      attempt,
      status: attempt === 5 ? ('delivered' as const) : ('failed' as const),
      responseStatus: attempt === 5 ? 200 : null,
      error: attempt === 5 ? null : 'The host refused the connection',
      durationMs: attempt * 10,
      createdAt: new Date(Date.UTC(2026, 0, 1, 12, attempt)),
    });
    await OutboundDelivery.insertMany([1, 2, 3, 4, 5].map((attempt) => row(attempt)));
    const { resource: other } = await addWebhook(admin, { name: 'Another' });
    await OutboundDelivery.create(row(9, other.id));

    const path = `${WEBHOOKS}/${resource.id}/deliveries`;
    const first = await client(admin).get(`${path}?pageSize=2`);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ page: 1, pageSize: 2, total: 5, totalPages: 3 });
    expect(first.body.items).toEqual([
      {
        id: expect.any(String),
        webhookId: resource.id,
        eventId: 'event-1',
        eventType: 'readiness.decided',
        attempt: 5,
        status: 'delivered',
        responseStatus: 200,
        error: null,
        durationMs: 50,
        createdAt: '2026-01-01T12:05:00.000Z',
      },
      expect.objectContaining({ attempt: 4, status: 'failed', responseStatus: null }),
    ]);
    const last = await client(admin).get(`${path}?pageSize=2&page=3`);
    expect(last.body.items.map((item: { attempt: number }) => item.attempt)).toEqual([1]);
    const oldestFirst = await client(admin).get(`${path}?order=asc`);
    expect(oldestFirst.body.items[0].attempt).toBe(1);
    expect((await client(admin).get(`${path}?pageSize=0`)).status).toBe(400);
    expect((await client(admin).get(`${path}?page=nothing`)).status).toBe(400);
  });

  it('is empty before the first delivery', async () => {
    const { resource } = await addWebhook(admin);
    const res = await client(admin).get(`${WEBHOOKS}/${resource.id}/deliveries`);
    expect(res.body).toEqual({ items: [], page: 1, pageSize: 20, total: 0, totalPages: 1 });
  });
});

describe('the test request', () => {
  const test = async (id: string) => {
    const res = await client(admin).post(`${WEBHOOKS}/${id}/test`);
    expect(res.status).toBe(200);
    return res.body as WebhookTestDTO;
  };

  it('is sent at once, signed and marked as a test', async () => {
    fakes.now = new Date('2026-03-01T10:00:00.400Z');
    const { resource, secret } = await addWebhook(admin, {
      events: ['release.created', 'approval.recorded'],
    });
    fakes.fetchRoutes.push({ prefix: RECEIVER, status: 202, body: 'queued' });
    const result = await test(resource.id);

    expect(result).toEqual({
      simulated: false,
      url: RECEIVER,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Bifrost/1.0',
        'X-Bifrost-Event': 'approval.recorded',
        'X-Bifrost-Delivery': result.envelope.id,
        'X-Bifrost-Timestamp': String(Date.UTC(2026, 2, 1, 10) / 1000),
        'X-Bifrost-Signature': expect.stringMatching(/^sha256=[0-9a-f]{64}$/),
      },
      envelope: {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        type: 'approval.recorded',
        occurredAt: '2026-03-01T10:00:00.400Z',
        organizationId: String(admin.organizationId),
        projectId: null,
        data: { test: true },
      },
      testedAt: '2026-03-01T10:00:00.400Z',
      responseStatus: 202,
      error: null,
      durationMs: expect.any(Number),
    });
    // What is shown is what was sent, and the receiver can verify it with the secret it was given.
    const [call] = fakes.fetchCalls;
    expect(call).toMatchObject({ url: RECEIVER, init: { method: 'POST', redirect: 'manual' } });
    expect(call!.init!.headers).toEqual(result.headers);
    const received = readEvent(
      secret,
      call!.init!.headers as Record<string, string>,
      String(call!.init!.body),
    );
    expect(received).toEqual(result.envelope);
  });

  it('talks about a pull request that really exists in this organisation', async () => {
    const project = await createProjectFixture(admin);
    const repository = await createRepositoryFixture(admin, project._id, {
      fullName: 'acme/customer-api',
    });
    const stranger = await loginAs('admin');
    const strange = await createRepositoryFixture(
      stranger,
      (await createProjectFixture(stranger))._id,
      { fullName: 'other/secret-plans' },
    );
    const open = (number: number, title: string, day: number, of = repository) =>
      upsertPullRequest({
        repository: of,
        number,
        title,
        body: '',
        author: 'mara',
        htmlUrl: null,
        baseBranch: 'main',
        baseSha: 'a'.repeat(40),
        headBranch: 'topic',
        headSha: 'b'.repeat(40),
        fromFork: false,
        openedAt: new Date(Date.UTC(2026, 0, day)),
        eventAt: new Date(Date.UTC(2026, 0, day)),
      });
    await open(11, 'Older change', 2);
    const { pullRequest } = await open(12, 'Rename a field', 3);
    await open(99, 'Not for your eyes', 9, strange);

    const { resource } = await addWebhook(admin);
    const { envelope } = await test(resource.id);
    expect(envelope.projectId).toBe(String(project._id));
    expect(envelope.data).toEqual({
      test: true,
      pullRequestId: String(pullRequest._id),
      repository: 'acme/customer-api',
      number: 12,
      title: 'Rename a field',
    });
  });

  it.each([
    [500, 'it broke', 'The receiver answered 500 (Internal Server Error): it broke'],
    [404, '', 'The receiver answered 404 (Not Found)'],
    [410, 'gone', 'The receiver answered 410 (Gone): gone'],
  ])('reports an answer of %i', async (status, body, error) => {
    const { resource } = await addWebhook(admin);
    fakes.fetchRoutes.push({
      prefix: RECEIVER,
      status,
      body,
      headers: { 'content-type': 'text/plain' },
    });
    expect(await test(resource.id)).toMatchObject({ responseStatus: status, error });
  });

  it('explains that redirects are not followed', async () => {
    const { resource } = await addWebhook(admin);
    fakes.fetchRoutes.push({
      prefix: RECEIVER,
      status: 301,
      body: '',
      headers: { location: 'https://elsewhere.example.com/' },
    });
    const result = await test(resource.id);
    expect(result.responseStatus).toBe(301);
    expect(result.error).toMatch(/301 \(Moved Permanently\)\. Redirects are not followed/);
    expect(fakes.fetchCalls).toHaveLength(1);
  });

  it('changes neither the history nor the state, and is audited', async () => {
    const { resource } = await addWebhook(admin);
    await client(admin).patch(`${WEBHOOKS}/${resource.id}`, { active: false });
    fakes.fetchRoutes.push({ prefix: RECEIVER, status: 410, body: '' });
    // A paused webhook can be tested, because people do that before they switch it on.
    await test(resource.id);
    const [after] = (await client(admin).get(WEBHOOKS)).body;
    expect(after).toEqual({ ...resource, active: false });
    expect(await OutboundDelivery.countDocuments()).toBe(0);
    expect(await Job.countDocuments()).toBe(0);
    expect((await auditOf(resource.id)).at(-1)).toMatchObject({
      action: 'webhook.tested',
      actor: { type: 'user', id: String(admin.userId) },
      metadata: { name: 'Release channel', event: 'readiness.decided' },
    });
  });

  it('says so when the secret cannot be read any more, and sends nothing', async () => {
    const { resource } = await addWebhook(admin);
    await OutboundWebhook.updateOne({ _id: resource.id }, { $set: { secretEnc: 'v1:a:b:c' } });
    const result = await test(resource.id);
    expect(result).toMatchObject({ headers: {}, responseStatus: null });
    expect(result.error).toMatch(/signing secret cannot be read/);
    expect(fakes.fetchCalls).toEqual([]);
  });
});

it('knows every event type', async () => {
  const { resource } = await addWebhook(admin, { events: [...OUTBOUND_EVENT_TYPES].reverse() });
  expect(resource.events).toEqual([...OUTBOUND_EVENT_TYPES]);
});
