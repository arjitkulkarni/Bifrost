import { Router, type Request } from 'express';
import type { AiAnalysisResponseDTO } from '@bifrost/shared';
import { PullRequest, type IPullRequest } from '../../db/models';
import { findOwnedLean } from '../../lib/tenancy';
import { objectIdParam } from '../../lib/validation';
import { getAuth, requireRole } from '../../middleware/auth';
import { requestExplanation } from './regenerate';
import { currentExplanation } from './store';

/** /api/v1/pull-requests/:id/ai: the explanation of a result, and a new one on request. */
export const aiRouter: Router = Router();

const requested = (req: Request): Promise<IPullRequest> =>
  findOwnedLean<IPullRequest>(
    PullRequest,
    getAuth(req).organizationId,
    objectIdParam(req, 'id', 'Pull request'),
    'Pull request',
  );

aiRouter.get('/:id/ai', requireRole('viewer'), async (req, res) => {
  const body: AiAnalysisResponseDTO = { analysis: await currentExplanation(await requested(req)) };
  res.json(body);
});

aiRouter.post('/:id/ai/regenerate', requireRole('developer'), async (req, res) => {
  const pullRequest = await requested(req);
  await requestExplanation(req, pullRequest);
  // The new text takes a while. Until then the present one stays.
  const body: AiAnalysisResponseDTO = { analysis: await currentExplanation(pullRequest) };
  res.status(202).json(body);
});
