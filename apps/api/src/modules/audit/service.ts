import { Types } from 'mongoose';
import { canonicalJson } from '@bifrost/shared';
import { AUDIT_GENESIS_HASH, AuditLog, type IAuditLog } from '../../db/models';
import { isDuplicateKeyError } from '../../lib/errors';
import { sha256Hex } from '../../lib/crypto';
import { logger } from '../../lib/logger';
import { toStoredForm } from './storedForm';

/**
 * Tamper-evident audit trail. Each organisation has its own hash chain:
 *   hash(n) = sha256(hash(n-1) + canonicalJson(entry n without hashes))
 * The unique (organizationId, seq) index makes concurrent writers race safely: the loser gets
 * a duplicate-key error and retries on top of the new head. Verification recomputes the chain.
 */

export interface AuditInput {
  organizationId: Types.ObjectId | string;
  action: string;
  actor: IAuditLog['actor'];
  target: IAuditLog['target'];
  metadata?: Record<string, unknown>;
  ip?: string | null;
  /**
   * Names something that is recorded only once, such as one decision. A writer that comes second gets
   * the entry that is there already. Not part of the hash: it repeats what the entry says.
   */
  dedupeKey?: string;
}

type HashedFields = Pick<IAuditLog, 'seq' | 'action' | 'actor' | 'target' | 'metadata' | 'ip'> & {
  organizationId: string;
  createdAt: string;
};

export function computeAuditHash(prevHash: string, fields: HashedFields): string {
  return sha256Hex(prevHash + canonicalJson(fields));
}

export async function recordAudit(input: AuditInput): Promise<IAuditLog> {
  const organizationId = new Types.ObjectId(String(input.organizationId));
  const { entry, removed } = toStoredForm({
    action: input.action,
    actor: input.actor,
    target: input.target,
    metadata: input.metadata ?? {},
    ip: input.ip ?? null,
  });
  if (removed.length) {
    // Pasted into a name or a comment, or a mistake in the calling module. The entry cannot be
    // corrected later, and the names of the fields are enough to find the place.
    logger.error(
      { action: entry.action, fields: removed },
      'kept a credential out of the audit log',
    );
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    const head = await AuditLog.findOne({ organizationId })
      .sort({ seq: -1 })
      .select('seq hash')
      .lean();
    const seq = (head?.seq ?? 0) + 1;
    const prevHash = head?.hash ?? AUDIT_GENESIS_HASH;
    const createdAt = new Date();
    const fields: HashedFields = {
      organizationId: String(organizationId),
      seq,
      ...entry,
      createdAt: createdAt.toISOString(),
    };
    try {
      const doc = await AuditLog.create({
        ...fields,
        organizationId,
        createdAt,
        prevHash,
        hash: computeAuditHash(prevHash, fields),
        ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}),
      });
      return doc.toObject();
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      if (input.dedupeKey) {
        const recorded = await AuditLog.findOne({
          organizationId,
          dedupeKey: input.dedupeKey,
        }).lean<IAuditLog>();
        if (recorded) return recorded;
      }
      // Another writer appended first — back off briefly (jittered) and retry on the new head.
      await new Promise((r) => setTimeout(r, 2 + Math.random() * Math.min(50, 5 * (attempt + 1))));
    }
  }
  logger.error({ action: input.action }, 'audit append failed after retries');
  throw new Error('Could not append audit entry');
}

export async function verifyAuditChain(organizationId: Types.ObjectId | string) {
  let prevHash = AUDIT_GENESIS_HASH;
  let expectedSeq = 1;
  let checked = 0;
  const cursor = AuditLog.find({ organizationId }).sort({ seq: 1 }).lean().cursor();
  for await (const entry of cursor) {
    const fields: HashedFields = {
      organizationId: String(entry.organizationId),
      seq: entry.seq,
      action: entry.action,
      actor: entry.actor,
      target: entry.target,
      metadata: entry.metadata ?? {},
      ip: entry.ip ?? null,
      createdAt: new Date(entry.createdAt).toISOString(),
    };
    const ok =
      entry.seq === expectedSeq &&
      entry.prevHash === prevHash &&
      entry.hash === computeAuditHash(prevHash, fields);
    if (!ok) return { valid: false, checked, firstBrokenSeq: entry.seq };
    prevHash = entry.hash;
    expectedSeq++;
    checked++;
  }
  return { valid: true, checked, firstBrokenSeq: null };
}
