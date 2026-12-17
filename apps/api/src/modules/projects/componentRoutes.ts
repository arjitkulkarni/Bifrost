import { Router, type Request } from 'express';
import { createComponentSchema } from '@bifrost/shared';
import { objectIdParam, parseBody } from '../../lib/validation';
import { getUser, requireRole } from '../../middleware/auth';
import { callerOf } from './caller';
import {
  componentChangesSchema,
  createComponent,
  deleteComponent,
  listComponents,
  updateComponent,
} from './components';

/** /projects/:id/components */
export const componentRoutes: Router = Router();

const projectOf = (req: Request) => objectIdParam(req, 'id', 'Project');
const componentOf = (req: Request) => objectIdParam(req, 'componentId', 'Component');

componentRoutes.get('/:id/components', requireRole('viewer'), async (req, res) => {
  res.json(await listComponents(getUser(req).organizationId, projectOf(req)));
});

componentRoutes.post('/:id/components', requireRole('admin'), async (req, res) => {
  const projectId = projectOf(req);
  const input = parseBody(req, createComponentSchema);
  res.status(201).json(await createComponent(callerOf(req), projectId, input));
});

componentRoutes.patch('/:id/components/:componentId', requireRole('admin'), async (req, res) => {
  const [projectId, componentId] = [projectOf(req), componentOf(req)];
  const input = parseBody(req, componentChangesSchema);
  res.json(await updateComponent(callerOf(req), projectId, componentId, input));
});

componentRoutes.delete('/:id/components/:componentId', requireRole('admin'), async (req, res) => {
  await deleteComponent(callerOf(req), projectOf(req), componentOf(req));
  res.status(204).end();
});
