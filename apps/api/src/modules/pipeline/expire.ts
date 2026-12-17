import {
  PullRequest,
  ValidationRun,
  type IPullRequest,
  type IValidationRun,
} from '../../db/models';
import { logger } from '../../lib/logger';
import { WORKING_STATES } from '../pullRequests/current';
import { failPipeline } from './failPipeline';
import { ACTIVE_RUN, READING, commitOf, findNewestRun, findRun } from './heads';
import { advanceRun, timeOut } from './poll';
import { assessEndedRun } from './runs';
import { findOpenAnalyses } from './steps';

/**
 * Finds work whose job was lost, for example because the server stopped at a bad moment. It looks
 * at the whole server, and every change names the organisation of its row.
 */

const STUCK_AFTER_MS = 2 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** Returns how many runs were brought to an end. */
export async function expireOverdueRuns(now: Date): Promise<number> {
  const stuckSince = new Date(now.getTime() - STUCK_AFTER_MS);
  const overdue = await ValidationRun.find({
    finishedAt: null,
    $or: [
      { status: { $in: ACTIVE_RUN }, deadlineAt: { $lt: now } },
      { status: { $in: ACTIVE_RUN }, deadlineAt: null, createdAt: { $lt: stuckSince } },
      // Ends that were interrupted. The job that began them normally completes them much earlier.
      {
        status: { $in: ['completed', 'failed', 'timed_out'] },
        deadlineAt: { $lt: now, $gt: new Date(now.getTime() - DAY_MS) },
      },
    ],
  })
    .sort({ _id: 1 })
    .lean<IValidationRun[]>();
  let ended = 0;
  for (const run of overdue) {
    if (await attempt('run', run._id, () => endOverdue(run))) ended += 1;
  }

  const abandoned = await PullRequest.find({
    githubState: 'open',
    pipelineState: { $in: WORKING_STATES },
    updatedAt: { $lt: stuckSince },
  }).lean<IPullRequest[]>();
  for (const pullRequest of abandoned) {
    await attempt('pull request', pullRequest._id, () => resumeOrFail(pullRequest));
  }
  return ended;
}

/** One row that causes an error must not keep the others waiting. */
async function attempt(what: string, id: unknown, work: () => Promise<boolean>): Promise<boolean> {
  try {
    return await work();
  } catch (err) {
    logger.error({ err, id: String(id) }, `an overdue ${what} could not be handled`);
    return false;
  }
}

/** The runner is asked one last time, because its answer may be there and only the job is gone. */
async function endOverdue(run: IValidationRun): Promise<boolean> {
  if ((await advanceRun(run)) !== null) await timeOut(run);
  return Boolean((await findRun(String(run._id)))?.finishedAt);
}

async function resumeOrFail(pullRequest: IPullRequest): Promise<boolean> {
  if ((await findOpenAnalyses(pullRequest)).length > 0) return false;
  const commit = commitOf(pullRequest);
  const run = READING.includes(pullRequest.pipelineState) ? null : await findNewestRun(commit);
  // A run that is still open has a limit of its own.
  if (run && !run.finishedAt) return false;
  if (run) {
    await assessEndedRun(run);
    return true;
  }
  await failPipeline(commit, {
    reason: 'The analysis was interrupted and did not continue',
    from: WORKING_STATES,
    cause: `abandoned:${pullRequest.updatedAt.getTime()}`,
  });
  return true;
}
