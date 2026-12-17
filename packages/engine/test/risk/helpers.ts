/** Builders and a seeded generator for risk model tests. */
import {
  CRITICALITIES,
  DEFAULT_RISK_POLICY,
  EVIDENCE_CATEGORIES,
  EVIDENCE_STATUSES,
  EXECUTORS,
  formatEvidenceId,
  nodeId,
  SEVERITIES,
  type Criticality,
  type Decision,
  type EvidenceForRisk,
  type GateRule,
  type ImpactAnalysis,
  type ImpactedNode,
  type RiskFactorKey,
  type RiskPolicy,
} from '@bifrost/shared';
import type { AssessRiskInput, RiskScore } from '../../src/risk/score';

export const API = nodeId.component('acme/api', 'api');
export const WEB = nodeId.component('acme/web', 'web');
export const API_SERVICE = nodeId.module('acme/api', 'src/userService.ts');
export const API_ROUTE = nodeId.module('acme/api', 'src/userRoutes.ts');
export const API_ENDPOINT = nodeId.endpoint('acme/api', 'GET', '/api/users/:param');
export const WEB_PAGE = nodeId.module('acme/web', 'src/UserPage.tsx');

export function evidence(over: Partial<EvidenceForRisk> = {}): EvidenceForRisk {
  const evidenceId = over.evidenceId ?? 'E-001';
  return {
    evidenceId,
    key: `check:${evidenceId}`,
    category: 'tests',
    status: 'passed',
    severity: 'medium',
    required: true,
    executor: 'runner',
    relatedNodeIds: [],
    ...over,
  };
}

/** Evidence list with ids E-001, E-002, … in order. */
export const list = (...items: Partial<EvidenceForRisk>[]) =>
  items.map((item, i) => evidence({ evidenceId: formatEvidenceId(i + 1), ...item }));

export const NO_IMPACT: ImpactAnalysis = {
  changed: [],
  impacted: [],
  affectedComponents: [],
  limitations: [],
};

export function impacted(id: string, path: string[], via: string[]): ImpactedNode {
  return { nodeId: id, distance: via.length, path, via, confidence: 'static' };
}

/** One edited file, and nothing depends on it. */
export const ISOLATED_CHANGE: ImpactAnalysis = {
  changed: [{ nodeId: API_SERVICE, reason: 'file_modified' }],
  impacted: [
    impacted(API_SERVICE, [API_SERVICE], []),
    impacted(API, [API_SERVICE, API], ['contains']),
  ],
  affectedComponents: [API],
  limitations: [],
};

const toEndpoint = [API_SERVICE, API_ROUTE, API_ENDPOINT];

/** Service edited → route → endpoint → consumer in another repository. */
export const CROSS_REPOSITORY_CHANGE: ImpactAnalysis = {
  changed: [{ nodeId: API_SERVICE, reason: 'file_modified' }],
  impacted: [
    ...ISOLATED_CHANGE.impacted,
    impacted(API_ROUTE, toEndpoint.slice(0, 2), ['imports']),
    impacted(API_ENDPOINT, toEndpoint, ['imports', 'serves']),
    impacted(WEB_PAGE, [...toEndpoint, WEB_PAGE], ['imports', 'serves', 'consumes']),
    impacted(WEB, [...toEndpoint, WEB_PAGE, WEB], ['imports', 'serves', 'consumes', 'contains']),
  ],
  affectedComponents: [API, WEB],
  limitations: [],
};

export function input(over: Partial<AssessRiskInput> = {}): AssessRiskInput {
  return {
    evidence: [],
    impact: NO_IMPACT,
    componentCriticality: {},
    policy: DEFAULT_RISK_POLICY,
    ...over,
  };
}

export const policyWith = (over: Partial<RiskPolicy>): RiskPolicy => ({
  ...DEFAULT_RISK_POLICY,
  ...over,
});

export function factor(result: RiskScore, key: RiskFactorKey) {
  const found = result.factors.find((f) => f.key === key);
  if (!found) throw new Error(`factor ${key} is missing`);
  return found;
}

/** Higher is better. Used to state "never improves". */
export const DECISION_ORDER: Record<Decision, number> = {
  BLOCKED: 0,
  INCOMPLETE: 1,
  READY_WITH_WARNINGS: 2,
  READY: 3,
};

// ── Seeded generation ────────────────────────────────────────────────────────────────────────

export type Random = () => number;

