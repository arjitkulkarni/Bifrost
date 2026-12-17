import { randomUUID } from 'node:crypto';
import type { Types } from 'mongoose';
import {
  OUTBOUND_EVENT_TYPES,
  type CreatedSecretDTO,
  type OutboundDeliveryDTO,
  type OutboundEventEnvelope,
  type OutboundEventType,
  type OutboundWebhookDTO,
  type Paginated,
  type PaginationQuery,
  type WebhookTestDTO,
} from '@bifrost/shared';
import { providers } from '../../context';
import {
  OutboundDelivery,
  OutboundWebhook,
  PullRequest,
  type IOutboundDelivery,
  type IOutboundWebhook,
  type IPullRequest,
} from '../../db/models';
import { encryptSecret, randomToken } from '../../lib/crypto';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { pageParams, paginated } from '../../lib/http';
import { SafeRequestError, UnsafeUrlError, assertSafeUrl } from '../../lib/safeHttp';
import { findOwned, findOwnedLean } from '../../lib/tenancy';
import { deliveryDto, webhookDto } from './mappers';
import { sendEvent } from './send';

/**
 * Webhooks that tell n8n and other receivers about decisions and releases.
 *
 * The address can be a credential by itself (Slack and n8n put a token into the path), so it is
 * shown to admins and goes neither into the audit log nor into the logs of the server.
 */

type Id = Types.ObjectId;

/**
 * Every event is sent to every webhook that listens to it. Without a limit, one approval could send
 * thousands of requests to somebody who never asked for them.
 */
export const MAX_WEBHOOKS = 50;

export async function listWebhooks(organizationId: Id): Promise<OutboundWebhookDTO[]> {
  const webhooks = await OutboundWebhook.find({ organizationId })
    .sort({ createdAt: 1, _id: 1 })
    .lean<IOutboundWebhook[]>();
  return webhooks.map(webhookDto);
}

export interface WebhookInput {
  name: string;
  url: string;
  events: OutboundEventType[];
}

export async function createWebhook(
  owner: { organizationId: Id; userId: Id },
  input: WebhookInput,
): Promise<CreatedSecretDTO<OutboundWebhookDTO>> {
  const { organizationId, userId } = owner;
  if ((await OutboundWebhook.countDocuments({ organizationId })) >= MAX_WEBHOOKS) {
    throw conflict(
      `An organisation can have ${MAX_WEBHOOKS} webhooks. Delete one that is no longer used.`,
    );
  }
  const url = await checkedUrl(input.url);
  const secret = `whsec_${randomToken(32)}`;
  const webhook = await OutboundWebhook.create({
    organizationId,
    name: input.name,
    url,
    events: inOrder(input.events),
    secretEnc: encryptSecret(secret),
    createdBy: userId,
  });
  return { resource: webhookDto(webhook), secret };
}

export async function updateWebhook(
  organizationId: Id,
  id: Id,
  patch: Partial<WebhookInput> & { active?: boolean },
): Promise<{ resource: OutboundWebhookDTO; changed: string[] }> {
  const webhook = await findOwned(OutboundWebhook, organizationId, id, 'Webhook');
  const next: Partial<IOutboundWebhook> = {};
  if (patch.name !== undefined && patch.name !== webhook.name) next.name = patch.name;
  if (patch.events !== undefined) {
    const events = inOrder(patch.events);
    if (events.join() !== inOrder(webhook.events).join()) next.events = events;
  }
  if (patch.active !== undefined && patch.active !== webhook.active) next.active = patch.active;
  // Also when it is switched back on: the name may lead somewhere else by now.
  if ((patch.url !== undefined && patch.url !== webhook.url) || next.active) {
    const url = await checkedUrl(patch.url ?? webhook.url);
    if (url !== webhook.url) next.url = url;
  }

  const changed = Object.keys(next);
  if (!changed.length) return { resource: webhookDto(webhook), changed };
  // A new start: failures of the old address, or from before the pause, count no longer.
  if (next.url || next.active) next.failureCount = 0;
  const updated = await OutboundWebhook.findOneAndUpdate(
    { _id: id, organizationId },
    { $set: next },
    { returnDocument: 'after', runValidators: true },
  ).lean<IOutboundWebhook>();
  if (!updated) throw notFound('Webhook');
  return { resource: webhookDto(updated), changed };
}

