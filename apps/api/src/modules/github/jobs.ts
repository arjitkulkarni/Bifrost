import { Job, type IJob } from '../../db/models';
import { registerJobHandler } from '../../jobs/registry';
import { waitForTurn } from '../../jobs/serial';
import { RetryLater } from '../../jobs/types';
import { logger } from '../../lib/logger';
import { GitHubUnavailable, publishReadiness } from './publish';

registerJobHandler('github.publish', async (payload, ctx) => {
  // Two of these at the same time could write two comments, or an old status after a new one.
  await waitForTurn(ctx, 'github.publish', { pullRequestId: payload.pullRequestId });
  try {
    return await publishReadiness(payload);
  } catch (err) {
    if (err instanceof GitHubUnavailable) await waitForGitHub(ctx.jobId, err);
    throw err;
  }
});

const PATIENCE_MS = 60 * 60_000;

/**
 * The few attempts of the queue are over in half a minute, and an outage of GitHub can last longer.
 * The commit would then show "pending" for ever, so the job waits about as long again as it has
 * waited already. After an hour the normal rules apply, and the failure is listed under jobs.
 */
async function waitForGitHub(jobId: string, reason: GitHubUnavailable): Promise<void> {
  const job = await Job.findById(jobId).select('createdAt').lean<Pick<IJob, 'createdAt'>>();
  const age = job ? Date.now() - job.createdAt.getTime() : PATIENCE_MS;
  if (age >= PATIENCE_MS) return;
  logger.warn({ jobId, reason: reason.message }, 'GitHub is not available, will publish later');
  throw new RetryLater(Math.min(5 * 60_000, Math.max(5_000, age)), reason.message);
}
