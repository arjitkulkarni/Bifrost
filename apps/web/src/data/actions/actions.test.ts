import { beforeEach, describe, expect, it } from 'vitest';
import type { ApprovalAction, Decision } from '@bifrost/shared';
import { SAMPLE_ACTOR, type Actor } from '../actor';
import { buildAnalytics } from '../analytics';
import { approvalState, derivePull } from '../derive';
import { CANONICAL_PULL_REQUEST_ID as RENAME } from '../ids';
import { explain } from '../explain';
import { DEFAULT_POLICY } from '../policy';
import { driveRun } from '../simulation';
import { createWorkspaceStore, type WorkspaceStore } from '../store';
import type { StoredPull } from '../types';
import { updatePolicy } from './projects';
import { createApproval, setEvidenceOutcome } from './reviews';
import { applyFix, rerunValidation } from './runs';

const NOW = Date.UTC(2026, 11, 15, 12);
const ctx = (actor: Actor = SAMPLE_ACTOR) => ({ actor, now: NOW });
const as = (role: Actor['role']): Actor => ({ ...SAMPLE_ACTOR, id: `user-${role}`, role });

let store: WorkspaceStore;
beforeEach(() => {
  store = createWorkspaceStore({ now: () => NOW });
});

const pullOf = async (id = RENAME) => (await store.getState()).pulls[id]!;
const derive = async (id = RENAME) => derivePull(await store.getState(), await pullOf(id));
const approvalsOf = async (id: string) => {
  const { assessment, policy } = await derive(id);
  return approvalState(await pullOf(id), assessment.decision, policy, SAMPLE_ACTOR);
};

/** Open pull request with this decision and no reviews, so that each test starts clean. */
async function unreviewed(decision: Decision): Promise<StoredPull> {
  const state = await store.getState();
  const pull = Object.values(state.pulls).find(
    (p) =>
      p.githubState === 'open' &&
      p.approvals.every((a) => a.headSha !== p.headSha) &&
      derivePull(state, p).assessment.decision === decision,
  );
  return pull!;
}

const review = (
  pull: Pick<StoredPull, 'id' | 'headSha'>,
  action: ApprovalAction,
  comment = '',
  actor = SAMPLE_ACTOR,
) =>
  store.transact((s) =>
    createApproval(s, pull.id, { action, comment, headSha: pull.headSha }, ctx(actor)),
  );