/** Deliveries that still wait for another attempt find no webhook any more and end quietly. */
export async function deleteWebhook(organizationId: Id, id: Id): Promise<{ name: string }> {
  const webhook = await OutboundWebhook.findOneAndDelete({ _id: id, organizationId }).lean();
  if (!webhook) throw notFound('Webhook');
  await OutboundDelivery.deleteMany({ organizationId, webhookId: id });
  return { name: webhook.name };
}

export async function listDeliveries(
  organizationId: Id,
  id: Id,
  query: PaginationQuery,
): Promise<Paginated<OutboundDeliveryDTO>> {
  const webhook = await findOwnedLean(OutboundWebhook, organizationId, id, 'Webhook');
  const filter = { organizationId, webhookId: webhook._id };
  const { skip, limit, sort } = pageParams(query, { createdAt: 'createdAt' }, 'createdAt');
  const [rows, total] = await Promise.all([
    OutboundDelivery.find(filter).sort(sort).skip(skip).limit(limit).lean<IOutboundDelivery[]>(),
    OutboundDelivery.countDocuments(filter),
  ]);
  return paginated(rows.map(deliveryDto), total, query);
}

/**
 * Sends one event at once and reports what came back. It works for a paused webhook too, because
 * people test before they switch it on, and it does not count as a delivery.
 */
export async function testWebhook(
  organizationId: Id,
  id: Id,
): Promise<{ name: string; result: WebhookTestDTO }> {
  const webhook = await findOwned(OutboundWebhook, organizationId, id, 'Webhook', '+secretEnc');
  const envelope = await exampleEvent(organizationId, webhook.events[0] ?? OUTBOUND_EVENT_TYPES[0]);
  const sent = await sendEvent(webhook, envelope);
  return {
    name: webhook.name,
    result: {
      simulated: false,
      url: webhook.url,
      headers: sent.headers,
      envelope,
      testedAt: sent.sentAt.toISOString(),
      responseStatus: sent.responseStatus,
      error: sent.error,
      durationMs: sent.durationMs,
    },
  };
}

/** About a real pull request where there is one, so that links and fields in the receiver work. */
async function exampleEvent(
  organizationId: Id,
  type: OutboundEventType,
): Promise<OutboundEventEnvelope> {
  const pull = await PullRequest.findOne({ organizationId, githubState: 'open' })
    .sort({ openedAt: -1, _id: -1 })
    .select('projectId repoFullName number title')
    .lean<Pick<IPullRequest, '_id' | 'projectId' | 'repoFullName' | 'number' | 'title'>>();
  return {
    id: randomUUID(),
    type,
    occurredAt: providers().now().toISOString(),
    organizationId: String(organizationId),
    projectId: pull ? String(pull.projectId) : null,
    data: {
      test: true,
      ...(pull && {
        pullRequestId: String(pull._id),
        repository: pull.repoFullName,
        number: pull.number,
        title: pull.title,
      }),
    },
  };
}

/** Without duplicates and in the order of the list that the web app shows. */
const inOrder = (events: OutboundEventType[]) =>
  OUTBOUND_EVENT_TYPES.filter((type) => events.includes(type));

/**
 * Returns the address the way the URL parser understands it, so what people read later is what
 * really gets contacted.
 */
async function checkedUrl(raw: string): Promise<string> {
  try {
    return (await assertSafeUrl(raw)).href;
  } catch (err) {
    if (!(err instanceof UnsafeUrlError || err instanceof SafeRequestError)) throw err;
    throw unprocessable(err.message, [{ path: 'url', message: err.message }]);
  }
}
