import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobsHealthDTO } from '@bifrost/shared';
import { Job, type IJob } from '../src/db/models';
import { kickWorker } from '../src/jobs/queue';
import { drainBackground } from '../src/lib/background';
import { runMaintenance, startMaintenance } from '../src/modules/jobs/maintenance';
import { expireOverdueRuns } from '../src/modules/pipeline/service';
import { apiKeyFor, auditOf, failure, jobsHealthDto, withKey } from './admin.support';
import { client, loginAs, resetDatabase, type TestSession } from './helpers';
import { resetFakes } from './setup';

vi.mock('../src/modules/pipeline/service', async (original) => ({
  ...(await original<object>()),
  expireOverdueRuns: vi.fn(),
}));
vi.mock('../src/jobs/queue', async (original) => ({
  ...(await original<object>()),
  kickWorker: vi.fn(),
}));

const HEALTH = '/api/v1/jobs/health';
const SWEEP = '/api/v1/jobs/sweep';
const HOUR = 3600_000;
const ago = (ms: number) => new Date(Date.now() - ms);

const job = (session: TestSession | null, values: Partial<IJob> = {}) =>
  Job.collection.insertOne({
    type: 'pr.analyse',
    payload: { pullRequestId: 'not shown' },
    status: 'queued',
    priority: 0,
    runAt: new Date(),
    attempts: 0,
    maxAttempts: 5,
    lockedBy: null,
    lockedUntil: null,
    lastError: null,
    dedupeKey: null,
    organizationId: session?.organizationId ?? null,
    result: null,
    finishedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...values,
  } as never);

const health = async (session: TestSession): Promise<JobsHealthDTO> =>
  jobsHealthDto.parse((await client(session).get(HEALTH)).body);

const nothing: JobsHealthDTO = {
  queued: 0,
  running: 0,
  dead: 0,
  oldestQueuedAt: null,
  recentFailures: [],
};

beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  vi.mocked(expireOverdueRuns).mockReset().mockResolvedValue(0);
  vi.mocked(kickWorker).mockClear();
});
afterEach(() => drainBackground(5_000));

describe('GET /jobs/health', () => {
  it('counts the jobs of the own organisation and no others', async () => {
    const [a, b] = [await loginAs('admin'), await loginAs('admin')];
    expect(await health(a)).toEqual(nothing);
    const first = ago(3 * HOUR);
    await job(a, { createdAt: ago(HOUR) });
    await job(a, { createdAt: first });
    await job(a, { status: 'running' });
    await job(a, { status: 'succeeded', finishedAt: new Date() });
    await job(a, { status: 'dead', lastError: 'recent', finishedAt: ago(23 * HOUR) });
    await job(a, {
      status: 'dead',
      lastError: 'old',
      finishedAt: ago(25 * HOUR),
      updatedAt: ago(25 * HOUR),
    });
    await job(b, { createdAt: ago(9 * HOUR) });
    await job(b, { status: 'dead', lastError: 'theirs', finishedAt: new Date() });
    await job(null, { createdAt: ago(9 * HOUR) });
    const result = await health(a);
    expect(result).toMatchObject({
      queued: 2,
      running: 1,
      dead: 1,
      oldestQueuedAt: first.toISOString(),
    });
    expect(result.recentFailures.map((f) => f.error)).toEqual(['recent']);
  });

  it('lists failures that will be tried again, newest first, at most ten', async () => {
    const admin = await loginAs('admin');
    for (let i = 0; i < 11; i++) {
      await job(admin, {
        status: 'dead',
        attempts: 5,
        lastError: `failure ${i}`,
        finishedAt: ago(i * HOUR),
        updatedAt: ago(i * HOUR),
      });
    }
    await job(admin, { attempts: 2, type: 'github.publish', lastError: 'GitHub is down' });
    const { recentFailures } = await health(admin);
    expect(recentFailures).toHaveLength(10);
    expect(recentFailures[0]).toMatchObject({
      type: 'github.publish',
      attempts: 2,
      error: 'GitHub is down',
      finishedAt: null,
    });
    expect(recentFailures[1]).toMatchObject({ error: 'failure 0', attempts: 5 });
  });

  it('takes secrets out of errors and says when it cut one', async () => {
    const admin = await loginAs('admin');
    const token = `ghp_${'a1B2'.repeat(9)}`;
    await job(admin, {
      status: 'dead',
      finishedAt: new Date(),
      lastError: `git clone https://x:${token}@github.com failed for ada@example.com ${'.'.repeat(900)}`,
    });
    const res = await client(admin).get(HEALTH);
    const [failed] = jobsHealthDto.parse(res.body).recentFailures;
    expect(res.text).not.toContain(token);
    expect(res.text).not.toContain('ada@example.com');
    expect(res.text).not.toContain('not shown');
    expect(failed!.error).toContain('git clone https://[REDACTED]@github.com failed');
    expect(failed!.error).toMatch(/ …$/);
    expect(failed!.error.length).toBeLessThan(510);
  });

  it('is for admins who are signed in', async () => {
    const owner = await loginAs('owner');
    failure(await client(null).get(HEALTH), 401);
    for (const role of ['viewer', 'developer', 'reviewer'] as const) {
      const member = await loginAs(role, { organizationId: owner.organizationId });
      failure(await client(member).get(HEALTH), 403);
    }
    failure(await withKey(await apiKeyFor(owner, ['jobs:sweep']), 'get', HEALTH), 403);
  });
});

