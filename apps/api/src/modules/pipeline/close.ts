import { setTimeout as pause } from 'node:timers/promises';
import type { Types } from 'mongoose';
import {
  AuditLog,
  PullRequest,
  ValidationRun,
  type IAuditLog,
  type IPullRequest,
  type IValidationRun,
} from '../../db/models';
import { iso, toObjectId } from '../../lib/validation';
import { recordAudit } from '../audit/service';
import { WORKING_STATES, currentResult } from '../pullRequests/current';
import { isReleaseRecorded, recordRelease } from './release';
import { endRun } from './runs';
import { queuePublication } from './steps';
import type { PullRequestClosedInput } from './types';

/**
 * How long a second report of the same end leaves the work to the first one. Far longer than the
 * work takes, and shorter than the ten seconds that GitHub waits for an answer.
 */
const GIVE_WAY_MS = 5_000;
const LOOK_AGAIN_MS = 100;

/**
 * A pull request was closed or merged. GitHub can report that twice, also at the same moment, and a
 * report can be repeated because the first one failed halfway. Whoever changes the row does what
 * follows. Anybody else waits for that, and does only what is still missing.
 */
export async function handlePullRequestClosed(input: PullRequestClosedInput): Promise<void> {
  const { merged, closedAt, mergeSha, actor } = input;
  const _id = toObjectId(input.pullRequestId);
  const githubState = merged ? 'merged' : 'closed';
  const changed = await PullRequest.findOneAndUpdate(
    // A merge is final. A report that it was only closed can come later and is wrong then.
    { _id, githubState: { $in: merged ? ['open', 'closed'] : ['open'] } },
    {
      $set: { githubState, closedAt, ...(merged ? { mergedAt: closedAt, mergeSha } : {}) },
      $max: { lastEventAt: closedAt },
    },
    { returnDocument: 'after' },
  ).lean<IPullRequest>();
  const pullRequest = changed ?? (await takeOver(_id, githubState));
  if (!pullRequest) return;

  await stopPipeline(pullRequest);
  if (!(await isEndRecorded(pullRequest))) await recordEnd(pullRequest, actor);
  if (merged) await recordRelease(pullRequest, actor);
}

/**
 * For the report of an end that is stored already. Null when everything that follows from it has
 * been done. Otherwise whoever was at it is given time, and then exactly one of those who wait
 * takes over: the row keeps the moment of its last change, and only one can replace that.
 */
async function takeOver(
  _id: Types.ObjectId,
  githubState: 'merged' | 'closed',
): Promise<IPullRequest | null> {
  for (;;) {
    const pullRequest = await PullRequest.findOne({ _id, githubState }).lean<IPullRequest>();
    if (!pullRequest || (await isDone(pullRequest))) return null;
    const { updatedAt } = pullRequest;
    // Rows get this time from the clock of a server and not from the one of the rules.
    if (Date.now() - updatedAt.getTime() >= GIVE_WAY_MS) {
      const claimed = await PullRequest.findOneAndUpdate(
        { _id, githubState, updatedAt },
        { $set: { githubState } },
        { returnDocument: 'after' },
      ).lean<IPullRequest>();
      if (claimed) return claimed;
    }
    await pause(LOOK_AGAIN_MS);
  }
}

const isDone = async (pullRequest: IPullRequest): Promise<boolean> =>
  (await isEndRecorded(pullRequest)) &&
  (pullRequest.githubState !== 'merged' || (await isReleaseRecorded(pullRequest)));

/** Nothing is checked any more, and the report must not look as if something still were. */
async function stopPipeline(pullRequest: IPullRequest): Promise<void> {
  const { _id, organizationId, githubState } = pullRequest;
  const open = await ValidationRun.find({
    organizationId,
    pullRequestId: _id,
    finishedAt: null,
  }).lean<IValidationRun[]>();
  for (const run of open) {
    await endRun(run, {
      status: 'cancelled',
      error: `Stopped, because the pull request was ${githubState} before the checks had finished`,
    });
  }
  const stopped = await PullRequest.findOneAndUpdate(
    { _id, organizationId, githubState, pipelineState: { $in: WORKING_STATES } },
    {
      $set: currentResult(pullRequest)?.decision
        ? { pipelineState: 'reported', pipelineError: null }
        : {
            pipelineState: 'failed',
            pipelineError: `The pull request was ${githubState} before its analysis had finished.`,
          },
    },
    { returnDocument: 'after' },
  ).lean<IPullRequest>();
  // The commit on GitHub would otherwise show a check that never ends.
  if (stopped) await queuePublication(stopped, `closed:${iso(stopped.closedAt)}`);
}

/** The time is part of the entry: a pull request can be closed, opened again and closed again. */
const metadataOf = (pullRequest: IPullRequest) => ({
  repository: pullRequest.repoFullName,
  number: pullRequest.number,
  merged: pullRequest.githubState === 'merged',
  closedAt: iso(pullRequest.closedAt),
});

const isEndRecorded = async (pullRequest: IPullRequest): Promise<boolean> => {
  const { merged, closedAt } = metadataOf(pullRequest);
  const entry = await AuditLog.exists({
    organizationId: pullRequest.organizationId,
    action: 'pull_request.closed',
    'target.type': 'pull_request',
    'target.id': String(pullRequest._id),
    'metadata.merged': merged,
    'metadata.closedAt': closedAt,
  });
  return entry !== null;
};

const recordEnd = (pullRequest: IPullRequest, actor: IAuditLog['actor']) =>
  recordAudit({
    organizationId: pullRequest.organizationId,
    action: 'pull_request.closed',
    actor,
    target: { type: 'pull_request', id: String(pullRequest._id) },
    metadata: metadataOf(pullRequest),
  });
