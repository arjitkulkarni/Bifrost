/**
 * Input checks for the scoring core. An unrecognised value would turn the arithmetic into NaN, and
 * NaN fails every ">= threshold" comparison, which would read as READY. Refusing to produce a
 * decision is the safe outcome. Input that passed the zod schemas in @bifrost/shared never throws.
 */
import type { RiskPolicy } from '@bifrost/shared';
import {
  CATEGORY_LABELS,
  CRITICALITY_POINTS,
  FACTOR_KEYS,
  SEVERITY_POINTS,
  STATUS_MULTIPLIER,
} from './model';
import type { AssessRiskInput } from './score';

export function assertUsableInput({
  evidence,
  componentCriticality,
  policy,
}: AssessRiskInput): void {
  for (const e of evidence) {
    assertKnown(STATUS_MULTIPLIER, e.status, `status of ${e.evidenceId}`);
    assertKnown(SEVERITY_POINTS, e.severity, `severity of ${e.evidenceId}`);
    assertKnown(CATEGORY_LABELS, e.category, `category of ${e.evidenceId}`);
  }
  for (const [componentId, criticality] of Object.entries(componentCriticality)) {
    assertKnown(CRITICALITY_POINTS, criticality, `criticality of ${componentId}`);
  }
  assertUsablePolicy(policy);
}

function assertKnown(table: object, value: string, what: string): void {
  if (!Object.hasOwn(table, value)) throw new RangeError(`Unrecognised ${what}: ${String(value)}`);
}

/** The parts of riskPolicySchema that the arithmetic relies on. */
function assertUsablePolicy({ weights, bands, blockAtScore, warnAtScore }: RiskPolicy): void {
  const values = FACTOR_KEYS.map((key) => weights[key]);
  const inRange = values.every((w) => w >= 0 && w <= 1);
  if (!inRange || Math.abs(values.reduce((sum, w) => sum + w, 0) - 1) >= 1e-6) {
    throw new RangeError('Risk policy weights must be between 0 and 1 and sum to 1');
  }
  const thresholds = [blockAtScore ?? 0, warnAtScore, bands.moderate, bands.high, bands.critical];
  if (!thresholds.every((t) => t >= 0 && t <= 100)) {
    throw new RangeError('Risk policy thresholds must be between 0 and 100');
  }
}