describe('POST /jobs/sweep', () => {
  it('keeps the whole server going but answers only with the own numbers', async () => {
    const [a, b] = [await loginAs('admin'), await loginAs('admin')];
    const lost = { status: 'running', lockedBy: 'gone', lockedUntil: ago(1) } as const;
    await job(a, lost);
    await job(b, lost);
    await job(null, lost);
    const res = await client(a).post(SWEEP);
    expect(res.status).toBe(200);
    expect(jobsHealthDto.parse(res.body)).toMatchObject({ queued: 1, running: 0 });
    expect(await Job.countDocuments({ status: 'queued' })).toBe(3);
    expect(vi.mocked(expireOverdueRuns).mock.calls[0]![0]).toBeInstanceOf(Date);
    expect(kickWorker).toHaveBeenCalledTimes(1);
    expect(await auditOf(a.organizationId)).toEqual([]);
  });

  it('can be called by a schedule with an API key', async () => {
    const owner = await loginAs('owner');
    await job(owner);
    const res = await withKey(await apiKeyFor(owner, ['jobs:sweep']), 'post', SWEEP);
    expect(res.status).toBe(200);
    expect(jobsHealthDto.parse(res.body).queued).toBe(1);
    failure(await withKey(await apiKeyFor(owner, ['analytics:read']), 'post', SWEEP), 403);
    failure(await client(null).post(SWEEP), 401);
    for (const role of ['viewer', 'developer', 'reviewer'] as const) {
      const member = await loginAs(role, { organizationId: owner.organizationId });
      failure(await client(member).post(SWEEP), 403);
    }
    expect(expireOverdueRuns).toHaveBeenCalledTimes(1);
  });

  it('reports a failed maintenance without details, and still starts waiting jobs', async () => {
    const admin = await loginAs('admin');
    vi.mocked(expireOverdueRuns).mockRejectedValue(new Error('internal address 10.0.0.5'));
    const res = await client(admin).post(SWEEP);
    expect(failure(res, 500)).toContain('the maintenance did not finish');
    expect(res.text).not.toContain('10.0.0.5');
    expect(kickWorker).toHaveBeenCalledTimes(1);
  });

  it('runs one round for many callers', async () => {
    const admin = await loginAs('admin');
    vi.mocked(expireOverdueRuns).mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(0), 400)),
    );
    const answers = await Promise.all(Array.from({ length: 5 }, () => client(admin).post(SWEEP)));
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(expireOverdueRuns).toHaveBeenCalledTimes(1);
  });
});

describe('maintenance', () => {
  it('returns what it did for the whole server', async () => {
    await job(null, { status: 'running', lockedUntil: ago(1) });
    await job(null, { status: 'running', lockedUntil: new Date(Date.now() + HOUR) });
    vi.mocked(expireOverdueRuns).mockResolvedValue(3);
    expect(await runMaintenance()).toEqual({
      requeuedExpiredLeases: 1,
      expiredRuns: 3,
      prunedPullRequests: 0,
    });
  });

  it('does the other steps when one fails, and says which one did', async () => {
    const id = new Types.ObjectId();
    await job(null, { _id: id, status: 'running', lockedUntil: ago(1) });
    vi.mocked(expireOverdueRuns).mockRejectedValue(new Error('boom'));
    await expect(runMaintenance()).rejects.toThrow('overdue runs');
    expect((await Job.findById(id).lean())!.status).toBe('queued');
    // The next round starts from scratch.
    vi.mocked(expireOverdueRuns).mockResolvedValue(0);
    await expect(runMaintenance()).resolves.toMatchObject({ expiredRuns: 0 });
  });

  it('runs at once and then regularly, also after a failure, until it is stopped', async () => {
    vi.mocked(expireOverdueRuns).mockRejectedValueOnce(new Error('first round fails'));
    const stop = startMaintenance(50);
    await vi.waitFor(() =>
      expect(vi.mocked(expireOverdueRuns).mock.calls.length).toBeGreaterThanOrEqual(3),
    );
    stop();
    await drainBackground(5_000);
    const rounds = vi.mocked(expireOverdueRuns).mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(expireOverdueRuns).toHaveBeenCalledTimes(rounds);
  });
});
