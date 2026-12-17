import type { AuditLogDTO } from '@bifrost/shared';
import type { IAuditLog } from '../../db/models';

/**
 * An entry as it is stored. Nothing may be shortened or cleaned here: the hash covers these values,
 * and the web app recalculates it.
 */
export function toAuditLogDTO(entry: IAuditLog): AuditLogDTO {
  return {
    id: String(entry._id),
    seq: entry.seq,
    action: entry.action,
    actor: { type: entry.actor.type, id: entry.actor.id, name: entry.actor.name },
    target: { type: entry.target.type, id: entry.target.id },
    metadata: entry.metadata ?? {},
    ip: entry.ip ?? null,
    prevHash: entry.prevHash,
    hash: entry.hash,
    createdAt: entry.createdAt.toISOString(),
  };
}
