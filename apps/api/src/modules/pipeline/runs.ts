import type { Types } from 'mongoose';
import type { EvidenceDraft, PlannedCheck, RunStatus } from '@bifrost/shared';
import { providers } from '../../context';
import { PullRequest, ValidationRun, type IValidationRun } from '../../db/models';
import { correctCount, countResults, insertRunnerEvidence } from './evidence';
import { atHead, isOpenRun } from './heads';
import { missingEvidence } from './runnerEvidence';
import { queueAssessment } from './steps';

/**
 * How a validation run ends.
 *
 * A result, the deadline and a new commit can arrive at the same moment. The status decides who was
 * first: changing it claims the run, and only then is evidence written. `finishedAt` follows when
 * everything is stored. A process that dies in between leaves a run without it, and whoever comes
 * back to that run writes what is missing.
 */

type End = Exclude<RunStatus, 'queued' | 'running'>;

/** Which statuses an end may replace. A run that has ended in another way keeps its first end. */
const MAY_REPLACE: Record<End, readonly RunStatus[]> = {
  completed: ['queued', 'running', 'completed'],
  // Results that were there a moment ago can be gone when an interrupted job comes back for them.
  failed: ['queued', 'running', 'completed', 'failed'],
  timed_out: ['queued', 'running', 'timed_out'],
  cancelled: ['queued', 'running', 'cancelled'],
};

export interface RunEnd {
  status: End;
  /** Why there are no results, in words a person can act on. Null when there are some. */
  error: string | null;
  notes?: string[];
  /** Evidence for each check that has none yet. Without it, each one is missing because of `error`. */
  draftOf?: (check: PlannedCheck) => EvidenceDraft;
  /** For callers that know the run was given up by whoever ended it first. */
  mayReplace?: readonly RunStatus[];
}

/** Returns the run as it is after its end, or null when it has ended in another way. */
export async function endRun(run: IValidationRun, end: RunEnd): Promise<IValidationRun | null> {
  const { status, error, notes = [] } = end;
  const open = { _id: run._id, organizationId: run.organizationId, finishedAt: null };
  const claimed = await ValidationRun.findOneAndUpdate(
    { ...open, status: { $in: end.mayReplace ?? MAY_REPLACE[status] } },
    { $set: { status, error }, $addToSet: { notes: { $each: notes } } },
    { returnDocument: 'after' },
  ).lean<IValidationRun>();
  if (!claimed) return null;

  const now = providers().now();
  const reason = error ?? 'The runner sent no result for this check';
  const draftOf = end.draftOf ?? ((check) => missingEvidence(check, run.headSha, reason));
  await insertRunnerEvidence(claimed, draftOf, now);
  const ended = await ValidationRun.findOneAndUpdate(
    { ...open, status },
    { $set: { finishedAt: now, checksCompleted: await countResults(claimed) } },
    { returnDocument: 'after' },
  ).lean<IValidationRun>();
  if (ended) await correctCount(ended, ended.checksCompleted);
  return ended;
}

/** Ends a run and hands what it found to the assessment. */
export async function endAndAssess(run: IValidationRun, end: RunEnd): Promise<void> {
  const ended = await endRun(run, end);
  if (ended) await assessEndedRun(ended);
}

export async function assessEndedRun(run: IValidationRun): Promise<void> {
  const { matchedCount } = await PullRequest.updateOne(
    { ...atHead(run), pipelineState: { $in: ['validating', 'assessing'] } },
    { $set: { pipelineState: 'assessing' } },
  );
  if (matchedCount > 0) await queueAssessment(run, 'finished');
}

/**
 * For a job that finds its run with an end already. Completes whatever a process that died has left
 * open. False means that the run still needs an answer from its runner.
 */
export async function isSettled(run: IValidationRun): Promise<boolean> {
  if (run.status === 'cancelled') return true;
  if (run.finishedAt) {
    await assessEndedRun(run);
    return true;
  }
  if (run.status === 'failed' || run.status === 'timed_out') {
    await endAndAssess(run, { status: run.status, error: run.error });
    return true;
  }
  return false;
}

/**
 * Calls off runs whose results nobody needs any more. Their jobs notice it and stop, and a result
 * that arrives later is not looked at.
 */
export async function cancelRuns(
  { organizationId }: { organizationId: Types.ObjectId },
  ids: Types.ObjectId[],
  reason: string,
): Promise<void> {
  if (ids.length === 0) return;
  await ValidationRun.updateMany(
    { _id: { $in: ids }, organizationId, ...isOpenRun },
    { $set: { status: 'cancelled', error: reason, finishedAt: providers().now() } },
  );
}

/** For a job that finds out that the commit of its run no longer counts. */
export const cancelOutdated = (run: IValidationRun): Promise<void> =>
  cancelRuns(
    run,
    [run._id],
    'Stopped, because the pull request has a newer commit or is no longer open',
  );
