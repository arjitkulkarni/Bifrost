import type { Types } from 'mongoose';
import type { PrPipelineState, RunStatus } from '@bifrost/shared';
import {
  PullRequest,
  ValidationRun,
  type IAuditLog,
  type IPullRequest,
  type IValidationRun,
} from '../../db/models';

/**
 * Which commit and which run count.
 *
 * Jobs arrive late, twice and side by side. So every write for a commit names that commit in its
 * filter and changes nothing once the pull request has moved on or was closed.
 */

type Actor = IAuditLog['actor'];
export const SYSTEM: Actor = { type: 'system', id: null, name: null };
export const GITHUB: Actor = { type: 'webhook', id: null, name: 'github' };

/** A run in one of these still expects results from a runner. */
export const ACTIVE_RUN: readonly RunStatus[] = ['queued', 'running'];

/** From the request for an analysis until its result is stored. */
export const READING: readonly PrPipelineState[] = ['received', 'analysing'];

/**
 * Matches runs whose end is not stored completely yet. That includes a run whose results arrived
 * while the process that stored them died.
 */
export const isOpenRun = {
  finishedAt: null,
  status: { $ne: 'cancelled' as const },
};

export interface CommitOfPullRequest {
  organizationId: Types.ObjectId;
  pullRequestId: Types.ObjectId;
  headSha: string;
}

/** Matches the pull request only while it is open and at this commit. */
export const atHead = ({ organizationId, pullRequestId, headSha }: CommitOfPullRequest) => ({
  _id: pullRequestId,
  organizationId,
  headSha,
  githubState: 'open' as const,
});

export const commitOf = (
  pullRequest: Pick<IPullRequest, '_id' | 'organizationId' | 'headSha'>,
): CommitOfPullRequest => ({
  organizationId: pullRequest.organizationId,
  pullRequestId: pullRequest._id,
  headSha: pullRequest.headSha,
});

/** Null when the commit is no longer the one that counts. */
export const findAtHead = (commit: CommitOfPullRequest): Promise<IPullRequest | null> =>
  PullRequest.findOne(atHead(commit)).lean<IPullRequest>().exec();

/** Payloads carry ids that the pipeline wrote itself. Every later query names the organisation too. */
export const findRun = (validationRunId: string): Promise<IValidationRun | null> =>
  ValidationRun.findById(validationRunId).lean<IValidationRun>().exec();

/** The run whose result counts for a commit: the newest one that was not called off. */
export const findNewestRun = ({
  organizationId,
  pullRequestId,
  headSha,
}: CommitOfPullRequest): Promise<IValidationRun | null> =>
  ValidationRun.findOne({
    organizationId,
    pullRequestId,
    headSha,
    status: { $ne: 'cancelled' },
  })
    .sort({ createdAt: -1, _id: -1 })
    .lean<IValidationRun>()
    .exec();

/** Ties a run to the job that creates it, so that a repeated job finds its own run. */
export const correlationOf = (jobId: string): string => `bifrost-${jobId}`;
