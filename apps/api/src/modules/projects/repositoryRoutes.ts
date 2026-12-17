import { Router, type Request } from 'express';
import { connectRepositorySchema } from '@bifrost/shared';
import { objectIdParam, parseBody } from '../../lib/validation';
import { getUser, requireRole } from '../../middleware/auth';
import { callerOf } from './caller';
import { listCandidates } from './candidates';
import {
  connectRepository,
  disconnectRepository,
  listRepositories,
  syncRepository,
} from './repositories';

/** /projects/:id/repositories */
export const repositoryRoutes: Router = Router();

const projectOf = (req: Request) => objectIdParam(req, 'id', 'Project');
const repositoryOf = (req: Request) => objectIdParam(req, 'repositoryId', 'Repository');

repositoryRoutes.get('/:id/repositories', requireRole('viewer'), async (req, res) => {
  res.json(await listRepositories(getUser(req).organizationId, projectOf(req)));
});

repositoryRoutes.post('/:id/repositories', requireRole('admin'), async (req, res) => {
  const projectId = projectOf(req);
  const input = parseBody(req, connectRepositorySchema);
  res.status(201).json(await connectRepository(callerOf(req), projectId, input));
});

repositoryRoutes.delete(
  '/:id/repositories/:repositoryId',
  requireRole('admin'),
  async (req, res) => {
    await disconnectRepository(callerOf(req), projectOf(req), repositoryOf(req));
    res.status(204).end();
  },
);

repositoryRoutes.post(
  '/:id/repositories/:repositoryId/sync',
  requireRole('developer'),
  async (req, res) => {
    await syncRepository(callerOf(req), projectOf(req), repositoryOf(req));
    res.status(202).end();
  },
);

repositoryRoutes.get(
  '/:id/repositories/:repositoryId/candidates',
  requireRole('developer'),
  async (req, res) => {
    const { organizationId } = getUser(req);
    res.json(await listCandidates(organizationId, projectOf(req), repositoryOf(req)));
  },
);
