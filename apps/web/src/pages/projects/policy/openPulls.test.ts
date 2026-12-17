import { describe, expect, it } from 'vitest';
import type { RiskPolicy } from '@bifrost/shared';
import { updateComponent, updatePolicy } from '@/data/actions/projects';
import { SAMPLE_ACTOR } from '@/data/actor';
import { decisionInputs } from '@/data/decisionInputs';
import { DEFAULT_POLICY } from '@/data/policy';
import { buildSeed } from '@/data/seed';
import { workspace } from '@/data/workspace';
import { gateHits, previewCriticality, previewPolicy } from './openPulls';

const now = Date.UTC(2026, 11, 15);
const { state } = buildSeed(now);
const ctx = { actor: SAMPLE_ACTOR, now };

const DRAFTS: Record<string, RiskPolicy> = {
  'all gates off': {
    ...DEFAULT_POLICY,
    gates: DEFAULT_POLICY.gates.map((g) => ({ ...g, enabled: false })),
  },
  'a low blocking score': { ...DEFAULT_POLICY, warnAtScore: 3, blockAtScore: 15 },
  'contracts only': { ...DEFAULT_POLICY, weights: { C: 1, D: 0, T: 0, M: 0, E: 0, P: 0 } },
};

describe.each(state.projects.map((p) => [p.name, p.id] as const))('%s', (_, projectId) => {
  const pulls = decisionInputs(state, projectId);

  it.each(Object.entries(DRAFTS))('previews exactly what saving does: %s', (_name, draft) => {
    const preview = previewPolicy(pulls, DEFAULT_POLICY, draft);
    const { result } = updatePolicy(state, { projectId, policy: draft }, ctx);
    const changes = preview
      .filter((p) => p.changes)
      .map((p) => [p.pull.number, p.before.decision, p.after.decision]);
    expect(changes.sort()).toEqual(result.changed.map((c) => [c.number, c.from, c.to]).sort());
    expect(preview).toHaveLength(result.reassessed);
  });

  it('changes nothing when the draft equals the saved policy', () => {
    const preview = previewPolicy(pulls, DEFAULT_POLICY, { ...DEFAULT_POLICY });
    expect(preview.every((p) => !p.changes && p.before.score === p.after.score)).toBe(true);
  });

  it('previews a criticality change', () => {
    for (const component of state.components.filter((c) => c.projectId === projectId)) {
      const effects = previewCriticality(pulls, DEFAULT_POLICY, component.nodeId, 'critical');
      const { state: after } = updateComponent(
        state,
        { id: component.id, patch: { criticality: 'critical' } },
        ctx,
      );
      const saved = previewPolicy(decisionInputs(after, projectId), DEFAULT_POLICY, DEFAULT_POLICY);
      for (const e of effects)
        expect(saved.find((p) => p.pull.number === e.number)!.after).toMatchObject({
          score: e.score[1],
          decision: e.decision[1],
        });
    }
  });
});

it('says what undoing a criticality change does, not what the change did', async () => {
  await workspace.reset();
  const { components } = await workspace.getState();
  const { id, nodeId, projectId, criticality } = components.find((c) => c.name === 'Customer API')!;
  const effects = async (next: typeof criticality) => {
    const now = await workspace.getState();
    const { policy } = now.projects.find((p) => p.id === projectId)!;
    return previewCriticality(decisionInputs(now, projectId), policy, nodeId, next);
  };
  const change = await effects('critical');
  expect(change.length).toBeGreaterThan(0);
  await workspace.transact((s) =>
    updateComponent(s, { id, patch: { criticality: 'critical' } }, { ...ctx, now: Date.now() }),
  );
  const undo = await effects(criticality);
  expect(undo.map((e) => [e.number, ...e.score])).toEqual(
    change.map((e) => [e.number, ...e.score.toReversed()]),
  );
  await workspace.reset();
});

it('reports the gates that would close even while they are switched off', () => {
  const customer = state.projects.find((p) => p.slug === 'customer-platform')!;
  const pulls = decisionInputs(state, customer.id);
  const off = DRAFTS['all gates off']!;
  expect(
    gateHits(pulls, off)
      .get('breaking-contract')!
      .map((p) => p.number),
  ).toEqual([184]);
});
