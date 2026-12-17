import type { EvidenceRecordDTO, ValidationRunDTO } from '@bifrost/shared';
import { derivePull, isContractBreak, isRunActive } from '../derive';
import { WorkspaceError } from '../errors';
import { randomId, randomSha } from '../ids';
import type { Change } from '../store';
import type { StoredPull, WorkspaceState } from '../types';
import {
  SYSTEM_ACTOR,
  audit,
  findPull,
  iso,
  pullLabel,
  requireRole,
  withPull,
  type Context,
} from './common';

/** Validation runs and the commits that cause them. */

export function requireIdle(pull: StoredPull): void {
  if (pull.githubState !== 'open') {
    throw new WorkspaceError(
      'conflict',
      `Pull request #${pull.number} is ${pull.githubState}. Only open pull requests can change.`,
    );
  }
  if (isRunActive(pull)) {
    throw new WorkspaceError(
      'conflict',
      'A validation run is already in progress. Wait for it to finish.',
    );
  }
}

function newRun(
  pull: StoredPull,
  headSha: string,
  trigger: ValidationRunDTO['trigger'],
  now: number,
): ValidationRunDTO {
  return {
    id: randomId(),
    pullRequestId: pull.id,
    headSha,
    status: 'queued',
    trigger,
    runner: pull.evidence.some((e) => e.executor === 'runner') ? 'github_actions' : 'static_only',
    externalRunId: null,
    externalRunUrl: null,
    checksPlanned: pull.evidence.length,
    checksCompleted: 0,
    startedAt: null,
    finishedAt: null,
    error: null,
    createdAt: iso(now),
  };
}

/** Evidence belongs to a commit and a run, so both move when validation starts again. */
const restamp = (
  evidence: readonly EvidenceRecordDTO[],
  run: ValidationRunDTO,
  now: number,
): EvidenceRecordDTO[] =>
  evidence.map((e) => {
    const timing =
      e.durationMs === undefined
        ? {}
        : { startedAt: iso(now), finishedAt: iso(now + e.durationMs) };
    return {
      ...e,
      ...timing,
      headSha: run.headSha,
      validationRunId: run.id,
      createdAt: iso(now),
      source: { ...e.source, headSha: run.headSha },
    };
  });

/** Same commit, fresh run. Results that were set by hand are dropped, because the checks report again. */
export function rerunValidation(
  state: WorkspaceState,
  pullId: string,
  ctx: Context,
): Change<ValidationRunDTO> {
  const pull = findPull(state, pullId);
  requireIdle(pull);
  requireRole(ctx.actor, 'developer', 'Starting a validation run');
  const run = newRun(pull, pull.headSha, 'rerun', ctx.now);
  const next: StoredPull = {
    ...pull,
    runs: [...pull.runs, run],
    evidence: restamp(pull.evidence, run, ctx.now),
    overrides: {},
    arrived: [],
    updatedAt: iso(ctx.now),
  };
  return {
    state: withPull(state, next),
    result: run,
    audit: [
      audit(ctx, 'validation.started', 'pull_request', pull.id, {
        ...pullLabel(pull),
        headSha: run.headSha,
        trigger: run.trigger,
      }),
    ],
  };
}

/** Pushes the prepared fix as a new head commit. Earlier approvals go stale because the SHA moves. */
export function applyFix(
  state: WorkspaceState,
  pullId: string,
  ctx: Context,
): Change<ValidationRunDTO> {
  const pull = findPull(state, pullId);
  requireIdle(pull);
  requireRole(ctx.actor, 'developer', 'Pushing a fix');
  const { fix } = pull;
  if (!fix) throw new WorkspaceError('conflict', 'There is no prepared fix for this pull request.');

  const headSha = randomSha();
  const run = newRun(pull, headSha, 'webhook', ctx.now);
  const results = new Map(fix.results.map((r) => [r.key, r]));
  const evidence = pull.evidence.map((e) => {
    const result = results.get(e.key);
    if (!result) return e;
    const { durationMs: _d, startedAt: _s, finishedAt: _f, ...rest } = e;
    return { ...rest, ...result };
  });
  const changes = [...pull.changes];
  for (const file of fix.files) {
    const at = changes.findIndex((c) => c.path === file.path);
    const before = changes[at];
    if (before)
      changes[at] = {
        ...before,
        additions: before.additions + file.additions,
        deletions: before.deletions + file.deletions,
      };
    else changes.push(file);
  }
  const commit = {
    at: iso(ctx.now),
    type: 'commit',
    title: `New commit ${headSha.slice(0, 7)}`,
    detail: fix.commitMessage,
    actor: ctx.actor.name,
  };
  const next: StoredPull = {
    ...pull,
    headSha,
    changes,
    evidence: restamp(evidence, run, ctx.now),
    runs: [...pull.runs, run],
    overrides: {},
    arrived: [],
    fix: null,
    ...(pull.evidence.some(isContractBreak) ? { contractBreakCaught: true } : {}),
    updatedAt: iso(ctx.now),
    events: [...pull.events, commit],
  };
  const metadata = {
    ...pullLabel(pull),
    headSha,
    previousHeadSha: pull.headSha,
    message: fix.commitMessage,
  };
  return {
    state: withPull(state, next),
    result: run,
    audit: [audit(ctx, 'pull_request.synchronized', 'pull_request', pull.id, metadata)],
  };
}

// ── steps of a run, driven by simulation.ts ──

export type RunStep = { type: 'start' } | { type: 'arrive'; key: string } | { type: 'finish' };

const withRun = (
  pull: StoredPull,
  runId: string,
  patch: Partial<ValidationRunDTO>,
): StoredPull => ({
  ...pull,
  runs: pull.runs.map((r) => (r.id === runId ? { ...r, ...patch } : r)),
});

/** Returns result false when the run is gone, for example after a reset, so that the driver stops. */
export function stepRun(
  state: WorkspaceState,
  pullId: string,
  runId: string,
  step: RunStep,
  now: number,
): Change<boolean> {
  const pull = state.pulls[pullId];
  const run = pull?.runs.find((r) => r.id === runId);
  if (!pull?.arrived || !run) return { state, result: false };

  if (step.type === 'start') {
    return {
      state: withPull(state, withRun(pull, runId, { status: 'running', startedAt: iso(now) })),
      result: true,
    };
  }
  if (step.type === 'arrive') {
    if (pull.arrived.includes(step.key)) return { state, result: true };
    const reported = pull.evidence.find((e) => e.key === step.key)?.status !== 'not_run';
    const next = withRun(pull, runId, {
      checksCompleted: run.checksCompleted + (reported ? 1 : 0),
    });
    return {
      state: withPull(state, { ...next, arrived: [...pull.arrived, step.key] }),
      result: true,
    };
  }
  const next: StoredPull = {
    ...withRun(pull, runId, { status: 'completed', finishedAt: iso(now) }),
    arrived: null,
    assessedAt: iso(now),
    updatedAt: iso(now),
  };
  const nextState = withPull(state, next);
  const { decision, score } = derivePull(nextState, next).assessment;
  return {
    state: nextState,
    result: true,
    audit: [
      {
        action: 'decision.recorded',
        actor: SYSTEM_ACTOR,
        target: { type: 'pull_request', id: pull.id },
        metadata: { ...pullLabel(pull), decision, score, headSha: pull.headSha },
      },
    ],
  };
}
