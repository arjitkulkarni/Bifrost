import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutboundEventEnvelope, OutboundEventType } from '@bifrost/shared';
import { AuditLog, Job, OutboundDelivery, OutboundWebhook } from '../src/db/models';
import { guardedFetch } from '../src/lib/safeHttp';
import { setProviders } from '../src/context';
import {
  MAX_ATTEMPTS,
  MAX_FAILURES_IN_A_ROW,
  deliverEvent,
} from '../src/modules/automations/deliver';
import { emitEvent } from '../src/modules/automations/emitter';
import '../src/modules/automations/jobs';
import {
  RECEIVER,
  WEBHOOKS,
  addWebhook,
  auditOf,
  makeJobsDue,
  readEvent,
} from './automations.helpers';
import { client, loginAs, resetDatabase, runJobsUntilIdle, type TestSession } from './helpers';
import { closeServers, httpServer } from './safeHttp.helpers';
import { fakes, resetFakes } from './setup';

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ ...dns, default: dns }));

let admin: TestSession;

beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  dns.lookup.mockReset().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  admin = await loginAs('admin');
});
afterEach(closeServers);

const answer = (status: number, body: unknown = '', headers = { 'content-type': 'text/plain' }) => {
  fakes.fetchRoutes = [{ prefix: 'https://', status, body, headers }];
};
const emit = (type: OutboundEventType = 'readiness.decided', data = { number: 12 }) =>
  emitEvent(admin.organizationId, type, data);
const history = (webhookId: string) =>
  OutboundDelivery.find({ webhookId }).sort({ createdAt: 1, _id: 1 }).lean();
const stored = async (id: string) => (await OutboundWebhook.findById(id).lean())!;
const sentHeaders = (call: number) =>
  fakes.fetchCalls[call]!.init!.headers as Record<string, string>;

/** Runs the next attempt of everything that waits, without waiting for it. */
async function nextAttempt() {
  await makeJobsDue();
  return runJobsUntilIdle();
}

describe('a delivery', () => {
  it('reaches the receiver signed, and is recorded', async () => {
    fakes.now = new Date('2026-03-01T10:00:00.900Z');
    const { resource, secret } = await addWebhook(admin);
    answer(200, 'ok');
    expect(await emit()).toBe(1);
    await runJobsUntilIdle();

    expect(fakes.fetchCalls).toHaveLength(1);
    const { url, init } = fakes.fetchCalls[0]!;
    expect(url).toBe(RECEIVER);
    expect(init!.method).toBe('POST');
    const event = readEvent(secret, sentHeaders(0), String(init!.body));
    expect(event).toEqual({
      id: expect.any(String),
      type: 'readiness.decided',
      occurredAt: expect.any(String),
      organizationId: String(admin.organizationId),
      projectId: null,
      data: { number: 12 },
    });
    expect(sentHeaders(0)).toMatchObject({
      'Content-Type': 'application/json',
      'X-Bifrost-Event': 'readiness.decided',
      'X-Bifrost-Delivery': event!.id,
      'X-Bifrost-Timestamp': String(Date.UTC(2026, 2, 1, 10) / 1000),
    });

    const [row] = await history(resource.id);
    expect(row).toMatchObject({
      organizationId: admin.organizationId,
      eventId: event!.id,
      eventType: 'readiness.decided',
      attempt: 1,
      status: 'delivered',
      responseStatus: 200,
      error: null,
    });
    expect(await stored(resource.id)).toMatchObject({
      lastDeliveryStatus: 200,
      lastDeliveryAt: row!.createdAt,
      failureCount: 0,
      active: true,
    });
    expect((await Job.findOne().lean())!.status).toBe('succeeded');
  });

  it('cannot be forged without the secret or replayed with another time', async () => {
    const { secret } = await addWebhook(admin);
    answer(200);
    await emit();
    await runJobsUntilIdle();
    const body = String(fakes.fetchCalls[0]!.init!.body);
    const headers = sentHeaders(0);
    expect(readEvent(secret, headers, body)).not.toBeNull();
    expect(readEvent('whsec_guessed', headers, body)).toBeNull();
    expect(readEvent(secret, headers, body.replace('12', '13'))).toBeNull();
    const later = {
      ...headers,
      'X-Bifrost-Timestamp': `${Number(headers['X-Bifrost-Timestamp']) + 1}`,
    };
    expect(readEvent(secret, later, body)).toBeNull();
  });

  it('goes to the webhooks that listen to the event, and to no other organisation', async () => {
    const { resource: first } = await addWebhook(admin, { url: 'https://one.example.com/' });
    await addWebhook(admin, { url: 'https://two.example.com/', events: ['release.created'] });
    const { resource: paused } = await addWebhook(admin, { url: 'https://three.example.com/' });
    await client(admin).patch(`${WEBHOOKS}/${paused.id}`, { active: false });
    await addWebhook(await loginAs('admin'), { url: 'https://four.example.com/' });
    const { resource: fifth } = await addWebhook(admin, { url: 'https://five.example.com/' });

    answer(200);
    expect(await emit()).toBe(2);
    await runJobsUntilIdle();
    expect(fakes.fetchCalls.map(({ url }) => url).sort()).toEqual([
      'https://five.example.com/',
      'https://one.example.com/',
    ]);
    // One event, so every receiver sees the same id.
    const ids = [...(await history(first.id)), ...(await history(fifth.id))].map((d) => d.eventId);
    expect(new Set(ids).size).toBe(1);
  });

  it('takes any 2xx for a yes', async () => {
    const { resource } = await addWebhook(admin);
    for (const status of [201, 202, 204, 299]) {
      fakes.fetchRoutes = [];
      setProviders({ fetch: (async () => new Response(null, { status })) as typeof fetch });
      await emit();
      await runJobsUntilIdle();
      expect(await stored(resource.id)).toMatchObject({
        lastDeliveryStatus: status,
        failureCount: 0,
      });
    }
    expect((await history(resource.id)).map((row) => row.status)).toEqual(
      Array(4).fill('delivered'),
    );
  });
});

