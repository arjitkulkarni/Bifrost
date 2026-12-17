import { Router } from 'express';
import { createApiKeySchema } from '@bifrost/shared';
import { getUser, requireRole } from '../../middleware/auth';
import { objectIdParam, parseBody } from '../../lib/validation';
import { auditRequest } from '../auth/requestContext';
import { createApiKey, listApiKeys, revokeApiKey } from './service';

/** /api/v1/api-keys: credentials for automations such as n8n. A key cannot create other keys. */
export const apiKeysRouter: Router = Router();

apiKeysRouter.get('/', requireRole('admin'), async (req, res) => {
  res.json(await listApiKeys(getUser(req).organizationId));
});

apiKeysRouter.post('/', requireRole('admin'), async (req, res) => {
  const { organizationId, userId } = getUser(req);
  const created = await createApiKey(organizationId, userId, parseBody(req, createApiKeySchema));
  const { id, name, prefix, scopes } = created.resource;
  await auditRequest(req, {
    organizationId,
    action: 'api_key.created',
    target: { type: 'api_key', id },
    metadata: { name, prefix, scopes },
  });
  res.status(201).json(created);
});

apiKeysRouter.delete('/:id', requireRole('admin'), async (req, res) => {
  const { organizationId } = getUser(req);
  const id = objectIdParam(req, 'id', 'API key');
  const { name, prefix } = await revokeApiKey(organizationId, id);
  await auditRequest(req, {
    organizationId,
    action: 'api_key.revoked',
    target: { type: 'api_key', id: String(id) },
    metadata: { name, prefix },
  });
  res.status(204).end();
});
