import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { Job, type IJob } from '../db/models';
import { getConfig } from '../config/env';
import { isDuplicateKeyError } from '../lib/errors';
import { logger } from '../lib/logger';
import { runInBackground } from '../lib/background';
import { getJobHandler, onJobDead } from './registry';
import {
  PermanentJobError,
  RetryLater,
  type EnqueueOptions,
  type JobPayloads,
  type JobType,
} from './types';

/**
 * MongoDB-backed job queue with leases.
 *
 * Why not Redis/BullMQ: the API runs as a serverless function on Vercel, where long-lived
 * consumers do not exist. Jobs live in MongoDB; any process (the API after a request via
 * `waitUntil`, a dedicated worker, or a scheduled sweep) can claim due jobs atomically with
 * `findOneAndUpdate`. A claimed job holds a lease; if the process dies, the lease expires and
 * another process re-claims it. Handlers are idempotent, so at-least-once delivery is safe.
 */

const WORKER_ID = `${hostname()}:${process.pid}:${randomBytes(3).toString('hex')}`;
const LEASE_MS = 6 * 60_000;
const MAX_BACKOFF_MS = 5 * 60_000;

export async function enqueue<T extends JobType>(
  type: T,
  payload: JobPayloads[T],
  opts: EnqueueOptions = {},
): Promise<IJob | null> {
  const runAt = opts.runAt ?? new Date(Date.now() + (opts.delayMs ?? 0));
  try {
    const job = await Job.create({
      type,
      payload,
      runAt,
      priority: opts.priority ?? 0,
      maxAttempts: opts.maxAttempts ?? 5,
      dedupeKey: opts.dedupeKey ?? null,
      organizationId: opts.organizationId ? new Types.ObjectId(opts.organizationId) : null,
    });
    if (runAt.getTime() <= Date.now() + 1000) kickWorker();
    return job.toObject();
  } catch (err) {
    // Same dedupeKey already queued or running: the existing job will do the work.
    if (isDuplicateKeyError(err)) return null;
    throw err;
  }
}

/** Atomically claim the next due job (or one whose lease expired). */
export async function claimNextJob(now = new Date()): Promise<IJob | null> {
  return Job.findOneAndUpdate(
    {
      $or: [
        { status: 'queued', runAt: { $lte: now } },
        { status: 'running', lockedUntil: { $lt: now } },
      ],
    },
    {
      $set: {
        status: 'running',
        lockedBy: WORKER_ID,
        lockedUntil: new Date(now.getTime() + LEASE_MS),
      },
      $inc: { attempts: 1 },
    },
    { sort: { priority: -1, runAt: 1 }, returnDocument: 'after' },
  ).lean<IJob>();
}

function backoffMs(attempt: number): number {
  const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.max(0, attempt - 1));
  return Math.round(base * (0.75 + Math.random() * 0.5));
}

const notifyDead = (job: IJob, message: string) =>
  onJobDead(job, message).catch((err: unknown) =>
    logger.error({ err, jobId: String(job._id), type: job.type }, 'dead-job hook failed'),
  );

