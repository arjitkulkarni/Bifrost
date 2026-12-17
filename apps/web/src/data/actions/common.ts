import type { AuditLogDTO, Role } from '@bifrost/shared';
import { hasRole, type Actor } from '../actor';
import { WorkspaceError } from '../errors';
import type { AuditDraft, StoredPull, WorkspaceState } from '../types';

/** Shared pieces of the state changes. Every change is a pure function of the current state. */

export interface Context {
  actor: Actor;
  now: number;
}

export const iso = (ms: number) => new Date(ms).toISOString();

export const SYSTEM_ACTOR: AuditLogDTO['actor'] = { type: 'system', id: null, name: 'Bifröst' };

export const audit = (
  { actor }: Context,
  action: string,
  type: string,
  id: string | null,
  metadata: Record<string, unknown> = {},
): AuditDraft => ({
  action,
  actor: { type: 'user', id: actor.id, name: actor.name },
  target: { type, id },
  metadata,
});

export function requireRole(actor: Actor, minimum: Role, what: string): void {
  if (hasRole(actor, minimum)) return;
  throw new WorkspaceError(
    'forbidden',
    `Your role is ${actor.role}. ${what} takes the ${minimum} role or higher.`,
  );
}

export function findPull(state: WorkspaceState, id: string): StoredPull {
  const pull = state.pulls[id];
  if (!pull)
    throw new WorkspaceError('not_found', 'This pull request does not exist in the workspace.');
  return pull;
}

export const withPull = (state: WorkspaceState, pull: StoredPull): WorkspaceState => ({
  ...state,
  pulls: { ...state.pulls, [pull.id]: pull },
});

export const pullLabel = (pull: StoredPull) => ({ repository: pull.repoKey, number: pull.number });

/** Trims a required text field and checks its length. */
export function requireText(value: string, label: string, min: number, max: number): string {
  const text = value.trim();
  if (text.length < min) {
    throw new WorkspaceError(
      'invalid',
      min <= 1 ? `${label} is required.` : `${label} needs at least ${min} characters.`,
    );
  }
  if (text.length > max)
    throw new WorkspaceError('invalid', `${label} can have at most ${max} characters.`);
  return text;
}
