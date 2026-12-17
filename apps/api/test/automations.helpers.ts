import { createHmac } from 'node:crypto';
import type {
  CreatedSecretDTO,
  OutboundEventEnvelope,
  OutboundEventType,
  OutboundWebhookDTO,
} from '@bifrost/shared';
import { AuditLog, Job } from '../src/db/models';
import { client, type TestSession } from './helpers';

/** Shared by the automations tests. Files that use `addWebhook` have to answer DNS lookups. */

export const WEBHOOKS = '/api/v1/automations/webhooks';
export const RECEIVER = 'https://hooks.example.com/release';

export interface NewWebhook {
  name?: string;
  url?: string;
  events?: OutboundEventType[];
}

export async function addWebhook(
  session: TestSession,
  input: NewWebhook = {},
): Promise<CreatedSecretDTO<OutboundWebhookDTO>> {
  const res = await client(session).post(WEBHOOKS, {
    name: 'Release channel',
    url: RECEIVER,
    events: ['readiness.decided'],
    ...input,
  });
  if (res.status !== 201) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  return res.body as CreatedSecretDTO<OutboundWebhookDTO>;
}

/** What a receiver does with a request: check it the way the documentation describes. */
export function readEvent(
  secret: string,
  headers: Record<string, unknown>,
  body: string,
): OutboundEventEnvelope | null {
  const expected = createHmac('sha256', secret)
    .update(`${String(headers['X-Bifrost-Timestamp'] ?? headers['x-bifrost-timestamp'])}.${body}`)
    .digest('hex');
  const signature = headers['X-Bifrost-Signature'] ?? headers['x-bifrost-signature'];
  return signature === `sha256=${expected}` ? (JSON.parse(body) as OutboundEventEnvelope) : null;
}

export const auditOf = (webhookId: string) =>
  AuditLog.find({ 'target.type': 'webhook', 'target.id': webhookId }).sort({ seq: 1 }).lean();

/** Plays the waiting time before the next attempt. */
export const makeJobsDue = () =>
  Job.updateMany({ status: 'queued' }, { $set: { runAt: new Date(0) } });
