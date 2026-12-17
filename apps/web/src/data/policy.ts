import type { EvidenceCategory, GateRule, RiskFactorKey, RiskPolicy } from '@bifrost/shared';

/**
 * The risk policy: its defaults and its validation. Values mirror DEFAULT_RISK_POLICY in
 * @bifrost/shared (asserted equal in policy.test.ts) because the landing page must not load zod.
 * The scoring itself is the engine's: every screen calls scoreRisk from @bifrost/engine/risk.
 */

export const RISK_FACTOR_KEYS: readonly RiskFactorKey[] = ['C', 'D', 'T', 'M', 'E', 'P'];

export const FACTOR_NAMES: Record<RiskFactorKey, string> = {
  C: 'Contract risk',
  D: 'Dependency impact',
  T: 'Test evidence',
  M: 'Migration risk',
  E: 'Environment risk',
  P: 'Preview validation',
};

/** The question each factor answers, for labels and tooltips. */
export const FACTOR_QUESTIONS: Record<RiskFactorKey, string> = {
  C: 'Does every consumer still get the response it reads?',
  D: 'How many components, repositories and critical parts does the change reach?',
  T: 'Did tests, type checks and builds prove each affected component?',
  M: 'Does the migration run forwards and backwards without losing data?',
  E: 'Are the variables and security checks in place for each environment?',
  P: 'Does the change answer correctly on a preview deployment?',
};

const gate = (id: string, category: EvidenceCategory, description: string): GateRule => ({
  id,
  description,
  category,
  when: 'failed',
  requiredOnly: true,
  enabled: true,
});

export const DEFAULT_POLICY: RiskPolicy = {
  version: 'policy@1',
  weights: { C: 0.25, D: 0.2, T: 0.2, M: 0.15, E: 0.1, P: 0.1 },
  bands: { moderate: 25, high: 50, critical: 75 },
  blockAtScore: 75,
  warnAtScore: 25,
  gates: [
    gate(
      'breaking-contract',
      'api_contract',
      'A confirmed breaking API contract change blocks promotion.',
    ),
    gate(
      'required-tests',
      'tests',
      'A failed required test cannot be averaged away by other passing checks.',
    ),
    gate('typecheck', 'typecheck', 'A failed required type check blocks promotion.'),
    gate('build', 'build', 'A failed required build blocks promotion.'),
    gate(
      'migration-execution',
      'database_migration',
      'An unsuccessful required migration test blocks promotion.',
    ),
    gate('security', 'security', 'A failed mandatory security check blocks promotion.'),
  ],
  approvalsRequired: { READY: 1, READY_WITH_WARNINGS: 1 },
};

/** Human-readable problems with a policy. An empty list means it can be saved. */
export function validatePolicy(policy: RiskPolicy): string[] {
  const problems: string[] = [];
  const weights = RISK_FACTOR_KEYS.map((k) => policy.weights[k]);
  if (weights.some((w) => !Number.isFinite(w) || w < 0 || w > 1)) {
    problems.push('Each weight must be between 0 and 1.');
  }
  const sum = weights.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 1) > 1e-6) {
    problems.push(`Weights must add up to 100%. They add up to ${Math.round(sum * 1000) / 10}%.`);
  }
  const { moderate, high, critical } = policy.bands;
  if (!(moderate >= 0 && moderate < high && high < critical && critical <= 100)) {
    problems.push('Band limits must rise from moderate to high to critical, between 0 and 100.');
  }
  const inRange = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;
  if (!inRange(policy.warnAtScore)) problems.push('The warning score must be between 0 and 100.');
  if (policy.blockAtScore !== null) {
    if (!inRange(policy.blockAtScore))
      problems.push('The blocking score must be between 0 and 100, or turned off.');
    else if (policy.blockAtScore < policy.warnAtScore) {
      problems.push('The blocking score cannot be lower than the warning score.');
    }
  }
  for (const n of [policy.approvalsRequired.READY, policy.approvalsRequired.READY_WITH_WARNINGS]) {
    if (!Number.isInteger(n) || n < 0 || n > 5) {
      problems.push('Required approvals must be a whole number from 0 to 5.');
      break;
    }
  }
  return problems;
}
