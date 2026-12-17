import mongoose, { Schema, Types, model, type Model } from 'mongoose';
import { OUTBOUND_EVENT_TYPES, type OutboundEventType } from '@bifrost/shared';

/** Infrastructure collections: webhook idempotency, the job queue, outbound webhooks, rate limits. */

const getModel = <T>(name: string, schema: Schema<T>): Model<T> =>
  (mongoose.models[name] as Model<T> | undefined) ?? model<T>(name, schema);

// ── WebhookDelivery (idempotency) ──────────────────────────────────────
export interface IWebhookDelivery {
  _id: Types.ObjectId;
  /**
   * X-GitHub-Delivery. A redelivery reuses it. GitHub also sends the same id to every webhook that
   * subscribed to the event, so it is unique only together with the stored repository.
   */
  deliveryId: string;
  provider: 'github';
  event: string;
  action: string | null;
  hookId: number | null;
  repositoryId: Types.ObjectId | null;
  organizationId: Types.ObjectId | null;
  status: 'accepted' | 'processed' | 'ignored' | 'failed';
  note: string | null;
  receivedAt: Date;
}
const webhookDeliverySchema = new Schema<IWebhookDelivery>({
  deliveryId: { type: String, required: true },
  provider: { type: String, enum: ['github'], default: 'github' },
  event: { type: String, required: true },
  action: { type: String, default: null },
  hookId: { type: Number, default: null },
  repositoryId: { type: Schema.Types.ObjectId, default: null },
  organizationId: { type: Schema.Types.ObjectId, default: null },
  status: {
    type: String,
    enum: ['accepted', 'processed', 'ignored', 'failed'],
    default: 'accepted',
  },
  note: { type: String, default: null },
  receivedAt: { type: Date, required: true },
});
webhookDeliverySchema.index({ deliveryId: 1, repositoryId: 1 }, { unique: true });
// Keep idempotency keys for 14 days (GitHub allows manual redelivery for 3 days).
webhookDeliverySchema.index({ receivedAt: 1 }, { expireAfterSeconds: 14 * 24 * 3600 });
export const WebhookDelivery = getModel('WebhookDelivery', webhookDeliverySchema);

// ── Job (MongoDB-backed queue with leases) ─────────────────────────────
export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'dead'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export interface IJob {
  _id: Types.ObjectId;
  type: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  priority: number;
  runAt: Date;
  attempts: number;
  maxAttempts: number;
  lockedBy: string | null;
  lockedUntil: Date | null;
  lastError: string | null;
  /** While a job with this key is queued/running, enqueueing the same key is a no-op. */
  dedupeKey: string | null;
  organizationId: Types.ObjectId | null;
  result: unknown;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
const jobSchema = new Schema<IJob>(
  {
    type: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: JOB_STATUSES, default: 'queued' },
    priority: { type: Number, default: 0 },
    runAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    lockedBy: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    lastError: { type: String, default: null },
    dedupeKey: { type: String, default: null },
    organizationId: { type: Schema.Types.ObjectId, default: null },
    result: { type: Schema.Types.Mixed, default: null },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true, minimize: false },
);
jobSchema.index({ status: 1, runAt: 1, priority: -1 });
jobSchema.index({ status: 1, lockedUntil: 1 });
jobSchema.index(
  { dedupeKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      dedupeKey: { $type: 'string' },
      status: { $in: ['queued', 'running'] },
    },
  },
);
// Completed jobs are kept for a week for debugging, then expire.
jobSchema.index(
  { finishedAt: 1 },
  { expireAfterSeconds: 7 * 24 * 3600, partialFilterExpression: { status: 'succeeded' } },
);
export const Job = getModel('Job', jobSchema);

// ── OutboundWebhook (n8n and other automations) ────────────────────────
export interface IOutboundWebhook {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  name: string;
  url: string;
  events: OutboundEventType[];
  /** Signing secret (encrypted). Receivers verify X-Bifrost-Signature: sha256=HMAC(secret, body). */
  secretEnc: string;
  active: boolean;
  lastDeliveryStatus: number | null;
  lastDeliveryAt: Date | null;
  failureCount: number;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
const outboundWebhookSchema = new Schema<IOutboundWebhook>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true, index: true },
    name: { type: String, required: true, maxlength: 100 },
    url: { type: String, required: true, maxlength: 500 },
    events: { type: [String], enum: OUTBOUND_EVENT_TYPES, default: [] },
    secretEnc: { type: String, required: true, select: false },
    active: { type: Boolean, default: true },
    lastDeliveryStatus: { type: Number, default: null },
    lastDeliveryAt: { type: Date, default: null },
    failureCount: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);
export const OutboundWebhook = getModel('OutboundWebhook', outboundWebhookSchema);

export interface IOutboundDelivery {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  webhookId: Types.ObjectId;
  eventId: string;
  eventType: OutboundEventType;
  attempt: number;
  status: 'delivered' | 'failed';
  responseStatus: number | null;
  error: string | null;
  durationMs: number;
  createdAt: Date;
}
const outboundDeliverySchema = new Schema<IOutboundDelivery>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true },
    webhookId: { type: Schema.Types.ObjectId, required: true, index: true },
    eventId: { type: String, required: true },
    eventType: { type: String, enum: OUTBOUND_EVENT_TYPES, required: true },
    attempt: { type: Number, required: true },
    status: { type: String, enum: ['delivered', 'failed'], required: true },
    responseStatus: { type: Number, default: null },
    error: { type: String, default: null },
    durationMs: { type: Number, default: 0 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
outboundDeliverySchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });
export const OutboundDelivery = getModel('OutboundDelivery', outboundDeliverySchema);

// ── RateLimitBucket (shared across serverless instances) ───────────────
export interface IRateLimitBucket {
  _id: Types.ObjectId;
  key: string;
  count: number;
  resetAt: Date;
}
const rateLimitBucketSchema = new Schema<IRateLimitBucket>({
  key: { type: String, required: true, unique: true },
  count: { type: Number, default: 0 },
  resetAt: { type: Date, required: true },
});
rateLimitBucketSchema.index({ resetAt: 1 }, { expireAfterSeconds: 0 });
export const RateLimitBucket = getModel('RateLimitBucket', rateLimitBucketSchema);
