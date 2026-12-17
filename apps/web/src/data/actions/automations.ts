import type {
  ApiKeyDTO,
  ApiKeyScope,
  CreatedSecretDTO,
  OutboundEventEnvelope,
  OutboundEventType,
  OutboundWebhookDTO,
  WebhookTestDTO,
} from '@bifrost/shared';
import { WorkspaceError } from '../errors';
import { hmacSha256Hex } from '../hash';
import { randomHex, randomId } from '../ids';
import type { Change } from '../store';
import type { WorkspaceState } from '../types';
import { audit, iso, requireRole, requireText, type Context } from './common';

/** Outbound webhooks and API keys. Secrets are random sample strings that open nothing. */

export interface WebhookInput {
  name: string;
  url: string;
  events: OutboundEventType[];
}

function checkWebhook<T extends Partial<WebhookInput>>(input: T): T {
  const out = { ...input };
  if (input.name !== undefined) out.name = requireText(input.name, 'The webhook name', 1, 100);
  if (input.url !== undefined) {
    out.url = input.url.trim();
    if (!/^https?:\/\/[^\s/]+\S*$/.test(out.url) || out.url.length > 500) {
      throw new WorkspaceError('invalid', 'Enter a full URL that starts with https:// or http://.');
    }
  }
  if (input.events?.length === 0) throw new WorkspaceError('invalid', 'Choose at least one event.');
  return out;
}

function findWebhook(state: WorkspaceState, id: string): OutboundWebhookDTO {
  const webhook = state.webhooks.find((w) => w.id === id);
  if (!webhook) throw new WorkspaceError('not_found', 'This webhook does not exist any more.');
  return webhook;
}

export function createWebhook(
  state: WorkspaceState,
  input: WebhookInput,
  ctx: Context,
): Change<CreatedSecretDTO<OutboundWebhookDTO>> {
  requireRole(ctx.actor, 'admin', 'Adding a webhook');
  const { name, url, events } = checkWebhook(input);
  const resource: OutboundWebhookDTO = {
    id: randomId(),
    name,
    url,
    events,
    active: true,
    lastDeliveryStatus: null,
    lastDeliveryAt: null,
    failureCount: 0,
    createdAt: iso(ctx.now),
  };
  return {
    state: { ...state, webhooks: [...state.webhooks, resource] },
    result: { resource, secret: `whsec_sample_${randomHex(32)}` },
    audit: [audit(ctx, 'webhook.created', 'webhook', resource.id, { name, events })],
  };
}

export type WebhookPatch = Partial<WebhookInput> & { active?: boolean };

export function updateWebhook(
  state: WorkspaceState,
  input: { id: string; patch: WebhookPatch },
  ctx: Context,
): Change<OutboundWebhookDTO> {
  requireRole(ctx.actor, 'admin', 'Editing a webhook');
  const next: OutboundWebhookDTO = {
    ...findWebhook(state, input.id),
    ...checkWebhook(input.patch),
  };
  return {
    state: { ...state, webhooks: state.webhooks.map((w) => (w.id === next.id ? next : w)) },
    result: next,
    audit: [
      audit(ctx, 'webhook.updated', 'webhook', next.id, {
        name: next.name,
        changed: Object.keys(input.patch),
      }),
    ],
  };
}

export function deleteWebhook(state: WorkspaceState, id: string, ctx: Context): Change<void> {
  requireRole(ctx.actor, 'admin', 'Deleting a webhook');
  const { name } = findWebhook(state, id);
  return {
    state: { ...state, webhooks: state.webhooks.filter((w) => w.id !== id) },
    result: undefined,
    audit: [audit(ctx, 'webhook.deleted', 'webhook', id, { name })],
  };
}

/**
 * Builds and signs the request a receiver would get. Nothing is sent: the sample workspace has no
 * server side, so the webhook's delivery fields stay as they are.
 */
export async function testWebhook(
  state: WorkspaceState,
  id: string,
  ctx: Context,
): Promise<Change<WebhookTestDTO>> {
  requireRole(ctx.actor, 'admin', 'Testing a webhook');
  const webhook = findWebhook(state, id);
  const type = webhook.events[0]!;
  const pull = Object.values(state.pulls)
    .filter((p) => p.githubState === 'open')
    .sort((a, b) => b.openedAt.localeCompare(a.openedAt))[0];
  const envelope: OutboundEventEnvelope = {
    id: randomId(),
    type,
    occurredAt: iso(ctx.now),
    organizationId: state.organization.id,
    projectId: pull?.projectId ?? null,
    data: {
      test: true,
      ...(pull
        ? {
            pullRequestId: pull.id,
            repository: pull.repoKey,
            number: pull.number,
            title: pull.title,
          }
        : {}),
    },
  };
  // Secrets are shown once and not kept, so the example is signed with a fixed sample secret.
  const signature = await hmacSha256Hex('whsec_sample', JSON.stringify(envelope));
  return {
    state,
    result: {
      simulated: true,
      url: webhook.url,
      headers: {
        'Content-Type': 'application/json',
        'X-Bifrost-Event': type,
        'X-Bifrost-Signature': `sha256=${signature}`,
      },
      envelope,
      testedAt: iso(ctx.now),
      responseStatus: null,
      error: null,
      durationMs: null,
    },
    audit: [
      audit(ctx, 'webhook.tested', 'webhook', webhook.id, {
        name: webhook.name,
        event: type,
        simulated: true,
      }),
    ],
  };
}

export interface ApiKeyInput {
  name: string;
  scopes: ApiKeyScope[];
  expiresInDays?: number;
}

export function createApiKey(
  state: WorkspaceState,
  input: ApiKeyInput,
  ctx: Context,
): Change<CreatedSecretDTO<ApiKeyDTO>> {
  requireRole(ctx.actor, 'admin', 'Creating an API key');
  const name = requireText(input.name, 'The key name', 1, 100);
  if (input.scopes.length === 0) throw new WorkspaceError('invalid', 'Choose at least one scope.');
  const days = input.expiresInDays;
  if (days !== undefined && !(Number.isInteger(days) && days >= 1 && days <= 365)) {
    throw new WorkspaceError('invalid', 'A key can last from 1 to 365 days.');
  }
  const token = randomHex(40);
  const resource: ApiKeyDTO = {
    id: randomId(),
    name,
    prefix: `bfk_sample_${token.slice(0, 4)}`,
    scopes: input.scopes,
    lastUsedAt: null,
    expiresAt: days === undefined ? null : iso(ctx.now + days * 86_400_000),
    createdAt: iso(ctx.now),
  };
  return {
    state: { ...state, apiKeys: [...state.apiKeys, resource] },
    result: { resource, secret: `bfk_sample_${token}` },
    audit: [
      audit(ctx, 'api_key.created', 'api_key', resource.id, {
        name,
        prefix: resource.prefix,
        scopes: resource.scopes,
      }),
    ],
  };
}

export function revokeApiKey(state: WorkspaceState, id: string, ctx: Context): Change<void> {
  requireRole(ctx.actor, 'admin', 'Revoking an API key');
  const key = state.apiKeys.find((k) => k.id === id);
  if (!key) throw new WorkspaceError('not_found', 'This API key does not exist any more.');
  return {
    state: { ...state, apiKeys: state.apiKeys.filter((k) => k.id !== id) },
    result: undefined,
    audit: [audit(ctx, 'api_key.revoked', 'api_key', id, { name: key.name, prefix: key.prefix })],
  };
}