describe('approvals', () => {
  it.each(['BLOCKED', 'INCOMPLETE'] as const)(
    'a %s pull request takes an override by an admin, with a comment',
    async (decision) => {
      const pull = await unreviewed(decision);
      const why = 'Agreed with support';
      await expect(review(pull, 'approve')).rejects.toThrow(/cannot be approved/);
      await expect(review(pull, 'override_approve')).rejects.toThrow(/comment/);
      await expect(review(pull, 'override_approve', why, as('reviewer'))).rejects.toThrow(
        /admin role/,
      );
      expect((await approvalsOf(pull.id)).approvedForRelease).toBe(false);

      const saved = await review(pull, 'override_approve', why, as('admin'));
      expect(saved.decisionAtTime).toBe(decision);
      // The override approves the release. It does not touch the decision.
      expect((await derive(pull.id)).assessment.decision).toBe(decision);
      expect(await approvalsOf(pull.id)).toMatchObject({
        canApprove: false,
        validApprovals: 1,
        approvedForRelease: true,
      });
    },
  );

  it('need the reviewer role, the current commit and a comment for anything negative', async () => {
    const pull = await unreviewed('READY');
    await expect(review(pull, 'approve', '', as('developer'))).rejects.toThrow(/reviewer role/);
    await expect(review({ ...pull, headSha: 'f'.repeat(40) }, 'approve')).rejects.toThrow(
      /moved on/,
    );
    await expect(review(pull, 'block', 'no')).rejects.toThrow(/comment/);
    await expect(review(pull, 'override_approve', 'To be safe')).rejects.toThrow(/normal approval/);
  });

  it('do not count when they were given for an earlier commit', async () => {
    const { pulls } = await store.getState();
    const stale = Object.values(pulls).find(
      (p) => p.githubState === 'open' && p.approvals.some((a) => a.headSha !== p.headSha),
    )!;
    expect(await approvalsOf(stale.id)).toMatchObject({
      validApprovals: 0,
      approvedForRelease: false,
      canApprove: true,
    });
  });

  it('count once per person, and a later objection replaces the approval', async () => {
    const pull = await unreviewed('READY');
    await review(pull, 'approve');
    await review(pull, 'approve');
    expect(await approvalsOf(pull.id)).toMatchObject({
      validApprovals: 1,
      approvedForRelease: true,
      canApprove: false,
    });
    await review(pull, 'block', 'Found something');
    const after = await approvalsOf(pull.id);
    expect(after.approvedForRelease).toBe(false);
    expect(after.blockedBy?.action).toBe('block');
  });

  it('leave the role and the comment in the audit log', async () => {
    const pull = await unreviewed('READY');
    await review(pull, 'approve', 'Read the migration twice', as('reviewer'));
    await review(pull, 'approve');
    const [first, second] = (await store.getState()).audit.slice(-2);
    expect(first).toMatchObject({
      action: 'approval.recorded',
      metadata: { role: 'reviewer', comment: 'Read the migration twice' },
    });
    expect(second!.metadata).not.toHaveProperty('comment');
  });

  it('are closed on merged pull requests', async () => {
    const { pulls } = await store.getState();
    const merged = Object.values(pulls).find((p) => p.githubState === 'merged')!;
    await expect(review(merged, 'approve')).rejects.toThrow(/is merged/);
  });
});

describe('validation runs', () => {
  it('hide results until they arrive, and end with the decision on the audit log', async () => {
    const run = await store.transact((s) => rerunValidation(s, RENAME, ctx()));
    const waiting = await derive();
    expect(waiting.evidence.every((e) => e.status === 'not_run')).toBe(true);
    expect(waiting.assessment.decision).toBe('INCOMPLETE');
    await expect(store.transact((s) => rerunValidation(s, RENAME, ctx()))).rejects.toThrow(
      'already in progress',
    );

    await driveRun(store, RENAME, run.id, 0);
    expect((await pullOf()).runs.at(-1)).toMatchObject({
      status: 'completed',
      checksPlanned: 7,
      // The preview never ran, so it is not counted as completed.
      checksCompleted: 6,
    });
    expect((await derive()).assessment.decision).toBe('BLOCKED');
    expect((await store.getState()).audit.at(-1)).toMatchObject({
      action: 'decision.recorded',
      metadata: { decision: 'BLOCKED' },
    });
  });

  it('a fix moves the head commit, makes approvals stale and turns the decision', async () => {
    const before = await pullOf();
    await review(before, 'override_approve', 'For the demo');
    const run = await store.transact((s) => applyFix(s, RENAME, ctx()));
    await driveRun(store, RENAME, run.id, 0);

    const after = await pullOf();
    expect(after.headSha).not.toBe(before.headSha);
    expect(after.evidence.map((e) => e.evidenceId)).toEqual(
      before.evidence.map((e) => e.evidenceId),
    );
    expect(after.evidence.every((e) => e.headSha === after.headSha)).toBe(true);
    expect((await derive()).assessment.decision).toBe('READY');
    expect(await approvalsOf(RENAME)).toMatchObject({
      validApprovals: 0,
      approvedForRelease: false,
    });
    await expect(store.transact((s) => applyFix(s, RENAME, ctx()))).rejects.toThrow(
      'no prepared fix',
    );
  });

  it('a fix does not undo the contract break that was caught', async () => {
    const caught = async () =>
      buildAnalytics(await store.getState(), { days: 30 }, NOW).totals.contractBreaksCaught;
    const before = await caught();
    expect(before).toBeGreaterThan(0);
    const run = await store.transact((s) => applyFix(s, RENAME, ctx()));
    await driveRun(store, RENAME, run.id, 0);
    expect((await derive()).evidence.some((e) => e.status === 'failed')).toBe(false);
    expect(await caught()).toBe(before);
  });

  it('every prepared fix leads to a decision that can be approved', async () => {
    const { pulls } = await store.getState();
    const fixable = Object.values(pulls).filter((p) => p.fix);
    expect(fixable.length).toBeGreaterThan(4);
    for (const { id, title } of fixable) {
      const run = await store.transact((s) => applyFix(s, id, ctx()));
      await driveRun(store, id, run.id, 0);
      expect((await derive(id)).assessment.decision, title).toMatch(/^READY/);
    }
  });

  it('stop quietly when the workspace is reset in the middle', async () => {
    const run = await store.transact((s) => rerunValidation(s, RENAME, ctx()));
    const driven = driveRun(store, RENAME, run.id, 0);
    await store.reset();
    await driven;
    expect((await pullOf()).runs).toHaveLength(1);
  });
});

