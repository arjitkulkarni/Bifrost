import { Router } from 'express';
import { createProjectSchema, updateProjectSchema } from '@bifrost/shared';
import { objectIdParam, parseBody } from '../../lib/validation';
import { getUser, requireRole } from '../../middleware/auth';
import { callerOf } from './caller';
import { componentRoutes } from './componentRoutes';
import { readDecisionInputs } from './decisionInputs';
import { deleteProject } from './removal';
import { repositoryRoutes } from './repositoryRoutes';
import { createProject, getProject, listProjects, previewPolicy, updateProject } from './service';

/** /projects: projects, their risk policy, repositories and components. */
export const projectsRouter: Router = Router();

projectsRouter.use(repositoryRoutes);
projectsRouter.use(componentRoutes);

projectsRouter.get('/', requireRole('viewer'), async (req, res) => {
  res.json(await listProjects(getUser(req).organizationId));
});

projectsRouter.post('/', requireRole('admin'), async (req, res) => {
  const input = parseBody(req, createProjectSchema);
  res.status(201).json(await createProject(callerOf(req), input));
});

projectsRouter.get('/:id', requireRole('viewer'), async (req, res) => {
  const projectId = objectIdParam(req, 'id', 'Project');
  res.json(await getProject(getUser(req).organizationId, projectId));
});

projectsRouter.patch('/:id', requireRole('admin'), async (req, res) => {
  const projectId = objectIdParam(req, 'id', 'Project');
  const input = parseBody(req, updateProjectSchema);
  res.json(await updateProject(callerOf(req), projectId, input));
});

projectsRouter.delete('/:id', requireRole('owner'), async (req, res) => {
  await deleteProject(callerOf(req), objectIdParam(req, 'id', 'Project'));
  res.status(204).end();
});

projectsRouter.post('/:id/policy/preview', requireRole('admin'), async (req, res) => {
  const projectId = objectIdParam(req, 'id', 'Project');
  const { policy } = (req.body ?? {}) as { policy?: unknown };
  res.json(await previewPolicy(getUser(req).organizationId, projectId, policy));
});

projectsRouter.get('/:id/decision-inputs', requireRole('viewer'), async (req, res) => {
  const projectId = objectIdParam(req, 'id', 'Project');
  res.json(await readDecisionInputs(getUser(req).organizationId, projectId));
});
