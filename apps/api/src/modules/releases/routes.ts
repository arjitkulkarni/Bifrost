import { Router } from 'express';
import { listReleasesQuerySchema, recordOutcomeSchema } from '@bifrost/shared';
import { objectIdParam, parseBody, parseQuery } from '../../lib/validation';
import { getAuth, requireRole, requireRoleOrScope } from '../../middleware/auth';
import { getRelease, listReleases, recordOutcome } from './service';

/** /api/v1/releases: merged pull requests, their deployments and how they turned out. */
export const releasesRouter: Router = Router();

releasesRouter.get('/', requireRole('viewer'), async (req, res) => {
  const query = parseQuery(req, listReleasesQuerySchema);
  res.json(await listReleases(getAuth(req).organizationId, query));
});

releasesRouter.get('/:id', requireRole('viewer'), async (req, res) => {
  res.json(await getRelease(getAuth(req).organizationId, objectIdParam(req, 'id', 'Release')));
});

releasesRouter.post(
  '/:id/outcome',
  requireRoleOrScope('reviewer', 'outcomes:write'),
  async (req, res) => {
    const input = parseBody(req, recordOutcomeSchema);
    res.json(await recordOutcome(req, objectIdParam(req, 'id', 'Release'), input));
  },
);
