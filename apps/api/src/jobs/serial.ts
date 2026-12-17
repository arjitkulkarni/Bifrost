import { Job } from '../db/models';
import { RetryLater, type JobContext, type JobPayloads, type JobType } from './types';

/**
 * Lets jobs that work on the same thing run one after the other.
 *
 * Handlers read the current state and write a result. When two of them overlap, the one that read
 * first may write last, and an outdated result stays. Call this at the start of a handler: if
 * another job of the same type and target was claimed earlier and is still running, this one goes
 * back to the queue for a moment. Whoever runs last has then also read last.
 *
 * The order is the order of claiming, which `lockedUntil` records. A job whose process died no
 * longer holds the others up once its lease is over.
 */
export async function waitForTurn<T extends JobType>(
  ctx: Pick<JobContext, 'jobId'>,
  type: T,
  target: Partial<JobPayloads[T]>,
  retryMs = 1000,
): Promise<void> {
  const own = await Job.findById(ctx.jobId).select('lockedUntil').lean();
  if (!own?.lockedUntil) return;
  const sameTarget = Object.fromEntries(
    Object.entries(target).map(([key, value]) => [`payload.${key}`, value]),
  );
  const earlier = await Job.exists({
    type,
    status: 'running',
    ...sameTarget,
    $and: [
      { lockedUntil: { $gt: new Date() } },
      {
        $or: [
          { lockedUntil: { $lt: own.lockedUntil } },
          { lockedUntil: own.lockedUntil, _id: { $lt: own._id } },
        ],
      },
    ],
  });
  if (earlier) throw new RetryLater(retryMs, `waiting for job ${String(earlier._id)}`);
}
