import type { AuditLogDTO, AuditVerifyDTO } from '@bifrost/shared';
import { canonicalJson, sha256Hex } from './hash';
import { stableId } from './ids';
import type { AuditDraft } from './types';

/**
 * The same tamper-evident chain the API writes (apps/api/src/modules/audit/service.ts):
 *   hash(n) = sha256(hash(n-1) + canonicalJson(entry n without its hashes))
 * Changing any stored entry changes its hash, which no longer matches the one on record.
 */

export const GENESIS_HASH = '0'.repeat(64);

function entryHash(organizationId: string, entry: AuditLogDTO, prevHash: string): Promise<string> {
  const { seq, action, actor, target, metadata, ip, createdAt } = entry;
  return sha256Hex(
    prevHash +
      canonicalJson({ organizationId, seq, action, actor, target, metadata, ip, createdAt }),
  );
}

/** Numbers, links and hashes the drafts on top of an existing chain. Returns a new array. */
export async function appendEntries(
  organizationId: string,
  chain: readonly AuditLogDTO[],
  drafts: readonly AuditDraft[],
  now: () => number,
): Promise<AuditLogDTO[]> {
  const out = [...chain];
  for (const draft of drafts) {
    const head = out[out.length - 1];
    const seq = (head?.seq ?? 0) + 1;
    const entry: AuditLogDTO = {
      id: stableId(`audit:${organizationId}:${seq}`),
      seq,
      action: draft.action,
      actor: draft.actor,
      target: draft.target,
      metadata: draft.metadata ?? {},
      ip: null,
      prevHash: head?.hash ?? GENESIS_HASH,
      hash: '',
      createdAt: draft.createdAt ?? new Date(now()).toISOString(),
    };
    out.push({ ...entry, hash: await entryHash(organizationId, entry, entry.prevHash) });
  }
  return out;
}

/** Recomputes every hash from the stored entries and reports the first one that does not match. */
export async function verifyChain(
  organizationId: string,
  chain: readonly AuditLogDTO[],
): Promise<AuditVerifyDTO> {
  let prevHash = GENESIS_HASH;
  let checked = 0;
  for (const entry of chain) {
    const intact =
      entry.seq === checked + 1 &&
      entry.prevHash === prevHash &&
      entry.hash === (await entryHash(organizationId, entry, prevHash));
    if (!intact) return { valid: false, checked, firstBrokenSeq: entry.seq };
    prevHash = entry.hash;
    checked += 1;
  }
  return { valid: true, checked, firstBrokenSeq: null };
}

/** Every action the workspace records, for filter menus. Seeds and changes use no others. */
export const AUDIT_ACTIONS = [
  'api_key.created',
  'api_key.revoked',
  'approval.recorded',
  'component.updated',
  'decision.recorded',
  'evidence.overridden',
  'member.added',
  'member.removed',
  'member.role_changed',
  'organization.created',
  'organization.updated',
  'policy.updated',
  'project.created',
  'pull_request.synchronized',
  'release.created',
  'release.outcome_recorded',
  'repository.connected',
  'validation.started',
  'webhook.created',
  'webhook.deleted',
  'webhook.tested',
  'webhook.updated',
] as const;

export const AUDIT_TARGET_TYPES = [
  'api_key',
  'component',
  'member',
  'organization',
  'project',
  'pull_request',
  'release',
  'repository',
  'webhook',
] as const;
