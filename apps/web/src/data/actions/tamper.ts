import type { AuditLogDTO } from '@bifrost/shared';
import { WorkspaceError } from '../errors';
import type { Change } from '../store';
import type { WorkspaceState } from '../types';

/**
 * The tamper demonstration: edits one stored entry the way someone with database access would.
 * The content changes and the recorded hash does not, so verification fails at that entry. It
 * leaves no audit entry of its own, because a silent edit would not either.
 */

const replace = (state: WorkspaceState, entry: AuditLogDTO) =>
  state.audit.map((e) => (e.seq === entry.seq ? entry : e));

export function tamperAudit(state: WorkspaceState, seq?: number): Change<AuditLogDTO> {
  if (state.tampered) {
    throw new WorkspaceError(
      'conflict',
      `Entry ${state.tampered.seq} is already altered. Restore it first.`,
    );
  }
  // Without a choice, pick the most tempting target: the latest BLOCKED decision.
  const target =
    seq === undefined
      ? ([...state.audit].reverse().find((e) => e.metadata.decision === 'BLOCKED') ??
        state.audit[0])
      : state.audit.find((e) => e.seq === seq);
  if (!target) throw new WorkspaceError('not_found', `There is no audit entry ${seq ?? 1}.`);
  const { decision } = target.metadata;
  const metadata =
    decision === undefined
      ? { ...target.metadata, edited: true }
      : { ...target.metadata, decision: decision === 'READY' ? 'BLOCKED' : 'READY' };
  const altered: AuditLogDTO = { ...target, metadata };
  return { state: { ...state, tampered: target, audit: replace(state, altered) }, result: altered };
}

export function restoreAudit(state: WorkspaceState): Change<AuditLogDTO | null> {
  const original = state.tampered;
  if (!original) return { state, result: null };
  return { state: { ...state, tampered: null, audit: replace(state, original) }, result: original };
}
