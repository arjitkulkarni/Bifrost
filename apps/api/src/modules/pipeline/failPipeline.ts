import type { PrPipelineState } from '@bifrost/shared';
import { PullRequest, type IPullRequest } from '../../db/models';
import { recordAudit } from '../audit/service';
import { emitEvent } from '../automations/emitter';
import { reportUrl } from '../pullRequests/links';
import { sentence } from './failures';
import { SYSTEM, atHead, type CommitOfPullRequest } from './heads';
import { queuePublication } from './steps';

export interface PipelineFailure {
  /** The same text that is stored as the error of the run, so the timeline tells it only once. */
  reason: string;
  /** States this failure may replace. In any other one somebody else has gone on already. */
  from: readonly PrPipelineState[];
  /** Keeps the publication of this failure apart from others. */
  cause: string;
}

/**
 * Shows that the pipeline gave up on a commit, and why. Changing the state decides who reports it,
 * so two jobs that die for the same commit lead to one entry and one event.
 */
export async function failPipeline(
  commit: CommitOfPullRequest,
  { reason, from, cause }: PipelineFailure,
): Promise<void> {
  const pullRequest = await PullRequest.findOneAndUpdate(
    { ...atHead(commit), pipelineState: { $in: from } },
    {
      $set: {
        pipelineState: 'failed',
        pipelineError: `${sentence(reason)} When that is solved, run the analysis again.`,
      },
    },
    { returnDocument: 'after' },
  ).lean<IPullRequest>();
  if (!pullRequest) return;

  const { _id, organizationId, projectId, repoFullName, number, title, headSha } = pullRequest;
  await emitEvent(
    organizationId,
    'validation.failed',
    {
      pullRequestId: String(_id),
      repository: repoFullName,
      number,
      title,
      headSha,
      runStatus: 'failed',
      error: reason,
      failedChecks: [],
      url: reportUrl(_id),
    },
    projectId,
  );
  await queuePublication(pullRequest, `failed:${cause}`);
  await recordAudit({
    organizationId,
    action: 'pipeline.failed',
    actor: SYSTEM,
    target: { type: 'pull_request', id: String(_id) },
    metadata: { repository: repoFullName, number, headSha, reason },
  });
}