describe('a receiver that fails', () => {
  it('gets the same event again with growing pauses, six times in all', async () => {
    const { resource, secret } = await addWebhook(admin);
    answer(503, 'down for maintenance');
    await emit();
    const pauses: number[] = [];
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      fakes.now = new Date(Date.UTC(2026, 0, 1, attempt));
      await nextAttempt();
      const job = (await Job.findOne().lean())!;
      pauses.push((job.runAt.getTime() - Date.now()) / 1000);
      expect(job.status).toBe(attempt < MAX_ATTEMPTS ? 'queued' : 'dead');
      expect(await stored(resource.id)).toMatchObject({ failureCount: attempt, active: true });
    }
    expect(MAX_ATTEMPTS).toBe(6);
    // 10 seconds, 1 minute, 5 minutes, 30 minutes, 2 hours, a quarter more or less.
    [10, 60, 300, 1800, 7200].forEach((seconds, i) => {
      expect(pauses[i]).toBeGreaterThan(seconds * 0.75 - 2);
      expect(pauses[i]).toBeLessThanOrEqual(seconds * 1.25);
    });

    const bodies = fakes.fetchCalls.map(({ init }) => String(init!.body));
    expect(bodies).toHaveLength(MAX_ATTEMPTS);
    expect(new Set(bodies).size).toBe(1);
    const headers = fakes.fetchCalls.map((_, i) => sentHeaders(i));
    expect(new Set(headers.map((h) => h['X-Bifrost-Delivery'])).size).toBe(1);
    // The time is signed, so every attempt has its own signature, and each one is right.
    expect(new Set(headers.map((h) => h['X-Bifrost-Signature'])).size).toBe(MAX_ATTEMPTS);
    headers.forEach((h, i) => expect(readEvent(secret, h, bodies[i]!)).not.toBeNull());

    const rows = await history(resource.id);
    expect(rows.map(({ attempt }) => attempt)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const row of rows) {
      expect(row).toMatchObject({
        status: 'failed',
        responseStatus: 503,
        error: 'The receiver answered 503 (Service Unavailable): down for maintenance',
      });
    }
    expect((await Job.findOne().lean())!.lastError).toMatch(/answered 503/);
    await nextAttempt();
    expect(fakes.fetchCalls).toHaveLength(MAX_ATTEMPTS);
  });

  it('is forgiven as soon as it accepts one', async () => {
    const { resource } = await addWebhook(admin);
    answer(500);
    await emit();
    await nextAttempt();
    await nextAttempt();
    expect(await stored(resource.id)).toMatchObject({ failureCount: 2, lastDeliveryStatus: 500 });
    answer(200);
    await nextAttempt();
    expect(await stored(resource.id)).toMatchObject({ failureCount: 0, lastDeliveryStatus: 200 });
    expect((await history(resource.id)).map(({ attempt, status }) => [attempt, status])).toEqual([
      [1, 'failed'],
      [2, 'failed'],
      [3, 'delivered'],
    ]);
    expect((await Job.findOne().lean())!.status).toBe('succeeded');
  });

  it('has a reason when no answer arrives', async () => {
    const { resource } = await addWebhook(admin);
    setProviders({
      fetch: (async () => {
        throw Object.assign(new TypeError('fetch failed 10.1.1.1:443'), {
          cause: { code: 'ECONNREFUSED' },
        });
      }) as typeof fetch,
    });
    await emit();
    await runJobsUntilIdle();
    expect((await history(resource.id))[0]).toMatchObject({
      status: 'failed',
      responseStatus: null,
      error: 'The host refused the connection',
    });
    const after = await stored(resource.id);
    expect(after).toMatchObject({ lastDeliveryStatus: null, failureCount: 1 });
    expect(after.lastDeliveryAt).toBeInstanceOf(Date);
  });

  it('may complain, but not store secrets, markup or endless text here', async () => {
    const { resource } = await addWebhook(admin);
    const errors: Array<string | null> = [];
    for (const [body, type] of [
      ['{"hint":"Activate\\n the workflow","token":"ghp_abcdefghijklmnopqrstuvwxyz0123"}', 'json'],
      [`line one\r\n\u0007line two ${'x'.repeat(5_000)}`, 'plain'],
      ['<html><h1>Bad gateway</h1></html>', 'html'],
    ] as const) {
      await OutboundDelivery.deleteMany({});
      await Job.deleteMany({});
      answer(502, body, { 'content-type': `text/${type}` });
      await emit();
      await runJobsUntilIdle();
      errors.push((await history(resource.id))[0]!.error);
    }
    expect(errors[0]).toContain('Activate\\n the workflow');
    expect(errors[0]).not.toContain('ghp_');
    expect(errors[1]).toMatch(/^The receiver answered 502 \(Bad Gateway\): line one line two x+…$/);
    expect(errors[1]!.length).toBeLessThan(400);
    expect(errors[2]).toBe('The receiver answered 502 (Bad Gateway)');
  });
});

