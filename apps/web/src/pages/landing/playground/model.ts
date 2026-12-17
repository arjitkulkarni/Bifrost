import { scoreRisk, type RiskScore } from '@bifrost/engine/risk';
import type {
  Confidence,
  Decision,
  EvidenceStatus,
  FactorScore,
  ImpactAnalysis,
  RiskFactorKey,
  Severity,
} from '@bifrost/shared';
import { DEFAULT_POLICY, RISK_FACTOR_KEYS } from '@/data/policy';
import type { Mark } from '../icons';
import { PLAIN_CHECKS } from '../plain';
import { RESULTS, type Result, type Version } from '../recorded';

/** Weights as shares of 1, the way a policy stores them. */
export type Weights = Record<RiskFactorKey, number>;
/** What each of the nine checks said, by evidence number. */
export type Outcomes = Record<string, Mark>;

export interface Setup {
  outcomes: Outcomes;
  weights: Weights;
}

export const recorded = (version: Version): Setup => ({
  outcomes: Object.fromEntries(RESULTS.map((r) => [r.id, r[version][0]])),
  weights: DEFAULT_POLICY.weights,
});
export const START = recorded('renamed');

/** These two said the same before and after the fix, and neither weighs much. They stay as they are. */
const FIXED = ['E-003', 'E-005'];
export const CHECKS = RESULTS.filter((r) => !FIXED.includes(r.id));

// ── what the engine needs to know ──

const API = 'acme/customer-api';
const WEB = 'acme/customer-web';
const api = `component:${API}:api`;
const web = `component:${WEB}:web`;
const service = `module:${API}:src/services/userService.ts`;
const routes = `module:${API}:src/routes/users.ts`;
const client = `module:${WEB}:src/api/users.ts`;

const step = (nodeId: string, via: string, confidence: Confidence) => ({
  nodeId,
  distance: 1,
  via: [via],
  path: [service, nodeId],
  confidence,
});

/**
 * One path into each component is all that the score looks at: both contain code that depends on
 * the change, and one of them is in another repository.
 */
const IMPACT: ImpactAnalysis = {
  changed: [{ nodeId: service, reason: 'contract_changed' }],
  impacted: [step(routes, 'imports', 'static'), step(client, 'consumes', 'inferred')],
  affectedComponents: [api, web],
  limitations: [],
};

/** How the engine's sentences name a check that has no command. */
const SUBJECT: Record<string, string> = {
  'E-003': 'customer-api',
  'E-004': 'rename-user-name.js',
  'E-005': 'User.ts',
  'E-006': 'changed files',
};

const STATUS: Record<Mark, EvidenceStatus> = {
  passed: 'passed',
  failed: 'failed',
  warning: 'warning',
  unknown: 'not_run',
};

/** The severities that the API gives to these results. */
function severityOf(r: Result, mark: Mark): Severity {
  if (mark === 'passed') return 'info';
  if (mark === 'warning') return 'medium';
  if (mark === 'unknown') return r.required ? 'high' : 'low';
  return r.category === 'typecheck' || r.category === 'tests' ? 'high' : 'critical';
}

export const assess = ({ outcomes, weights }: Setup): RiskScore =>
  scoreRisk({
    evidence: RESULTS.map((r) => ({
      evidenceId: r.id,
      key: r.command ?? SUBJECT[r.id] ?? r.name,
      category: r.category,
      status: STATUS[outcomes[r.id]!],
      severity: severityOf(r, outcomes[r.id]!),
      required: r.required,
      executor: r.command ? 'runner' : 'static',
      relatedNodeIds: r.command ? [api] : [],
    })),
    impact: IMPACT,
    componentCriticality: { [api]: 'high', [web]: 'high' },
    policy: { ...DEFAULT_POLICY, weights },
  });

/**
 * Sets one weight and scales the others so that the total stays at 100%, which the policy
 * requires. When the others are all zero there is no ratio to keep, so they share equally.
 */
export function withWeight(weights: Weights, key: RiskFactorKey, value: number): Weights {
  const others = RISK_FACTOR_KEYS.filter((k) => k !== key);
  const rest = others.reduce((sum, k) => sum + weights[k], 0);
  const left = 1 - value;
  const next = { ...weights, [key]: value };
  for (const k of others) next[k] = rest > 0 ? (weights[k] / rest) * left : left / others.length;
  return next;
}

