import { Router } from 'express';
import { Project, type IProject } from '../../db/models';
import { findOwnedLean } from '../../lib/tenancy';
import { objectIdParam } from '../../lib/validation';
import { getUser, requireRole } from '../../middleware/auth';
import { auditRequest } from '../auth/requestContext';
import { requestGraphSync } from '../pipeline/service';
import { readProjectGraph } from './service';

/** /projects/:id/graph */
export const graphRouter: Router = Router();

graphRouter.get('/:id/graph', requireRole('viewer'), async (req, res) => {
  const { organizationId } = getUser(req);
  res.json(await readProjectGraph(organizationId, objectIdParam(req, 'id', 'Project')));
});

graphRouter.post('/:id/graph/sync', requireRole('developer'), async (req, res) => {
  const { organizationId } = getUser(req);
  const projectId = objectIdParam(req, 'id', 'Project');
  const project = await findOwnedLean<IProject>(Project, organizationId, projectId, 'Project');
  await requestGraphSync(String(projectId));
  await auditRequest(req, {
    organizationId,
    action: 'graph.sync_requested',
    target: { type: 'project', id: String(projectId) },
    metadata: { name: project.name },
  });
  res.status(202).end();
});