describe('switching a webhook off', () => {
  it('happens at once when the receiver says that it is gone', async () => {
    const { resource } = await addWebhook(admin);
    answer(410);
    await emit();
    await runJobsUntilIdle();
    expect(await stored(resource.id)).toMatchObject({
      active: false,
      lastDeliveryStatus: 410,
      failureCount: 1,
    });
    expect((await auditOf(resource.id)).at(-1)).toMatchObject({
      organizationId: admin.organizationId,
      action: 'webhook.updated',
      actor: { type: 'system', id: null, name: null },
      metadata: {
        name: 'Release channel',
        changed: ['active'],
        reason: 'The receiver answered 410 (Gone)',
      },
    });
    expect((await Job.findOne().lean())!.status).toBe('dead');
    expect(await emit()).toBe(0);
  });

  it('happens after twenty failures in a row, with one entry in the audit log', async () => {
    const { resource } = await addWebhook(admin);
    answer(500);
    await OutboundWebhook.updateOne(
      { _id: resource.id },
      { $set: { failureCount: MAX_FAILURES_IN_A_ROW - 2 } },
    );
    await emit();
    await runJobsUntilIdle();
    expect(await stored(resource.id)).toMatchObject({ active: true, failureCount: 19 });

    // Several deliveries cross the line together.
    const events = ['a', 'b', 'c'].map((id) => ({
      id,
      type: 'readiness.decided',
      occurredAt: new Date().toISOString(),
      organizationId: String(admin.organizationId),
      projectId: null,
      data: {},
    }));
    const results = await Promise.allSettled(
      events.map((event) => deliverEvent({ webhookId: resource.id, event })),
    );
    expect(results.every(({ status }) => status === 'rejected')).toBe(true);
    const after = await stored(resource.id);
    expect(after.active).toBe(false);
    expect(after.failureCount).toBeGreaterThanOrEqual(20);
    const switchedOff = (await auditOf(resource.id)).filter((e) => e.action === 'webhook.updated');
    expect(switchedOff).toEqual([
      expect.objectContaining({
        metadata: {
          name: 'Release channel',
          changed: ['active'],
          reason: '20 deliveries in a row failed',
        },
      }),
    ]);

    // What still waits for another attempt is dropped without a request.
    const requests = fakes.fetchCalls.length;
    await nextAttempt();
    expect(fakes.fetchCalls).toHaveLength(requests);
  });

  it('is undone by an admin, who gets a full new count', async () => {
    const { resource } = await addWebhook(admin);
    await OutboundWebhook.updateOne(
      { _id: resource.id },
      { $set: { failureCount: 25, active: false } },
    );
    await client(admin).patch(`${WEBHOOKS}/${resource.id}`, { active: true });
    answer(500);
    await emit();
    await runJobsUntilIdle();
    expect(await stored(resource.id)).toMatchObject({ active: true, failureCount: 1 });
  });
});

