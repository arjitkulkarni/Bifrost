import { scoreRisk, type AssessRiskInput, type RiskScore } from '@bifrost/engine/risk';
import type { Criticality, Decision, DecisionInputDTO, RiskPolicy } from '@bifrost/shared';

/**
 * Tries a policy or a criticality out on the real open pull requests before anything is saved. The
 * model is a pure function, which is what makes this preview exact: saving runs the same function
 * on the same inputs.
 */

const inputOf = ({
  evidence,
  impact,
  componentCriticality,
}: DecisionInputDTO): Omit<AssessRiskInput, 'policy'> => ({
  evidence,
  impact,
  componentCriticality,
});

export interface PullPreview {
  pull: DecisionInputDTO;
  before: RiskScore;
  after: RiskScore;
  /** True when the decision would be different. */
  changes: boolean;
}

/**
 * Every open pull request under the saved policy and under the draft, highest score first. Both
 * have to be valid: the model refuses to score under a policy that could not be saved.
 */
export function previewPolicy(
  pulls: readonly DecisionInputDTO[],
  saved: RiskPolicy,
  draft: RiskPolicy,
): PullPreview[] {
  return pulls
    .map((pull) => {
      const before = scoreRisk({ ...inputOf(pull), policy: saved });
      const after = scoreRisk({ ...inputOf(pull), policy: draft });
      return { pull, before, after, changes: before.decision !== after.decision };
    })
    .sort((a, b) => b.before.score - a.before.score || a.pull.number - b.pull.number);
}

/** Which open pull requests fail each gate, whether or not the gate is switched on. */
export function gateHits(
  pulls: readonly DecisionInputDTO[],
  policy: RiskPolicy,
): Map<string, DecisionInputDTO[]> {
  const allOn = { ...policy, gates: policy.gates.map((g) => ({ ...g, enabled: true })) };
  const hits = new Map<string, DecisionInputDTO[]>(policy.gates.map((g) => [g.id, []]));
  for (const pull of pulls)
    for (const gate of scoreRisk({ ...inputOf(pull), policy: allOn }).gates)
      if (!gate.passed) hits.get(gate.gateId)?.push(pull);
  return hits;
}

/** The open pull requests that reach a component. */
export const reaching = (pulls: readonly DecisionInputDTO[], nodeId: string) =>
  pulls.filter((p) => p.impact.affectedComponents.includes(nodeId));

export interface CriticalityEffect {
  number: number;
  score: [before: number, after: number];
  decision: [before: Decision, after: Decision];
}

/** What a new criticality does to the open pull requests that reach the component. */
export function previewCriticality(
  pulls: readonly DecisionInputDTO[],
  policy: RiskPolicy,
  nodeId: string,
  criticality: Criticality,
): CriticalityEffect[] {
  return reaching(pulls, nodeId).flatMap((p) => {
    const input = inputOf(p);
    const before = scoreRisk({ ...input, policy });
    const componentCriticality = { ...input.componentCriticality, [nodeId]: criticality };
    const after = scoreRisk({ ...input, componentCriticality, policy });
    if (before.score === after.score && before.decision === after.decision) return [];
    return [
      {
        number: p.number,
        score: [before.score, after.score],
        decision: [before.decision, after.decision],
      },
    ];
  });
}
