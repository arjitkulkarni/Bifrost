import type { OutboundEventEnvelope } from '@bifrost/shared';
import { OutboundDelivery, OutboundWebhook, type IOutboundWebhook } from '../../db/models';
import { PermanentJobError, RetryLater, type JobPayloads } from '../../jobs/types';
import { recordAudit } from '../audit/service';
import { sendEvent } from './send';

/**
 * Waiting time after the first, second, ... failed attempt. The job queue's own pauses add up to
 * half a minute, which is less than a restart of most receivers takes.
 */
const RETRY_AFTER_MS = [10_000, 60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000];
export const MAX_ATTEMPTS = RETRY_AFTER_MS.length + 1;
export const MAX_FAILURES_IN_A_ROW = 20;

/**
 * Job `outbound.deliver`: one attempt to hand one event to one receiver.
 *
 * Attempts are counted in OutboundDelivery, where people see them, and not in the job: a job that
 * is taken up again after a crash would otherwise skip numbers or repeat them.
 */
export async function deliverEvent({ webhookId, event }: JobPayloads['outbound.deliver']) {
  const envelope = event as unknown as OutboundEventEnvelope;
  const webhook = await OutboundWebhook.findOne({
    _id: webhookId,
    organizationId: envelope.organizationId,
    active: true,
    events: envelope.type,
  })
    .select('+secretEnc')
    .lean<IOutboundWebhook>();
  if (!webhook)
    return { skipped: 'The webhook is gone, paused or no longer listens to this event' };

  const about = {
    organizationId: webhook.organizationId,
    webhookId: webhook._id,
    eventId: envelope.id,
  };
  const earlier = await OutboundDelivery.find(about).select('status').lean();
  if (earlier.some(({ status }) => status === 'delivered')) return { skipped: 'Already delivered' };
  const attempt = earlier.length + 1;

  const sent = await sendEvent(webhook, envelope);
  const delivery = await OutboundDelivery.create({
    ...about,
    eventType: envelope.type,
    attempt,
    status: sent.error === null ? 'delivered' : 'failed',
    responseStatus: sent.responseStatus,
    error: sent.error,
    durationMs: sent.durationMs,
  });

  // Somebody may have entered another address in the meantime. This result says nothing about it.
  const endpoint = { _id: webhook._id, organizationId: webhook.organizationId, url: webhook.url };
  const last = { lastDeliveryStatus: sent.responseStatus, lastDeliveryAt: delivery.createdAt };
  if (sent.error === null) {
    await OutboundWebhook.updateOne(endpoint, { $set: { ...last, failureCount: 0 } });
    return { attempt, responseStatus: sent.responseStatus };
  }
  await OutboundWebhook.updateOne(endpoint, { $set: last, $inc: { failureCount: 1 } });

  const paused =
    sent.responseStatus === 410
      ? await pause(endpoint, 'The receiver answered 410 (Gone)')
      : await pause(
          { ...endpoint, failureCount: { $gte: MAX_FAILURES_IN_A_ROW } },
          `${MAX_FAILURES_IN_A_ROW} deliveries in a row failed`,
        );
  const delay = RETRY_AFTER_MS[attempt - 1];
  if (paused || delay === undefined) throw new PermanentJobError(sent.error);
  // Spread out, so that the events of an outage do not all come back in the same second.
  throw new RetryLater(Math.round(delay * (0.75 + Math.random() * 0.5)), sent.error);
}

/** Switches the webhook off if it still matches. Of several jobs that try, one writes the audit. */
async function pause(filter: object, reason: string): Promise<boolean> {
  const webhook = await OutboundWebhook.findOneAndUpdate(
    { ...filter, active: true },
    { $set: { active: false } },
  ).lean();
  if (!webhook) return false;
  await recordAudit({
    organizationId: webhook.organizationId,
    action: 'webhook.updated',
    actor: { type: 'system', id: null, name: null },
    target: { type: 'webhook', id: String(webhook._id) },
    metadata: { name: webhook.name, changed: ['active'], reason },
  });
  return true;
}
