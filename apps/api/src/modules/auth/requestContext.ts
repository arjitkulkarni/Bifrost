import type { Request } from 'express';
import type { Types } from 'mongoose';
import { actorOf } from '../../middleware/auth';
import { recordAudit, type AuditInput } from '../audit/service';

/**
 * Request-derived context shared by the platform routes: the caller's IP and user agent for
 * session records, and a one-line way to append an audit entry attributed to whoever made the
 * request. Keeping this in one place means every mutating route records the same actor shape.
 */

/**
 * Express works the address out from the trusted proxy hop (see `trust proxy` in app.ts). The first
 * entry of X-Forwarded-For is whatever the caller wrote there, so it must not be used.
 */
export function requestIp(req: Request): string | null {
  return req.ip ? req.ip.slice(0, 64) : null;
}

export function requestUserAgent(req: Request): string | null {
  const ua = req.get('user-agent');
  return ua ? ua.slice(0, 400) : null;
}

export interface RequestAuditInput {
  organizationId: Types.ObjectId | string;
  action: string;
  target: AuditInput['target'];
  metadata?: Record<string, unknown>;
}

/** Append an audit entry for the current request (actor + client IP filled in). */
export async function auditRequest(req: Request, input: RequestAuditInput): Promise<void> {
  await recordAudit({
    organizationId: input.organizationId,
    action: input.action,
    actor: actorOf(req),
    target: input.target,
    metadata: input.metadata ?? {},
    ip: requestIp(req),
  });
}
