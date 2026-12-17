import { z } from 'zod';
import {
  EVIDENCE_CATEGORIES,
  type Decision,
  type EvidenceCategory,
  type RiskBand,
  type RiskFactorKey,
} from './enums';

/**
 * Deterministic risk model.
 *
 *   R = 0.25·C + 0.20·D + 0.20·T + 0.15·M + 0.10·E + 0.10·P      (each factor 0–100)
 *
 * Mandatory gates override the score: a failed gate always yields BLOCKED, and missing
 * required evidence yields INCOMPLETE. The AI layer never changes the decision.
 */

export const RISK_CALCULATION_VERSION = 'risk-model@1.0.0';

export const FACTOR_NAMES: Record<RiskFactorKey, string> = {
  C: 'Contract risk',
  D: 'Dependency impact',
  T: 'Test evidence',
  M: 'Migration risk',
  E: 'Environment risk',
  P: 'Preview validation',
};

export const gateRuleSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  /** Category the gate inspects. */
  category: z.enum(EVIDENCE_CATEGORIES),
  /** `failed` blocks on failed evidence; `failed_or_missing` also blocks on not_run/unknown. */
  when: z.enum(['failed', 'failed_or_missing']).default('failed'),
  /** Only consider evidence marked required. */
  requiredOnly: z.boolean().default(true),
  enabled: z.boolean().default(true),
});
export type GateRule = z.infer<typeof gateRuleSchema>;

export const riskPolicySchema = z
  .object({
    version: z.string().default('policy@1'),
    weights: z
      .object({
        C: z.number().min(0).max(1),
        D: z.number().min(0).max(1),
        T: z.number().min(0).max(1),
        M: z.number().min(0).max(1),
        E: z.number().min(0).max(1),
        P: z.number().min(0).max(1),
      })
      .refine(
        (w) => Math.abs(w.C + w.D + w.T + w.M + w.E + w.P - 1) < 1e-6,
        'weights must sum to 1',
      ),
    bands: z.object({
      moderate: z.number().min(0).max(100),
      high: z.number().min(0).max(100),
      critical: z.number().min(0).max(100),
    }),
    /** Score at or above which the decision is BLOCKED by policy. Null disables score blocking. */
    blockAtScore: z.number().min(0).max(100).nullable(),
    /** Score at or above which a READY decision is downgraded to READY_WITH_WARNINGS. */
    warnAtScore: z.number().min(0).max(100),
    gates: z.array(gateRuleSchema),
    /** Approvals needed before a PR is approved for release, by decision. */
    approvalsRequired: z.object({
      READY: z.number().int().min(0).max(5),
      READY_WITH_WARNINGS: z.number().int().min(0).max(5),
    }),
  })
  .refine(({ bands }) => bands.moderate < bands.high && bands.high < bands.critical, {
    path: ['bands'],
    message: 'bands must rise from moderate to high to critical',
  })
  .refine((p) => p.blockAtScore === null || p.blockAtScore >= p.warnAtScore, {
    path: ['blockAtScore'],
    message: 'the blocking score cannot be lower than the warning score',
  });
export type RiskPolicy = z.infer<typeof riskPolicySchema>;

export const DEFAULT_RISK_POLICY: RiskPolicy = {
  version: 'policy@1',
  weights: { C: 0.25, D: 0.2, T: 0.2, M: 0.15, E: 0.1, P: 0.1 },
  bands: { moderate: 25, high: 50, critical: 75 },
  blockAtScore: 75,
  warnAtScore: 25,
  gates: [
    {
      id: 'breaking-contract',
      description: 'A confirmed breaking API contract change blocks promotion.',
      category: 'api_contract',
      when: 'failed',
      requiredOnly: true,
      enabled: true,
    },
    {
      id: 'required-tests',
      description: 'A failed required test cannot be averaged away by other passing checks.',
      category: 'tests',
      when: 'failed',
      requiredOnly: true,
      enabled: true,
    },
    {
      id: 'typecheck',
      description: 'A failed required type check blocks promotion.',
      category: 'typecheck',
      when: 'failed',
      requiredOnly: true,
      enabled: true,
    },
    {
      id: 'build',
      description: 'A failed required build blocks promotion.',
      category: 'build',
      when: 'failed',
      requiredOnly: true,
      enabled: true,
    },
    {
      id: 'migration-execution',
      description: 'An unsuccessful required migration test blocks promotion.',
      category: 'database_migration',
      when: 'failed',
      requiredOnly: true,
      enabled: true,
    },
    {
      id: 'security',
      description: 'A failed mandatory security check blocks promotion.',
      category: 'security',
      when: 'failed',
      requiredOnly: true,
      enabled: true,
    },
  ],
  approvalsRequired: { READY: 1, READY_WITH_WARNINGS: 1 },
};

export interface FactorScore {
  key: RiskFactorKey;
  name: string;
  weight: number;
  /** 0–100. */
  score: number;
  /** weight × score, rounded to 2 decimals. */
  contribution: number;
  /** False when there was nothing to assess (e.g. no migrations). Its score is then 0. */
  applicable: boolean;
  evidenceIds: string[];
  rationale: string[];
}

export interface GateResult {
  gateId: string;
  description: string;
  passed: boolean;
  evidenceIds: string[];
  message: string;
}

export interface ImpactCoverage {
  covered: number;
  total: number;
  /** 0–100, or null when nothing was affected. */
  percent: number | null;
  coveredComponents: string[];
  uncoveredComponents: string[];
  failedComponents: string[];
  limitations: string[];
}

export interface RiskAssessmentResult {
  score: number;
  band: RiskBand;
  decision: Decision;
  decisionReasons: string[];
  factors: FactorScore[];
  gates: GateResult[];
  impactCoverage: ImpactCoverage;
  /** Required evidence that is missing (not_run/unknown), by evidence id. */
  missingRequired: string[];
  unknowns: string[];
  policyVersion: string;
  calculationVersion: string;
  /** SHA-256 over the canonical inputs, so the same inputs provably give the same output. */
  inputHash: string;
}

export function bandForScore(score: number, policy: RiskPolicy = DEFAULT_RISK_POLICY): RiskBand {
  if (score >= policy.bands.critical) return 'critical';
  if (score >= policy.bands.high) return 'high';
  if (score >= policy.bands.moderate) return 'moderate';
  return 'low';
}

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