describe('what changes while an event waits for its next attempt', () => {
  const waiting = async () => {
    const { resource } = await addWebhook(admin);
    answer(500);
    await emit();
    await runJobsUntilIdle();
    expect(fakes.fetchCalls).toHaveLength(1);
    answer(200);
    return resource;
  };

  it.each([
    ['paused', { active: false }],
    ['switched to other events', { events: ['release.created'] }],
  ])('drops it when the webhook was %s', async (_what, patch) => {
    const resource = await waiting();
    await client(admin).patch(`${WEBHOOKS}/${resource.id}`, patch);
    await nextAttempt();
    expect(fakes.fetchCalls).toHaveLength(1);
    expect(await Job.findOne().lean()).toMatchObject({
      status: 'succeeded',
      result: { skipped: expect.stringContaining('no longer listens') },
    });
    expect(await history(resource.id)).toHaveLength(1);
  });

  it('drops it when the webhook was deleted', async () => {
    const resource = await waiting();
    await client(admin).delete(`${WEBHOOKS}/${resource.id}`);
    await nextAttempt();
    expect(fakes.fetchCalls).toHaveLength(1);
    expect(await history(resource.id)).toEqual([]);
  });

  it('sends it to the new address after a change', async () => {
    const resource = await waiting();
    const url = 'https://new.example.com/hook';
    await client(admin).patch(`${WEBHOOKS}/${resource.id}`, { url });
    await nextAttempt();
    expect(fakes.fetchCalls.at(-1)!.url).toBe(url);
    expect((await history(resource.id)).at(-1)).toMatchObject({ attempt: 2, status: 'delivered' });
  });

  it('does not hold the answer of the old address against the new one', async () => {
    const { resource } = await addWebhook(admin);
    setProviders({
      fetch: (async () => {
        // The address changes while the old receiver is still thinking.
        await client(admin).patch(`${WEBHOOKS}/${resource.id}`, {
          url: 'https://new.example.com/hook',
        });
        return new Response('', { status: 410 });
      }) as typeof fetch,
    });
    await emit();
    await runJobsUntilIdle();
    expect(await stored(resource.id)).toMatchObject({
      active: true,
      failureCount: 0,
      lastDeliveryStatus: null,
    });
    resetFakes();
    answer(200);
    await nextAttempt();
    expect(fakes.fetchCalls.map(({ url }) => url)).toEqual(['https://new.example.com/hook']);
  });
});

