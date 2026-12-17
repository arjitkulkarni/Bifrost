import type { OutboundDeliveryDTO, OutboundWebhookDTO } from '@bifrost/shared';
import type { IOutboundDelivery, IOutboundWebhook } from '../../db/models';
import { iso } from '../../lib/validation';

export function webhookDto(webhook: Omit<IOutboundWebhook, 'secretEnc'>): OutboundWebhookDTO {
  return {
    id: String(webhook._id),
    name: webhook.name,
    url: webhook.url,
    events: [...webhook.events],
    active: webhook.active,
    lastDeliveryStatus: webhook.lastDeliveryStatus,
    lastDeliveryAt: iso(webhook.lastDeliveryAt),
    failureCount: webhook.failureCount,
    createdAt: webhook.createdAt.toISOString(),
  };
}

export function deliveryDto(delivery: IOutboundDelivery): OutboundDeliveryDTO {
  return {
    id: String(delivery._id),
    webhookId: String(delivery.webhookId),
    eventId: delivery.eventId,
    eventType: delivery.eventType,
    attempt: delivery.attempt,
    status: delivery.status,
    responseStatus: delivery.responseStatus,
    error: delivery.error,
    durationMs: delivery.durationMs,
    createdAt: delivery.createdAt.toISOString(),
  };
}
