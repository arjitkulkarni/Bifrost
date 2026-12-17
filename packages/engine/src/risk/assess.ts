/**
 * Risk assessment as the API stores it: the scoring core plus a fingerprint of its inputs.
 *
 * Equal inputs give an equal hash in any order the evidence arrives in, and any change to an input
 * changes it. The hash covers inputs only. The formulae are identified by `calculationVersion`, so
 * the pair (inputHash, calculationVersion) identifies a result, and one set of inputs can be
 * compared across model versions.
 */
import type { EvidenceForRisk, ImpactAnalysis, RiskAssessmentResult } from '@bifrost/shared';
import { canonicalJson, fingerprint } from '../util/hash';
import { compareText } from './evidence';
import { scoreRisk, type AssessRiskInput } from './score';

export type { AssessRiskInput } from './score';

export function assessRisk(input: AssessRiskInput): RiskAssessmentResult {
  return { ...scoreRisk(input), inputHash: fingerprint(canonicalInputs(input)) };
}

/** Compile-time check that a field added to a contract later is hashed as well. */
type AllFieldsOf<T> = Record<keyof T, unknown>;

/**
 * Fields are picked one by one: a caller may pass wider records (with timestamps, for example),
 * and what the model never reads must not change the fingerprint.
 *
 * Arrays that are sets are sorted, because their order does not affect the result. Impact paths
 * and gates keep their order: a path is a sequence, and gates are reported in policy order.
 */
function canonicalInputs({ evidence, impact, componentCriticality, policy }: AssessRiskInput) {
  return {
    evidence: asSet(evidence.map(canonicalEvidence)),
    impact: {
      changed: asSet(impact.changed),
      impacted: asSet(impact.impacted),
      affectedComponents: asSet(impact.affectedComponents),
      limitations: asSet(impact.limitations),
    } satisfies AllFieldsOf<ImpactAnalysis>,
    componentCriticality,
    policy,
  } satisfies AllFieldsOf<AssessRiskInput>;
}

function canonicalEvidence(e: EvidenceForRisk) {
  return {
    evidenceId: e.evidenceId,
    key: e.key,
    category: e.category,
    status: e.status,
    severity: e.severity,
    required: e.required,
    executor: e.executor,
    relatedNodeIds: asSet(e.relatedNodeIds),
    details: e.details === undefined ? undefined : asEntries(e.details),
  } satisfies AllFieldsOf<EvidenceForRisk>;
}

function asSet<T>(values: readonly T[]): T[] {
  return values
    .map((value) => ({ value, key: canonicalJson(value) }))
    .sort((a, b) => compareText(a.key, b.key))
    .map(({ value }) => value);
}

/**
 * `details` is the one input whose keys can come from analysed source code. canonicalJson loses a
 * key named `__proto__`, which would let two different inputs share a hash, so objects are hashed
 * as lists of entries, where every key is data.
 */
function asEntries(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(asEntries);
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => compareText(a, b))
    .map(([key, v]) => [key, asEntries(v)]);
  return { entries };
}
