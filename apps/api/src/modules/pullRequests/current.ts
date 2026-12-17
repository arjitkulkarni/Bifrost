import type { Decision, PrPipelineState } from '@bifrost/shared';
import { Job, type IPullRequest } from '../../db/models';

/** What is true for the commit a pull request is at right now. */

export type ReadyDecision = Extract<Decision, 'READY' | 'READY_WITH_WARNINGS'>;

export const isReady = (decision: Decision | null): decision is ReadyDecision =>
  decision === 'READY' || decision === 'READY_WITH_WARNINGS';

/** The stored result, or null when it was worked out for another commit or does not exist yet. */
export const currentResult = (
  pullRequest: Pick<IPullRequest, 'headSha' | 'latest'>,
): IPullRequest['latest'] | null =>
  pullRequest.latest.headSha === pullRequest.headSha ? pullRequest.latest : null;

export const WORKING_STATES: readonly PrPipelineState[] = [
  'received',
  'analysing',
  'validating',
  'assessing',
];

/** Whether results for the current commit are still being worked out. */
export async function isPipelineWorking(
  pullRequest: Pick<IPullRequest, '_id' | 'pipelineState'>,
): Promise<boolean> {
  if (!WORKING_STATES.includes(pullRequest.pipelineState)) return false;
  if (pullRequest.pipelineState !== 'received') return true;
  // A row is 'received' from the moment it is stored, and its analysis is requested after that. If
  // the request got lost in between, nobody is working on it and a rerun has to be possible.
  const job = await Job.exists({
    type: 'pr.analyse',
    status: { $in: ['queued', 'running'] },
    'payload.pullRequestId': String(pullRequest._id),
  });
  return job !== null;
}
