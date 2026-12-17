import { Router, type Request } from 'express';
import {
  analysePullRequestSchema,
  closePullRequestSchema,
  createApprovalSchema,
  listEvidenceQuerySchema,
  listPullRequestsQuerySchema,
} from '@bifrost/shared';
import { PullRequest, type IPullRequest } from '../../db/models';
import { findOwnedLean } from '../../lib/tenancy';
import { objectIdParam, parseBody, parseQuery } from '../../lib/validation';
import { getAuth, requireRole, requireRoleOrScope } from '../../middleware/auth';
import { rerunAnalysis, startAnalysis } from './analyse';
import type { Viewer } from './approvalState';
import { recordApproval } from './approvals';
import { listEvidence, listPullRequests } from './lists';
import { closeLocalPullRequest } from './local';
import { loadReport } from './report';

/** /api/v1/pull-requests: the list, the report and what people decide. */
export const pullRequestsRouter: Router = Router();

const canRead = requireRoleOrScope('viewer', 'pull_requests:read');

const pullRequestId = (req: Request) => objectIdParam(req, 'id', 'Pull request');

const requested = (req: Request): Promise<IPullRequest> =>
  findOwnedLean<IPullRequest>(
    PullRequest,
    getAuth(req).organizationId,
    pullRequestId(req),
    'Pull request',
  );

/** An API key reads the report like everybody else, but there is nobody who could approve. */
function viewerOf(req: Request): Viewer | null {
  const auth = getAuth(req);
  return auth.kind === 'user' ? { userId: String(auth.userId), role: auth.role } : null;
}

pullRequestsRouter.get('/', canRead, async (req, res) => {
  const query = parseQuery(req, listPullRequestsQuerySchema);
  res.json(await listPullRequests(getAuth(req).organizationId, query));
});

pullRequestsRouter.post('/analyse', requireRole('developer'), async (req, res) => {
  res.status(202).json(await startAnalysis(req, parseBody(req, analysePullRequestSchema)));
});

pullRequestsRouter.get('/:id', canRead, async (req, res) => {
  res.json(await loadReport(await requested(req), viewerOf(req)));
});

pullRequestsRouter.get('/:id/evidence', canRead, async (req, res) => {
  const query = parseQuery(req, listEvidenceQuerySchema);
  // Evidence reads from E-001 on. The schema cannot say so, because its default fits the other lists.
  const order = req.query.order === undefined ? 'asc' : query.order;
  res.json(await listEvidence(await requested(req), { ...query, order }));
});

pullRequestsRouter.post('/:id/rerun', requireRole('developer'), async (req, res) => {
  res.status(202).json(await rerunAnalysis(req, pullRequestId(req)));
});

pullRequestsRouter.post('/:id/close', requireRole('developer'), async (req, res) => {
  const input = parseBody(req, closePullRequestSchema);
  res.json(await closeLocalPullRequest(req, pullRequestId(req), input));
});

pullRequestsRouter.post('/:id/approvals', requireRole('reviewer'), async (req, res) => {
  const input = parseBody(req, createApprovalSchema);
  res.status(201).json(await recordApproval(req, pullRequestId(req), input));
});
