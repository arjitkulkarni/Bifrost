/**
 * Constants of the risk model, kept free of runtime imports so the scoring core can also run in
 * a browser. Values that exist in @bifrost/shared are repeated here on purpose (importing them
 * would pull in zod); test/risk/model.test.ts asserts that both copies stay equal.
 */
import type {
  Criticality,
  EvidenceCategory,
  EvidenceStatus,
  RiskFactorKey,
  Severity,
} from '@bifrost/shared';

export const CALCULATION_VERSION = 'risk-model@1.0.0';

export const FACTOR_KEYS = ['C', 'D', 'T', 'M', 'E', 'P'] as const satisfies RiskFactorKey[];

export const FACTOR_NAMES: Record<RiskFactorKey, string> = {
  C: 'Contract risk',
  D: 'Dependency impact',
  T: 'Test evidence',
  M: 'Migration risk',
  E: 'Environment risk',
  P: 'Preview validation',
};

export const CATEGORY_TO_FACTOR: Partial<Record<EvidenceCategory, RiskFactorKey>> = {
  api_contract: 'C',
  tests: 'T',
  typecheck: 'T',
  build: 'T',
  integration: 'T',
  database_migration: 'M',
  environment: 'E',
  security: 'E',
  preview: 'P',
};

export const CATEGORY_LABELS: Record<EvidenceCategory, string> = {
  api_contract: 'API contract',
  database_migration: 'database migration',
  tests: 'test',
  typecheck: 'type check',
  build: 'build',
  environment: 'environment',
  preview: 'preview',
  integration: 'integration test',
  security: 'security',
  impact: 'impact analysis',
};

export const SEVERITY_POINTS: Record<Severity, number> = {
  info: 5,
  low: 20,
  medium: 45,
  high: 75,
  critical: 100,
};

/** Share of the severity points that counts, by status. Missing proof weighs more when it was required. */
export const STATUS_MULTIPLIER: Record<EvidenceStatus, { required: number; optional: number }> = {
  failed: { required: 1, optional: 1 },
  warning: { required: 0.5, optional: 0.5 },
  not_run: { required: 0.6, optional: 0.25 },
  unknown: { required: 0.6, optional: 0.25 },
  passed: { required: 0, optional: 0 },
  skipped: { required: 0, optional: 0 },
};

export const CRITICALITY_POINTS: Record<Criticality, number> = {
  low: 10,
  medium: 20,
  high: 35,
  critical: 50,
};

/** Same default as `criticality` in bifrost.config.json; its use is always stated in the rationale. */
export const ASSUMED_CRITICALITY: Criticality = 'medium';

/** A required check that failed scores at least this much, whatever severity it was given. */
export const REQUIRED_FAILURE_FLOOR = 75;
/** Lower bound of T while something is impacted and no test has shown that it works. */
export const NO_TEST_EVIDENCE_FLOOR = 50;
/** Every item after the worst one adds this share of its points, so failures never average out. */
export const COMPOUNDING_SHARE = 0.1;
export const REPOSITORY_CROSSING_POINTS = 10;

/** Half-up rounding that first drops binary noise, so 6.505 becomes 6.51 as it would on paper. */
export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(Number((value * factor).toPrecision(12))) / factor;
}