describe('results set by hand', () => {
  const set = (status: 'passed' | 'failed') =>
    store.transact((s) => setEvidenceOutcome(s, RENAME, { evidenceId: 'E-001', status }, ctx()));

  it('change the decision, are labelled as manual, and go away on request', async () => {
    await set('passed');
    const { evidence, assessment } = await derive();
    const { summary } = explain(await pullOf(), evidence, assessment);
    expect(evidence[0]).toMatchObject({ status: 'passed', executor: 'manual' });
    expect(assessment.decision).toBe('READY');
    // Nothing reported this result, so neither the reasons nor the text may say that a check did.
    expect(assessment.decisionReasons.join(' ')).toContain('set to passed by hand');
    expect(summary).toContain('Set to passed by hand: E-001.');
    expect(summary).not.toMatch(/(^|[.] )Passed: [^.]*E-001/);
    await set('failed');
    expect((await pullOf()).overrides).toEqual({});
    expect((await derive()).assessment.decision).toBe('BLOCKED');
  });

  it('are dropped by a new run', async () => {
    await set('passed');
    const run = await store.transact((s) => rerunValidation(s, RENAME, ctx()));
    await driveRun(store, RENAME, run.id, 0);
    expect((await derive()).assessment.decision).toBe('BLOCKED');
  });
});

describe('policy', () => {
  it('reassesses open pull requests and leaves finished ones as they were decided', async () => {
    const before = await store.getState();
    const { projectId } = before.pulls[RENAME]!;
    const policy = {
      ...DEFAULT_POLICY,
      blockAtScore: null,
      gates: DEFAULT_POLICY.gates.map((g) => ({ ...g, enabled: false })),
    };
    const result = await store.transact((s) => updatePolicy(s, { projectId, policy }, ctx()));
    expect(result.project.policy.version).toBe('policy@2');
    expect(result.changed.find((c) => c.pullRequestId === RENAME)).toMatchObject({
      from: 'BLOCKED',
      to: 'READY_WITH_WARNINGS',
    });
    const after = await store.getState();
    for (const pull of Object.values(before.pulls)) {
      if (pull.githubState === 'open') continue;
      expect(derivePull(after, after.pulls[pull.id]!).assessment).toEqual(
        derivePull(before, pull).assessment,
      );
    }
  });

  it('rejects weights that do not add up, and roles below admin', async () => {
    const projectId = (await store.getState()).projects[0]!.id;
    const save = (policy: typeof DEFAULT_POLICY, actor?: Actor) =>
      store.transact((s) => updatePolicy(s, { projectId, policy }, ctx(actor)));
    const weights = { ...DEFAULT_POLICY.weights, C: 0.9 };
    await expect(save({ ...DEFAULT_POLICY, weights })).rejects.toThrow('add up to 100%');
    await expect(save(DEFAULT_POLICY, as('reviewer'))).rejects.toThrow('admin role');
  });
});