/** Run one claimed job to completion and record the outcome. */
export async function executeJob(job: IJob): Promise<void> {
  const log = logger.child({ jobId: String(job._id), type: job.type, attempt: job.attempts });
  const owned = { _id: job._id, lockedBy: WORKER_ID };
  if (job.attempts > job.maxAttempts) {
    // The lease ran out again and again: this job takes its process down with it, so stop trying.
    const message = `The worker stopped ${job.maxAttempts} times while running this job`;
    await Job.updateOne(owned, {
      $set: {
        status: 'dead',
        lastError: message,
        finishedAt: new Date(),
        lockedBy: null,
        lockedUntil: null,
      },
    });
    log.error('job exceeded its attempts without an answer');
    await notifyDead(job, message);
    return;
  }
  const handler = getJobHandler(job.type as JobType);
  if (!handler) {
    await Job.updateOne(owned, {
      $set: {
        status: 'dead',
        lastError: `No handler for ${job.type}`,
        finishedAt: new Date(),
        lockedBy: null,
      },
    });
    log.error('no handler registered');
    return;
  }
  const started = Date.now();
  try {
    const result = await handler(job.payload as never, {
      jobId: String(job._id),
      attempt: job.attempts,
      deadline: new Date(started + LEASE_MS - 30_000),
    });
    await Job.updateOne(owned, {
      $set: {
        status: 'succeeded',
        result: result ?? null,
        finishedAt: new Date(),
        lockedBy: null,
        lockedUntil: null,
        lastError: null,
      },
    });
    log.debug({ ms: Date.now() - started }, 'job succeeded');
  } catch (err) {
    if (err instanceof RetryLater) {
      // Not a failure (e.g. polling a runner): reschedule without consuming an attempt.
      await Job.updateOne(owned, {
        $set: {
          status: 'queued',
          runAt: new Date(Date.now() + err.delayMs),
          lockedBy: null,
          lockedUntil: null,
        },
        $inc: { attempts: -1 },
      });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    const permanent = err instanceof PermanentJobError;
    const exhausted = job.attempts >= job.maxAttempts;
    if (permanent || exhausted) {
      await Job.updateOne(owned, {
        $set: {
          status: 'dead',
          lastError: message.slice(0, 2000),
          finishedAt: new Date(),
          lockedBy: null,
          lockedUntil: null,
        },
      });
      log.error({ err }, permanent ? 'job failed permanently' : 'job exhausted retries');
      await notifyDead(job, message);
    } else {
      await Job.updateOne(owned, {
        $set: {
          status: 'queued',
          lastError: message.slice(0, 2000),
          runAt: new Date(Date.now() + backoffMs(job.attempts)),
          lockedBy: null,
          lockedUntil: null,
        },
      });
      log.warn({ err }, 'job failed, will retry');
    }
  }
}

/**
 * Process due jobs until none remain or `maxMs` elapses. Returns the number processed.
 * `filter` lets tests restrict processing to specific job types.
 */
export async function drainJobs(opts: { maxMs?: number; maxJobs?: number } = {}): Promise<number> {
  const deadline = Date.now() + (opts.maxMs ?? 240_000);
  const maxJobs = opts.maxJobs ?? Infinity;
  let processed = 0;
  while (Date.now() < deadline && processed < maxJobs) {
    const job = await claimNextJob();
    if (!job) break;
    await executeJob(job);
    processed++;
  }
  return processed;
}

let lanes = 0;
let kicks = 0;

/**
 * Works through due jobs until none is left. A process has at most WORKER_CONCURRENCY lanes, so a
 * slow job occupies one of them and the others go on.
 */
async function runLane(maxMs: number): Promise<void> {
  if (lanes >= getConfig().WORKER_CONCURRENCY) return;
  lanes++;
  try {
    let seen: number;
    do {
      seen = kicks;
      await drainJobs({ maxMs });
      // A job queued after the last look would otherwise wait for the next poll, and a serverless
      // function has none.
    } while (seen !== kicks);
  } finally {
    lanes--;
  }
}

/**
 * Ask this process to process due jobs soon. In `inline` mode they run in the background of the
 * current invocation (kept alive with waitUntil on Vercel).
 */
export function kickWorker(): void {
  if (getConfig().WORKER_MODE !== 'inline') return;
  kicks++;
  runInBackground('job-drain', () => runLane(process.env.VERCEL ? 240_000 : 60_000));
}

/** Re-queue jobs whose leases expired and report queue health (used by the sweep endpoint). */
export async function sweepJobs() {
  const now = new Date();
  const expired = await Job.updateMany(
    { status: 'running', lockedUntil: { $lt: now } },
    { $set: { status: 'queued', lockedBy: null, lockedUntil: null, runAt: now } },
  );
  const [queued, running, dead] = await Promise.all([
    Job.countDocuments({ status: 'queued' }),
    Job.countDocuments({ status: 'running' }),
    Job.countDocuments({
      status: 'dead',
      updatedAt: { $gte: new Date(Date.now() - 24 * 3600_000) },
    }),
  ]);
  const due = await Job.countDocuments({ status: 'queued', runAt: { $lte: now } });
  return { requeuedExpiredLeases: expired.modifiedCount, queued, due, running, deadLast24h: dead };
}

/**
 * Poll loop for long-running hosts (worker process, or the dev server in inline mode). It does not
 * wait for a lane to finish: a delayed job has to start on time while another one takes minutes.
 */
export function startPollingLoop(intervalMs = getConfig().WORKER_POLL_MS): () => void {
  const timer = setInterval(() => runInBackground('job-poll', () => runLane(60_000)), intervalMs);
  return () => clearInterval(timer);
}

export const workerId = () => WORKER_ID;
