import type { Types } from 'mongoose';
import type { JobsHealthDTO } from '@bifrost/shared';
import { providers } from '../../context';
import { Job } from '../../db/models';
import { iso } from '../../lib/validation';
import { redact } from '../ai/redact';

const DAY_MS = 24 * 3600_000;
const SHOWN_FAILURES = 10;
const SHOWN_ERROR_LENGTH = 500;

/**
 * The background work of one organisation. The queue is shared by everybody on the server, so every
 * number here is filtered: how busy other organisations are is nobody's business.
 *
 * Failures include jobs that are about to be tried again. Otherwise a job that has failed four
 * times and waits for its last attempt would look like ordinary waiting.
 */
export async function jobsHealth(organizationId: Types.ObjectId): Promise<JobsHealthDTO> {
  const yesterday = new Date(providers().now().getTime() - DAY_MS);
  const [queued, running, dead, oldest, failures] = await Promise.all([
    Job.countDocuments({ organizationId, status: 'queued' }),
    Job.countDocuments({ organizationId, status: 'running' }),
    Job.countDocuments({ organizationId, status: 'dead', finishedAt: { $gte: yesterday } }),
    Job.findOne({ organizationId, status: 'queued' })
      .sort({ createdAt: 1 })
      .select('createdAt')
      .lean(),
    Job.find({ organizationId, lastError: { $ne: null }, updatedAt: { $gte: yesterday } })
      .sort({ updatedAt: -1, _id: -1 })
      .limit(SHOWN_FAILURES)
      .select('type attempts lastError finishedAt')
      .lean(),
  ]);
  return {
    queued,
    running,
    dead,
    oldestQueuedAt: iso(oldest?.createdAt),
    recentFailures: failures.map((job) => ({
      id: String(job._id),
      type: job.type,
      attempts: job.attempts,
      // Errors quote git, GitHub or a receiver of webhooks, and those quote credentials at times.
      error: shortened(redact(job.lastError ?? '')),
      finishedAt: iso(job.finishedAt),
    })),
  };
}

const shortened = (text: string) =>
  text.length > SHOWN_ERROR_LENGTH ? `${text.slice(0, SHOWN_ERROR_LENGTH)} …` : text;