describe('running the job again', () => {
  const event = (): OutboundEventEnvelope => ({
    id: 'event-1',
    type: 'readiness.decided',
    occurredAt: '2026-01-01T00:00:00.000Z',
    organizationId: String(admin.organizationId),
    projectId: null,
    data: {},
  });
  const run = (webhookId: string, envelope = event()) =>
    deliverEvent({ webhookId, event: envelope as unknown as Record<string, unknown> });

  it('does not send an event twice that has arrived', async () => {
    const { resource } = await addWebhook(admin);
    answer(200);
    await run(resource.id);
    expect(await run(resource.id)).toEqual({ skipped: 'Already delivered' });
    expect(fakes.fetchCalls).toHaveLength(1);
    expect(await history(resource.id)).toHaveLength(1);
  });

  it('does not reach the webhook of another organisation', async () => {
    const { resource } = await addWebhook(admin);
    const stranger = await loginAs('admin');
    const foreign = { ...event(), organizationId: String(stranger.organizationId) };
    expect(await run(resource.id, foreign)).toHaveProperty('skipped');
    expect(fakes.fetchCalls).toEqual([]);
  });

  it('fails visibly when the secret cannot be read any more', async () => {
    const { resource } = await addWebhook(admin);
    await OutboundWebhook.updateOne({ _id: resource.id }, { $set: { secretEnc: 'v1:a:b:c' } });
    await emit();
    await runJobsUntilIdle();
    expect((await history(resource.id))[0]).toMatchObject({
      status: 'failed',
      responseStatus: null,
      error: expect.stringContaining('Delete this webhook and add it again'),
    });
    expect(fakes.fetchCalls).toEqual([]);
  });
});

describe('over a real connection', () => {
  beforeEach(() => setProviders({ fetch: guardedFetch }));

  it('arrives at a receiver that checks the signature', async () => {
    const received: Array<OutboundEventEnvelope | null> = [];
    let secret = '';
    const server = await httpServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received.push(readEvent(secret, req.headers, body));
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"message":"started"}');
      });
    });
    // A developer's n8n on the same machine. Production refuses http and loopback addresses.
    const created = await addWebhook(admin, { url: `${server.url}/webhook/release` });
    secret = created.secret;
    await emitEvent(admin.organizationId, 'readiness.decided', { title: 'Größe „ändern“ ✓' });
    await runJobsUntilIdle();
    expect(received).toEqual([
      expect.objectContaining({ data: { title: 'Größe „ändern“ ✓' }, type: 'readiness.decided' }),
    ]);
    expect((await history(created.resource.id))[0]).toMatchObject({ status: 'delivered' });
  });

  it('refuses an address that has moved into a private network since it was added', async () => {
    const { resource } = await addWebhook(admin);
    dns.lookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }]);
    await emit();
    await runJobsUntilIdle();
    const error = expect.stringMatching(/^hooks\.example\.com leads to a private or reserved/);
    expect((await history(resource.id))[0]).toMatchObject({ responseStatus: null, error });
    const test = await client(admin).post(`${WEBHOOKS}/${resource.id}/test`);
    expect(test.body).toMatchObject({ responseStatus: null, error });
  });

  it('does not follow a redirect', async () => {
    const inside = await httpServer((_req, res) => res.end('internal'));
    const server = await httpServer((_req, res) => {
      res.writeHead(307, { location: `${inside.url}/admin` }).end();
    });
    const { resource } = await addWebhook(admin, { url: `${server.url}/` });
    await emit();
    await runJobsUntilIdle();
    expect((await history(resource.id))[0]).toMatchObject({
      status: 'failed',
      responseStatus: 307,
    });
    expect(inside.accepted).toBe(0);
  });
});

it('leaves neither the address nor the secret in the audit log', async () => {
  const url = 'https://hooks.example.com/services/cGF0aC10b2tlbg';
  const { secret } = await addWebhook(admin, { url });
  answer(410);
  await emit();
  await runJobsUntilIdle();
  const log = JSON.stringify(await AuditLog.find().lean());
  expect(log).not.toContain('cGF0aC10b2tlbg');
  expect(log).not.toContain(secret);
});
