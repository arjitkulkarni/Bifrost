import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import type { OutboundEventEnvelope, OutboundEventType } from '@bifrost/shared';
import { OutboundDelivery, OutboundWebhook } from '../../db/models';
import { enqueue } from '../../jobs/queue';
import { sha256Hex } from '../../lib/crypto';
import { logger } from '../../lib/logger';

/**
 * Events that can only happen once for the thing they are about, and the field that names it. All
 * others can happen again with the same content: an approval is withdrawn and given once more.
 */
const HAPPENS_ONCE_FOR: Partial<Record<OutboundEventType, string>> = {
  'readiness.decided': 'assessmentId',
  'pull_request.blocked': 'assessmentId',
  // Without an assessment when the pipeline gave up before it, and that can happen again.
  'validation.failed': 'assessmentId',
  'release.created': 'releaseId',
};

/** The same event has the same id, so that the jobs and the receivers can tell. */
function eventId(type: OutboundEventType, data: Record<string, unknown>): string {
  const field = HAPPENS_ONCE_FOR[type];
  const subject = field && data[field];
  if (typeof subject !== 'string') return randomUUID();
  // Written as a UUID of version 8, the one for ids that are derived in a way of their own.
  const hex = sha256Hex(`${type}:${subject}`);
  const groups = [hex.slice(0, 8), hex.slice(8, 12), `8${hex.slice(12, 15)}`];
  return [...groups, `8${hex.slice(15, 18)}`, hex.slice(18, 30)].join('-');
}

/**
 * Emit a domain event to every active outbound webhook (n8n, Slack relays, ...) subscribed to
 * it. Delivery is a separate `outbound.deliver` job per endpoint, so a slow or failing receiver
 * never blocks the pipeline and gets retried with backoff. Events carry ids, scores and links,
 * never source code, secrets or AI prompts.
 *
 * A job that is repeated after a crash can call this again for the same decision or release. Then
 * webhooks that have the event do not get it twice, and those that the crash left out get it now.
 */
export async function emitEvent<T extends Record<string, unknown>>(
  organizationId: Types.ObjectId | string,
  type: OutboundEventType,
  data: T,
  projectId: Types.ObjectId | string | null = null,
): Promise<number> {
  const hooks = await OutboundWebhook.find({ organizationId, active: true, events: type })
    .select('_id')
    .lean();
  if (!hooks.length) return 0;
  const id = eventId(type, data);
  // A job that still waits is recognised by its key. One that has run has left a delivery behind,
  // and whether that arrived or failed for good, it does not start over.
  const served = await OutboundDelivery.distinct('webhookId', {
    organizationId,
    webhookId: { $in: hooks.map((hook) => hook._id) },
    eventId: id,
  });
  const done = new Set(served.map(String));
  const envelope: OutboundEventEnvelope<T> = {
    id,
    type,
    occurredAt: new Date().toISOString(),
    organizationId: String(organizationId),
    projectId: projectId ? String(projectId) : null,
    data,
  };
  let queued = 0;
  for (const hook of hooks) {
    if (done.has(String(hook._id))) continue;
    try {
      await enqueue(
        'outbound.deliver',
        { webhookId: String(hook._id), event: envelope as unknown as Record<string, unknown> },
        {
          organizationId: String(organizationId),
          maxAttempts: 6,
          dedupeKey: `outbound:${hook._id}:${id}`,
        },
      );
      queued++;
    } catch (err) {
      logger.error({ err, type, webhookId: String(hook._id) }, 'failed to enqueue outbound event');
    }
  }
  return queued;
}
