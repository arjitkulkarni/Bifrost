import type { ApprovalAction, CreateApprovalInput, EvidenceStatus } from '@bifrost/shared';
import { derivePull, isReady } from '../derive';
import { WorkspaceError } from '../errors';
import { randomId } from '../ids';
import type { Change } from '../store';
import type { StoredApproval, StoredPull, WorkspaceState } from '../types';
import { audit, findPull, iso, pullLabel, requireRole, withPull, type Context } from './common';
import { requireIdle } from './runs';

/** What people decide on a pull request: reviews, overrides and results set by hand. */

const STATUSES: readonly EvidenceStatus[] = [
  'passed',
  'failed',
  'warning',
  'not_run',
  'unknown',
  'skipped',
];
const ACTIONS: readonly ApprovalAction[] = [
  'approve',
  'request_changes',
  'block',
  'override_approve',
];

/** What-if: pretend a check reported something else. A new run restores the real result. */
export function setEvidenceOutcome(
  state: WorkspaceState,
  pullId: string,
  input: { evidenceId: string; status: EvidenceStatus },
  ctx: Context,
): Change<void> {
  const pull = findPull(state, pullId);
  requireIdle(pull);
  requireRole(ctx.actor, 'reviewer', 'Setting a result by hand');
  if (!STATUSES.includes(input.status))
    throw new WorkspaceError('invalid', `"${String(input.status)}" is not an evidence status.`);
  const record = pull.evidence.find((e) => e.evidenceId === input.evidenceId);
  if (!record)
    throw new WorkspaceError(
      'not_found',
      `${input.evidenceId} does not exist on this pull request.`,
    );

  const { [record.key]: _dropped, ...others } = pull.overrides;
  // Choosing the reported status again removes the override, so the original details come back.
  const overrides =
    input.status === record.status
      ? others
      : { ...others, [record.key]: { status: input.status, by: ctx.actor.name, at: iso(ctx.now) } };
  const next: StoredPull = {
    ...pull,
    overrides,
    assessedAt: iso(ctx.now),
    updatedAt: iso(ctx.now),
  };
  const nextState = withPull(state, next);
  const after = derivePull(nextState, next).assessment;
  const metadata = {
    ...pullLabel(pull),
    evidenceId: record.evidenceId,
    reported: record.status,
    status: input.status,
    decisionBefore: derivePull(state, pull).assessment.decision,
    decisionAfter: after.decision,
    score: after.score,
  };
  return {
    state: nextState,
    result: undefined,
    audit: [audit(ctx, 'evidence.overridden', 'pull_request', pull.id, metadata)],
  };
}

export function createApproval(
  state: WorkspaceState,
  pullId: string,
  input: CreateApprovalInput,
  ctx: Context,
): Change<StoredApproval> {
  const pull = findPull(state, pullId);
  requireIdle(pull);
  const { action } = input;
  if (!ACTIONS.includes(action))
    throw new WorkspaceError('invalid', `"${String(action)}" is not a review action.`);
  if (input.headSha !== pull.headSha) {
    throw new WorkspaceError(
      'conflict',
      `The pull request has moved on to ${pull.headSha.slice(0, 7)}. Read the new report before you decide.`,
    );
  }
  const comment = input.comment.trim();
  const { decision } = derivePull(state, pull).assessment;

  if (action === 'override_approve') {
    requireRole(ctx.actor, 'admin', 'Overriding a decision');
    if (isReady(decision))
      throw new WorkspaceError(
        'conflict',
        `The decision is ${decision}, so a normal approval is enough.`,
      );
  } else {
    requireRole(ctx.actor, 'reviewer', 'Reviewing');
  }
  if (action === 'approve' && !isReady(decision)) {
    throw new WorkspaceError(
      'conflict',
      decision === 'BLOCKED'
        ? 'A BLOCKED pull request cannot be approved. Fix the cause, or have an admin or owner override it with a comment.'
        : 'Required evidence is missing, so this cannot be approved. Run the missing checks, or have an admin or owner override it with a comment.',
    );
  }
  if (action !== 'approve' && comment.length < 3) {
    throw new WorkspaceError(
      'invalid',
      'Write a comment that explains this, at least 3 characters.',
    );
  }
  if (comment.length > 2_000)
    throw new WorkspaceError('invalid', 'A comment can have at most 2,000 characters.');

  const approval: StoredApproval = {
    id: randomId(),
    headSha: pull.headSha,
    action,
    comment,
    user: { id: ctx.actor.id, name: ctx.actor.name },
    role: ctx.actor.role,
    decisionAtTime: decision,
    createdAt: iso(ctx.now),
  };
  return {
    state: withPull(state, {
      ...pull,
      approvals: [...pull.approvals, approval],
      updatedAt: iso(ctx.now),
    }),
    result: approval,
    audit: [
      audit(ctx, 'approval.recorded', 'pull_request', pull.id, {
        ...pullLabel(pull),
        action,
        decision,
        headSha: pull.headSha,
        role: ctx.actor.role,
        ...(comment ? { comment } : {}),
      }),
    ],
  };
}