/** mulberry32: small, fast and identical on every platform. */
export function seeded(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T>(random: Random, values: readonly T[]): T =>
  values[Math.floor(random() * values.length)]!;

export const chance = (random: Random, probability: number) => random() < probability;

const upTo = (random: Random, max: number) => Math.floor(random() * (max + 1));

export function shuffled<T>(random: Random, values: readonly T[]): T[] {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = upTo(random, i);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const REPOS = ['acme/api', 'acme/web', 'acme/mono'];
const COMPONENTS = ['core', 'ui'];
const VIAS = ['imports', 'serves', 'consumes', 'reads', 'usesEnv'];

function randomNode(random: Random): string {
  const repo = pick(random, REPOS);
  return pick(random, [
    nodeId.module(repo, `src/f${upTo(random, 5)}.ts`),
    nodeId.endpoint(repo, 'GET', `/api/r${upTo(random, 3)}`),
    nodeId.component(repo, pick(random, COMPONENTS)),
    nodeId.envVar(repo, 'TOKEN'),
    nodeId.collection('users'),
    'not-a-node-id',
  ]);
}

function randomImpact(random: Random): ImpactAnalysis {
  if (chance(random, 0.15)) return NO_IMPACT;
  const nodes = new Map<string, ImpactedNode>();
  const changed = Array.from({ length: 1 + upTo(random, 2) }, () =>
    nodeId.module(pick(random, REPOS), `src/f${upTo(random, 5)}.ts`),
  );
  for (const id of changed) nodes.set(id, impacted(id, [id], []));
  for (let i = upTo(random, 8); i > 0; i -= 1) {
    const from = pick(random, [...nodes.values()]);
    const id = randomNode(random);
    if (nodes.has(id)) continue;
    const via = id.startsWith('component:') ? 'contains' : pick(random, VIAS);
    nodes.set(id, impacted(id, [...from.path, id], [...from.via, via]));
  }
  const listed = [...nodes.keys()].filter((id) => id.startsWith('component:'));
  // Sometimes a component is affected without an entry that says how.
  if (chance(random, 0.2)) listed.push(nodeId.component('acme/mono', 'worker'));
  return {
    changed: [...new Set(changed)].map((id) => ({ nodeId: id, reason: 'file_modified' })),
    impacted: [...nodes.values()],
    affectedComponents: listed,
    limitations: chance(random, 0.3) ? ['2 routes use computed paths', '1 file was skipped'] : [],
  };
}

export function randomEvidence(random: Random, evidenceId: string): EvidenceForRisk {
  return evidence({
    evidenceId,
    category: pick(random, EVIDENCE_CATEGORIES),
    // Real runs mostly pass; without the bias nearly every generated case would be BLOCKED.
    status: chance(random, 0.55) ? 'passed' : pick(random, EVIDENCE_STATUSES),
    severity: pick(random, SEVERITIES),
    required: chance(random, 0.5),
    executor: pick(random, EXECUTORS),
    relatedNodeIds: Array.from({ length: upTo(random, 3) }, () => randomNode(random)),
    ...(chance(random, 0.3) ? { details: { run: upTo(random, 99), shape: { a: [1, 'b'] } } } : {}),
  });
}

function randomPolicy(random: Random): RiskPolicy {
  if (chance(random, 0.4)) return DEFAULT_RISK_POLICY;
  const raw = Array.from({ length: 6 }, () => (chance(random, 0.1) ? 0 : random()));
  const total = raw.reduce((sum, w) => sum + w, 0) || 1;
  const [C = 0, D = 0, T = 0, M = 0, E = 0, P = 0] = raw.map((w) => w / total);
  const weights =
    total === 1 && raw.every((w) => w === 0) ? DEFAULT_RISK_POLICY.weights : { C, D, T, M, E, P };
  const gates = Array.from({ length: upTo(random, 5) }, (_, i): GateRule => ({
    id: `gate-${i}`,
    description: `Gate ${i}`,
    category: pick(random, EVIDENCE_CATEGORIES),
    when: pick(random, ['failed', 'failed_or_missing'] as const),
    requiredOnly: chance(random, 0.6),
    enabled: chance(random, 0.8),
  }));
  return policyWith({
    weights,
    gates,
    blockAtScore: chance(random, 0.3) ? null : upTo(random, 100),
    warnAtScore: upTo(random, 100),
  });
}

export function randomInput(random: Random): AssessRiskInput {
  const impact = randomImpact(random);
  const componentCriticality: Record<string, Criticality> = {};
  for (const id of impact.affectedComponents) {
    if (chance(random, 0.8)) componentCriticality[id] = pick(random, CRITICALITIES);
  }
  return {
    evidence: Array.from({ length: upTo(random, 9) }, (_, i) =>
      randomEvidence(random, formatEvidenceId(i + 1)),
    ),
    impact,
    componentCriticality,
    policy: randomPolicy(random),
  };
}
