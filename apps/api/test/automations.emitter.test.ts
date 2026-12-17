import { beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { OutboundEventEnvelope, OutboundEventType } from '@bifrost/shared';
import { Job, OutboundDelivery } from '../src/db/models';
import { emitEvent } from '../src/modules/automations/emitter';
import '../src/modules/automations/jobs';
import { MAX_ATTEMPTS } from '../src/modules/automations/deliver';
import { addWebhook, makeJobsDue } from './automations.helpers';
import { loginAs, resetDatabase, runJobsUntilIdle, type TestSession } from './helpers';
import { fakes, resetFakes } from './setup';

vi.mock('node:dns/promises', () => {
  const dns = { lookup: async () => [{ address: '93.184.216.34', family: 4 }] };
  return { ...dns, default: dns };
});

/**
 * Jobs are repeated after a crash, so whoever announces something may do it twice. What can only
 * happen once must then be the same event again, and what can happen again must not be.
 */

let admin: TestSession;

beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  fakes.fetchRoutes = [{ prefix: 'https://', status: 200, body: 'ok' }];
  admin = await loginAs('admin');
});

const emit = (type: OutboundEventType, data: Record<string, unknown>) =>
  emitEvent(admin.organizationId, type, data);
const sent = () =>
  fakes.fetchCalls.map(({ url, init }) => ({
    to: new URL(url).hostname,
    event: JSON.parse(String(init!.body)) as OutboundEventEnvelope,
  }));
const ids = () => sent().map(({ event }) => event.id);

const ONCE: Array<[OutboundEventType, Record<string, unknown>]> = [
  ['readiness.decided', { assessmentId: '65a1b2c3d4e5f60718293a4b', decision: 'BLOCKED' }],
  ['pull_request.blocked', { assessmentId: '65a1b2c3d4e5f60718293a4b', decision: 'BLOCKED' }],
  ['validation.failed', { assessmentId: '65a1b2c3d4e5f60718293a4b', failedChecks: [] }],
  ['release.created', { releaseId: '65a1b2c3d4e5f60718293a4c', number: 12 }],
];

it.each(ONCE)('tells about %s once, however often it is announced', async (type, data) => {
  await addWebhook(admin, { events: [type] });
  await emit(type, data);
  // The first one still waits.
  await emit(type, data);
  expect(await Job.countDocuments()).toBe(1);
  await runJobsUntilIdle();
  // The first one has arrived. The state around it may have changed since, the event is the same.
  await emit(type, { ...data, title: 'A new title' });
  await runJobsUntilIdle();
  expect(sent()).toEqual([{ to: 'hooks.example.com', event: expect.objectContaining({ data }) }]);
  expect(await OutboundDelivery.countDocuments()).toBe(1);
  expect(await Job.countDocuments()).toBe(1);
  expect(z.uuid().safeParse(ids()[0]).success).toBe(true);
});

it('does not start over for a receiver that has refused it for good', async () => {
  await addWebhook(admin, { events: ['release.created'] });
  fakes.fetchRoutes = [{ prefix: 'https://', status: 500, body: '' }];
  const release = { releaseId: '65a1b2c3d4e5f60718293a4c' };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    // The job that announces it can be repeated at any time in between.
    await emit('release.created', release);
    await makeJobsDue();
    await runJobsUntilIdle();
  }
  await emit('release.created', release);
  await runJobsUntilIdle();
  expect(sent()).toHaveLength(MAX_ATTEMPTS);
  expect(await Job.find().lean()).toEqual([expect.objectContaining({ status: 'dead' })]);
});

it('keeps apart what belongs to different things', async () => {
  await addWebhook(admin, { events: ONCE.map(([type]) => type) });
  const another = ['readiness.decided', { assessmentId: '65a1b2c3d4e5f60718293a4d' }] as const;
  for (const [type, data] of [...ONCE, another]) {
    await emit(type, data);
    await runJobsUntilIdle();
  }
  expect(sent()).toHaveLength(ONCE.length + 1);
  expect(new Set(ids()).size).toBe(ONCE.length + 1);
});

it('completes what a crash has left out', async () => {
  await addWebhook(admin, { url: 'https://first.example.com/', events: ['release.created'] });
  await addWebhook(admin, { url: 'https://second.example.com/', events: ['release.created'] });
  const release = { releaseId: '65a1b2c3d4e5f60718293a4c' };
  const create = Job.create.bind(Job) as (job: object) => Promise<unknown>;
  vi.spyOn(Job, 'create')
    .mockImplementationOnce(((job: object) => create(job)) as never)
    .mockRejectedValueOnce(new Error('no connection'));
  await emit('release.created', release);
  await runJobsUntilIdle();
  expect(sent().map(({ to }) => to)).toEqual(['first.example.com']);

  await emit('release.created', release);
  await runJobsUntilIdle();
  expect(sent().map(({ to }) => to)).toEqual(['first.example.com', 'second.example.com']);
  expect(new Set(ids()).size).toBe(1);
});

it.each([
  // Somebody approves, withdraws that and approves again.
  ['approval.recorded', { pullRequestId: '65a1b2c3d4e5f60718293a4e', action: 'approve' }],
  // Worked, broke, worked, broke again.
  ['release.outcome_recorded', { releaseId: '65a1b2c3d4e5f60718293a4c', outcome: 'incident' }],
  // The pipeline gave up before there was a decision, twice for the same reason.
  ['validation.failed', { pullRequestId: '65a1b2c3d4e5f60718293a4e', runStatus: 'failed' }],
] as const)('tells about %s as often as it happens', async (type, data) => {
  await addWebhook(admin, { events: [type] });
  await emit(type, data);
  await emit(type, data);
  await runJobsUntilIdle();
  expect(sent()).toHaveLength(2);
  expect(new Set(ids()).size).toBe(2);
});
