import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { Job } from '../src/db/models';
import { registerJobHandler } from '../src/jobs/registry';
import { drainBackground } from '../src/lib/background';
import host from '../src/vercel';
import { resetDatabase } from './helpers';

/** Where @vercel/functions finds the request it belongs to, on the real host. */
const REQUEST_CONTEXT = Symbol.for('@vercel/request-context');
const globals = globalThis as unknown as Record<symbol, unknown>;

describe('the entry point for Vercel', () => {
  let kept: Promise<unknown>[];
  let ran: string[];

  beforeEach(async () => {
    await resetDatabase();
    kept = [];
    ran = [];
    globals[REQUEST_CONTEXT] = {
      get: () => ({ waitUntil: (promise: Promise<unknown>) => kept.push(promise) }),
    };
    registerJobHandler('graph.sync', async ({ projectId }) => void ran.push(projectId));
    // Every test starts long after the last look at the queue of the test before.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    setConfigForTests({ WORKER_MODE: 'inline' });
  });

  afterEach(async () => {
    await drainBackground(5_000);
    vi.useRealTimers();
    delete globals[REQUEST_CONTEXT];
    setConfigForTests({ WORKER_MODE: 'off' });
  });

  /** A job that became due while nobody called, such as a retry. */
  const overdueJob = (projectId: string) =>
    Job.create({ type: 'graph.sync', payload: { projectId }, runAt: new Date(Date.now() - 1000) });

  it('runs an overdue job because somebody sends a request, and keeps the function alive', async () => {
    await overdueJob('p1');
    const answer = await request(host).get('/api/health').expect(200);
    expect(answer.body.status).toBe('ok');
    // Registered before the answer went out: afterwards the instance may be frozen.
    expect(kept.length).toBeGreaterThan(0);
    await Promise.all(kept);
    await drainBackground(5_000);
    expect(ran).toEqual(['p1']);
    // What the first promise started was registered as well.
    expect(kept.length).toBeGreaterThan(1);
  });

  it('looks at the queue once for a burst of requests, and again a little later', async () => {
    await request(host).get('/api/health').expect(200);
    await drainBackground(5_000);
    await overdueJob('p2');
    kept = [];
    await Promise.all([1, 2, 3, 4].map(() => request(host).get('/api/health').expect(200)));
    expect(kept).toHaveLength(0);
    expect(ran).toEqual([]);
    vi.setSystemTime(Date.now() + 3_000);
    await request(host).get('/api/health').expect(200);
    await drainBackground(5_000);
    expect(ran).toEqual(['p2']);
  });

  it('is an Express application, so that Vercel does not read the body first', async () => {
    expect(typeof (host as { listen?: unknown }).listen).toBe('function');
    const answer = await request(host).get('/api/v1/nothing-here');
    expect(answer.headers['x-powered-by']).toBeUndefined();
    expect(answer.type).toBe('application/json');
    expect(answer.status).toBe(404);
  });
});
