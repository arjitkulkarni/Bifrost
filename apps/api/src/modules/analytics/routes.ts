import { Router } from 'express';
import { analyticsQuerySchema } from '@bifrost/shared';
import { parseQuery } from '../../lib/validation';
import { getAuth, requireRoleOrScope } from '../../middleware/auth';
import { loadOverview } from './service';

/** /api/v1/analytics */
export const analyticsRouter: Router = Router();

analyticsRouter.get(
  '/overview',
  requireRoleOrScope('viewer', 'analytics:read'),
  async (req, res) => {
    const query = parseQuery(req, analyticsQuerySchema);
    res.json(await loadOverview(getAuth(req).organizationId, query));
  },
);
