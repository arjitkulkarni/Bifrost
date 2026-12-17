import { Router, type Request } from 'express';
import {
  createOutboundWebhookSchema,
  paginationQuerySchema,
  updateOutboundWebhookSchema,
} from '@bifrost/shared';
import { objectIdParam, parseBody, parseQuery } from '../../lib/validation';
import { getUser, requireRole } from '../../middleware/auth';
import { auditRequest } from '../auth/requestContext';
import {
  createWebhook,
  deleteWebhook,
  listDeliveries,
  listWebhooks,
  testWebhook,
  updateWebhook,
} from './service';

/** /api/v1/automations: webhooks that send signed events to n8n and other receivers. */
export const automationsRouter: Router = Router();

const webhookId = (req: Request) => objectIdParam(req, 'id', 'Webhook');

function audit(req: Request, action: string, id: string, metadata: Record<string, unknown>) {
  const { organizationId } = getUser(req);
  return auditRequest(req, { organizationId, action, target: { type: 'webhook', id }, metadata });
}

automationsRouter.get('/webhooks', requireRole('admin'), async (req, res) => {
  res.json(await listWebhooks(getUser(req).organizationId));
});

automationsRouter.post('/webhooks', requireRole('admin'), async (req, res) => {
  const input = parseBody(req, createOutboundWebhookSchema);
  const created = await createWebhook(getUser(req), input);
  const { id, name, events } = created.resource;
  await audit(req, 'webhook.created', id, { name, events });
  res.status(201).json(created);
});

automationsRouter.patch('/webhooks/:id', requireRole('admin'), async (req, res) => {
  const id = webhookId(req);
  const patch = parseBody(req, updateOutboundWebhookSchema);
  const { resource, changed } = await updateWebhook(getUser(req).organizationId, id, patch);
  if (changed.length) {
    await audit(req, 'webhook.updated', resource.id, { name: resource.name, changed });
  }
  res.json(resource);
});

automationsRouter.delete('/webhooks/:id', requireRole('admin'), async (req, res) => {
  const id = webhookId(req);
  const { name } = await deleteWebhook(getUser(req).organizationId, id);
  await audit(req, 'webhook.deleted', String(id), { name });
  res.status(204).end();
});

automationsRouter.post('/webhooks/:id/test', requireRole('admin'), async (req, res) => {
  const id = webhookId(req);
  const { name, result } = await testWebhook(getUser(req).organizationId, id);
  await audit(req, 'webhook.tested', String(id), { name, event: result.envelope.type });
  res.json(result);
});

automationsRouter.get('/webhooks/:id/deliveries', requireRole('admin'), async (req, res) => {
  const id = webhookId(req);
  const query = parseQuery(req, paginationQuerySchema);
  res.json(await listDeliveries(getUser(req).organizationId, id, query));
});