/** What made a factor score, so that its block can look like it. */
export type BlockTone = 'failed' | 'warning' | 'missing' | 'reach' | 'clear';
export function toneOf(factor: FactorScore, outcomes: Outcomes): BlockTone {
  if (factor.key === 'D') return 'reach';
  if (factor.score === 0) return 'clear';
  const marks = factor.evidenceIds.map((id) => outcomes[id]);
  return marks.includes('failed') ? 'failed' : marks.includes('unknown') ? 'missing' : 'warning';
}

export const GATE_STATE: Record<Decision, 'open' | 'half' | 'shut'> = {
  READY: 'open',
  READY_WITH_WARNINGS: 'open',
  INCOMPLETE: 'half',
  BLOCKED: 'shut',
};

/**
 * The reasons of the engine in plain words, in the same order: what blocks, what is missing, and
 * what is worth a look. Every required check on this page has a gate, so its failure blocks.
 */
export function plainReasons({ decision, score }: RiskScore, outcomes: Outcomes): string[] {
  const { warnAtScore, blockAtScore } = DEFAULT_POLICY;
  const names = (mark: Mark, required: boolean) =>
    RESULTS.filter((r) => outcomes[r.id] === mark && r.required === required).map(
      (r) => PLAIN_CHECKS[r.id]!.name,
    );
  const tooHigh = blockAtScore !== null && score >= blockAtScore;
  return [
    ...names('failed', true).map((name) => `“${name}” failed. One failure like this is enough.`),
    ...(tooHigh ? [`The risk is ${score}. From ${blockAtScore} on, nothing goes out.`] : []),
    ...names('unknown', true).map(
      (name) => `“${name}” has no result, so nobody knows whether it would have passed.`,
    ),
    ...names('warning', false).map((name) => `“${name}” is worth a look before the release.`),
    ...(score >= warnAtScore && !tooHigh
      ? [`The risk is ${score}. From ${warnAtScore} on, it asks you to be careful.`]
      : []),
    ...(decision === 'READY' ? ['Nothing failed, and nothing that is needed is missing.'] : []),
    ...names('unknown', false).map(
      (name) => `“${name}” has no result. It is optional, so it holds nothing back.`,
    ),
  ];
}

// ── three things to find ──

export interface Lesson {
  id: string;
  find: string;
  hint: string;
  learned: string;
  found: (result: RiskScore, setup: Setup) => boolean;
  example: Setup;
}

const allPassed = Object.fromEntries(RESULTS.map((r) => [r.id, 'passed' as const]));
const nothingFailed = (s: Setup) => !Object.values(s.outcomes).includes('failed');

/** Three situations worth finding. Each can also be set up with one click. */
export const LESSONS: Lesson[] = [
  {
    id: 'low-but-blocked',
    find: 'Low risk, and still a no',
    hint: 'Let “Customer page” fail, and move the slider “Programs that rely on it” to zero.',
    learned:
      'A score is an average, and one real failure can hide in an average. So one failure is enough to close the gate.',
    found: (r) => r.decision === 'BLOCKED' && r.band === 'low',
    example: {
      outcomes: { ...allPassed, 'E-001': 'failed' },
      weights: withWeight(START.weights, 'C', 0),
    },
  },
  {
    id: 'nothing-failed',
    find: 'Nothing failed, and still not a yes',
    hint: 'Switch “Automatic tests” to “No result”, and let everything else pass.',
    learned:
      'Not knowing is not the same as being fine. The answer is Incomplete until the check has run.',
    found: (r, s) => r.decision === 'INCOMPLETE' && nothingFailed(s),
    example: { outcomes: { ...allPassed, 'E-008': 'unknown' }, weights: START.weights },
  },
  {
    id: 'ready',
    find: 'A clear yes',
    hint: 'Let every check pass, “Stored data” included.',
    learned:
      'Nothing failed and nothing is missing. The risk stays at 16, because the change still reaches two programs.',
    found: (r) => r.decision === 'READY',
    example: { outcomes: allPassed, weights: START.weights },
  },
];
