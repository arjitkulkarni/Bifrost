import type {
  ApiKeyDTO,
  CreatedSecretDTO,
  OutboundDeliveryDTO,
  OutboundWebhookDTO,
  Paginated,
  WebhookTestDTO,
} from '@bifrost/shared';
import { api } from '@/lib/api';
import {
  createApiKey,
  createWebhook,
  deleteWebhook,
  revokeApiKey,
  testWebhook,
  updateWebhook,
  type ApiKeyInput,
  type WebhookInput,
  type WebhookPatch,
} from '../actions/automations';
import type { Context } from '../actions/common';
import { hmacSha256Hex } from '../hash';
import { useChange, useRead } from '../source';
import type { WorkspaceState } from '../types';

/** Outgoing webhooks and API keys. In a live workspace the API only answers these for admins. */

interface AdminReadOptions {
  enabled?: boolean;
}

const WEBHOOKS = '/automations/webhooks';
const webhookPath = (id: string) => `${WEBHOOKS}/${encodeURIComponent(id)}`;

export const useWebhooks = ({ enabled = true }: AdminReadOptions = {}) =>
  useRead<OutboundWebhookDTO[]>(
    ['webhooks'],
    { sample: (s) => s.webhooks, live: (signal) => api.get(WEBHOOKS, { signal }) },
    // Events are delivered in the background, so a webhook can start to fail while somebody looks.
    { enabled, poll: () => 15_000 },
  );

/** mutate({ name, url, events }) -> { resource, secret } */
export const useCreateWebhook = () =>
  useChange<WebhookInput, CreatedSecretDTO<OutboundWebhookDTO>>({
    sample: createWebhook,
    live: (v) => api.post(WEBHOOKS, v),
  });

/** mutate({ id, patch: { name?, url?, events?, active? } }) */
export const useUpdateWebhook = () =>
  useChange<{ id: string; patch: WebhookPatch }, OutboundWebhookDTO>({
    sample: updateWebhook,
    live: ({ id, patch }) => api.patch(webhookPath(id), patch),
  });

/** mutate(id) */
export const useDeleteWebhook = () =>
  useChange<string, unknown>({
    sample: deleteWebhook,
    live: (id) => api.del(webhookPath(id)),
  });

/**
 * The request of the sample with the same headers and the same signature as a real one, so that
 * what a receiver has to check can be tried out on it. Secrets are shown once and not kept, so a
 * made-up one signs it.
 */
async function signedSampleTest(state: WorkspaceState, id: string, ctx: Context) {
  const change = await testWebhook(state, id, ctx);
  const { headers, envelope } = change.result;
  const timestamp = String(Math.floor(ctx.now / 1000));
  const body = JSON.stringify(envelope);
  return {
    ...change,
    result: {
      ...change.result,
      headers: {
        ...headers,
        'User-Agent': 'Bifrost/1.0',
        'X-Bifrost-Delivery': envelope.id,
        'X-Bifrost-Timestamp': timestamp,
        'X-Bifrost-Signature': `sha256=${await hmacSha256Hex('whsec_sample', `${timestamp}.${body}`)}`,
      },
    },
  };
}

/**
 * mutate(id) -> the signed request and, in a live workspace, what the receiver answered. The
 * sample only builds the request; `simulated` says which of the two it was.
 */
export const useTestWebhook = () =>
  useChange<string, WebhookTestDTO>({
    sample: signedSampleTest,
    live: (id) => api.post(`${webhookPath(id)}/test`),
  });

export const DELIVERIES_PER_PAGE = 10;

/** Live only. Every attempt to deliver an event to this webhook, newest first. */
export const useWebhookDeliveries = (id: string | null | undefined, page = 1) =>
  useRead<Paginated<OutboundDeliveryDTO>>(
    ['webhook-deliveries', id, page],
    {
      live: (signal) =>
        api.get(`${webhookPath(id!)}/deliveries`, {
          query: { page, pageSize: DELIVERIES_PER_PAGE },
          signal,
        }),
    },
    { enabled: Boolean(id), keepPrevious: true, poll: () => 15_000 },
  );

export const useApiKeys = ({ enabled = true }: AdminReadOptions = {}) =>
  useRead<ApiKeyDTO[]>(
    ['api-keys'],
    { sample: (s) => s.apiKeys, live: (signal) => api.get('/api-keys', { signal }) },
    { enabled },
  );

/** mutate({ name, scopes, expiresInDays? }) -> { resource, secret } */
export const useCreateApiKey = () =>
  useChange<ApiKeyInput, CreatedSecretDTO<ApiKeyDTO>>({
    sample: createApiKey,
    live: (v) => api.post('/api-keys', v),
  });

/** mutate(id) */
export const useRevokeApiKey = () =>
  useChange<string, unknown>({
    sample: revokeApiKey,
    live: (id) => api.del(`/api-keys/${encodeURIComponent(id)}`),
  });
