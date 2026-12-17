import type { Request } from 'express';
import { RiskAssessment, type IPullRequest } from '../../db/models';
import { enqueue } from '../../jobs/queue';
import { conflict } from '../../lib/errors';
import { auditRequest } from '../auth/requestContext';
import { currentResult, isPipelineWorking } from '../pullRequests/current';

/** Somebody wants the result explained again, for example after the language model was connected. */
export async function requestExplanation(req: Request, pullRequest: IPullRequest): Promise<void> {
  const { _id, organizationId, headSha, number, repoFullName } = pullRequest;
  if (await isPipelineWorking(pullRequest)) {
    throw conflict(
      'The checks are still running. Their result is explained as soon as it is there.',
    );
  }
  const assessmentId = currentResult(pullRequest)?.assessmentId;
  if (!assessmentId) {
    throw conflict(
      'There is no result for this commit that could be explained. Run the checks first.',
    );
  }
  if (!(await RiskAssessment.exists({ _id: assessmentId, organizationId }))) {
    throw conflict(
      'The evidence behind this decision was deleted after the retention period, so it cannot be explained again.',
    );
  }
  const job = await enqueue(
    'ai.explain',
    { assessmentId: String(assessmentId), force: true },
    {
      organizationId: String(organizationId),
      dedupeKey: `explain:${String(assessmentId)}:regenerate`,
    },
  );
  // Pressing the button twice is one request.
  if (!job) return;
  await auditRequest(req, {
    organizationId,
    action: 'explanation.requested',
    target: { type: 'pull_request', id: String(_id) },
    metadata: { repository: repoFullName, number, headSha },
  });
}
