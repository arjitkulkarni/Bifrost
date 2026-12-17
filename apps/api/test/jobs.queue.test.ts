import { beforeEach, describe, expect, it } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { Job } from '../src/db/models';
import { claimNextJob, drainJobs, enqueue, executeJob, kickWorker } from '../src/jobs/queue';
import { registerDeadJobHook, registerJobHandler } from '../src/jobs/registry';
import { waitForTurn } from '../src/jobs/serial';
import { drainBackground } from '../src/lib/background';
import { resetDatabase } from './helpers';

const publish = (pullRequestId: string, dedupeKey: string) =>
  enqueue('github.publish', { pullRequestId, headSha: 'abc' }, { dedupeKey });

describe('job queue under load', () => {
  beforeEach(async () => {
    await resetDatabase();
    setConfigForTests({ WORKER_MODE: 'off', WORKER_CONCURRENCY: '3' });
  });

  it('runs other jobs while a slow one is still busy', async () => {
    setConfigForTests({ WORKER_MODE: 'inline', WORKER_CONCURRENCY: '2' });
    let finishSlow = () => {};
    const slow = new Promise<void>((resolve) => (finishSlow = resolve));
    const order: string[] = [];
    registerJobHandler('ai.explain', async () => {
      await slow;
      order.push('slow');
    });
    const quickDone = new Promise<void>((resolve) => {
      registerJobHandler('risk.assess', async () => {
        order.push('quick');
        resolve();
      });
    });
    await enqueue('ai.explain', { assessmentId: 'a' });
    await enqueue('risk.assess', { validationRunId: 'r' });
    await quickDone;
    expect(order).toEqual(['quick']);
    finishSlow();
    await drainBackground(5_000);
    expect(order).toEqual(['quick', 'slow']);
  });

  it('picks up a job that is queued while the last lane is finishing', async () => {
    setConfigForTests({ WORKER_MODE: 'inline', WORKER_CONCURRENCY: '1' });
    const seen: string[] = [];
    registerJobHandler('risk.assess', async ({ validationRunId }) => {
      seen.push(validationRunId);
      if (validationRunId === 'first') await enqueue('risk.assess', { validationRunId: 'second' });
    });
    await enqueue('risk.assess', { validationRunId: 'first' });
    await drainBackground(5_000);
    expect(seen).toEqual(['first', 'second']);
    expect(() => kickWorker()).not.toThrow();
    await drainBackground(5_000);
  });

  it('gives up on a job that takes its process down every time', async () => {
    const dead: string[] = [];
    registerDeadJobHook(async (job, error) => {
      if (job.type === 'graph.sync') dead.push(error);
    });
    let calls = 0;
    registerJobHandler('graph.sync', async () => void calls++);
    const job = await enqueue('graph.sync', { projectId: 'p' }, { maxAttempts: 2 });
    // Two earlier attempts ended without an answer, and the lease has run out.
    await Job.updateOne(
      { _id: job!._id },
      { $set: { status: 'running', attempts: 2, lockedBy: 'gone', lockedUntil: new Date(0) } },
    );
    await drainJobs({ maxMs: 5_000 });
    expect(calls).toBe(0);
    expect((await Job.findById(job!._id).lean())?.status).toBe('dead');
    expect(dead).toEqual(['The worker stopped 2 times while running this job']);
  });

  it('lets jobs for the same target run one after the other, in the order they were claimed', async () => {
    const running: string[] = [];
    registerJobHandler('github.publish', async ({ pullRequestId }, ctx) => {
      await waitForTurn(ctx, 'github.publish', { pullRequestId }, 0);
      running.push(`${pullRequestId}:${ctx.jobId}`);
    });
    const a = await publish('pr1', 'a');
    const b = await publish('pr1', 'b');
    const other = await publish('pr2', 'c');
    const first = (await claimNextJob())!;
    const second = (await claimNextJob())!;
    const third = (await claimNextJob())!;
    expect(String(first._id)).toBe(String(a!._id));

    await executeJob(second);
    expect(running).toEqual([]); // the first one is still running
    expect((await Job.findById(b!._id).lean())?.status).toBe('queued');
    await executeJob(third);
    expect(running).toEqual([`pr2:${String(other!._id)}`]); // another target does not wait

    await executeJob(first);
    await drainJobs({ maxMs: 5_000 });
    expect(running.slice(1)).toEqual([`pr1:${String(a!._id)}`, `pr1:${String(b!._id)}`]);
  });

  it('does not wait for a job whose process died', async () => {
    let done = 0;
    registerJobHandler('github.publish', async ({ pullRequestId }, ctx) => {
      await waitForTurn(ctx, 'github.publish', { pullRequestId }, 0);
      done++;
    });
    await Job.create({
      type: 'github.publish',
      payload: { pullRequestId: 'pr1', headSha: 'abc' },
      status: 'running',
      runAt: new Date(),
      attempts: 1,
      lockedBy: 'gone',
      lockedUntil: new Date(Date.now() - 1000),
    });
    await publish('pr1', 'next');
    const claimed = (await Job.findOneAndUpdate(
      { dedupeKey: 'next' },
      { $set: { status: 'running', lockedUntil: new Date(Date.now() + 60_000) } },
      { returnDocument: 'after' },
    ).lean())!;
    await executeJob(claimed);
    expect(done).toBe(1);
  });
});
