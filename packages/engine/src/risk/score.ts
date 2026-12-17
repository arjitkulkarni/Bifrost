/**
 * Deterministic risk scoring core.
 *
 *   R = 0.25·C + 0.20·D + 0.20·T + 0.15·M + 0.10·E + 0.10·P      (default weights, factors 0–100)
 *
 * Pure and free of Node and zod imports, so it also runs in a browser. The result depends only on
 * the input values, never on array order. The fingerprint of the inputs is added in assess.ts.
 *
 * Guarantees, checked by test/risk/properties.test.ts:
 *  - adding a failure never lowers the score,
 *  - a failed gate always means BLOCKED,
 *  - losing proof (passed → not_run) never improves the score or the decision,
 *  - READY needs at least one check that actually ran.
 */
import type {
  Criticality,
  EvidenceForRisk,
  ImpactAnalysis,
  RiskAssessmentResult,
  RiskBand,
  RiskPolicy,
} from '@bifrost/shared';
import { computeCoverage } from './coverage';
import { decide, evaluateGates } from './decision';
import { describeItem, isMissing, orderEvidence, uniqueIds, uniqueSorted } from './evidence';
import { computeFactors, totalScore } from './factors';
import { assertUsableInput } from './guards';
import { CALCULATION_VERSION } from './model';
import { analyseReach } from './reach';

export interface AssessRiskInput {
  /** All evidence for the validation run (static + runner + preview), with assigned evidence ids. */
  evidence: EvidenceForRisk[];
  impact: ImpactAnalysis;
  /** Component node id → criticality (from bifrost.config.json / Component records). */
  componentCriticality: Record<string, Criticality>;
  policy: RiskPolicy;
}

export type RiskScore = Omit<RiskAssessmentResult, 'inputHash'>;

export function scoreRisk(input: AssessRiskInput): RiskScore {
  assertUsableInput(input);
  const { impact, policy } = input;

  const ordered = orderEvidence(input.evidence);
  const items = ordered.filter((e) => e.status !== 'skipped');
  const reach = analyseReach(impact);
  const factors = computeFactors(items, reach, input.componentCriticality, policy);
  const score = totalScore(factors);
  const gates = evaluateGates(items, policy);

  return {
    score,
    band: bandOf(score, policy),
    ...decide(items, gates, score, policy),
    factors,
    gates,
    impactCoverage: computeCoverage(items, impact, reach),
    missingRequired: uniqueIds(items.filter((e) => e.required && isMissing(e))),
    unknowns: unknownsOf(ordered, impact),
    policyVersion: policy.version,
    calculationVersion: CALCULATION_VERSION,
  };
}

export function bandOf(score: number, policy: RiskPolicy): RiskBand {
  if (score >= policy.bands.critical) return 'critical';
  if (score >= policy.bands.high) return 'high';
  if (score >= policy.bands.moderate) return 'moderate';
  return 'low';
}

function unknownsOf(evidence: readonly EvidenceForRisk[], impact: ImpactAnalysis): string[] {
  const missing = evidence.filter(isMissing);
  // Skipped evidence never affects the result, but a required check must not vanish silently.
  const skipped = evidence.filter((e) => e.required && e.status === 'skipped');
  return [
    ...missing.filter((e) => e.required).map((e) => `${describeItem(e)}. This check is required.`),
    ...skipped.map(
      (e) => `${describeItem(e)}. This check is required but was left out of the assessment.`,
    ),
    ...missing.filter((e) => !e.required).map((e) => `${describeItem(e)}.`),
    ...uniqueSorted(impact.limitations),
  ];
}
