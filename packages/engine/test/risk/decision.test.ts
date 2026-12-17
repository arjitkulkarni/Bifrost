/** Gates, decision precedence and the sentences that explain them. */
import {
  DEFAULT_RISK_POLICY,
  type Decision,
  type EvidenceForRisk,
  type GateRule,
  type RiskPolicy,
} from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { scoreRisk } from '../../src/risk/score';
import {
  API,
  CROSS_REPOSITORY_CHANGE,
  input,
  ISOLATED_CHANGE,
  list,
  policyWith,
  WEB,
} from './helpers';

type Items = Partial<EvidenceForRisk>[];
const run = (items: Items, policy: RiskPolicy = DEFAULT_RISK_POLICY) =>
  scoreRisk(input({ evidence: list(...items), policy }));

const gate = (over: Partial<GateRule>): GateRule => ({
  id: 'g',
  description: 'A gate.',
  category: 'tests',
  when: 'failed',
  requiredOnly: true,
  enabled: true,
  ...over,
});

const passed = { category: 'tests', status: 'passed' } as const;
const failed = { category: 'tests', status: 'failed' } as const;
const optional = { required: false } as const;
const failedEnvironment = { category: 'environment', status: 'failed', severity: 'high' } as const;
const missingPreview = { category: 'preview', status: 'not_run' } as const;

describe('decision precedence', () => {
  const rows: [string, Items, Partial<RiskPolicy>, Decision][] = [
    ['no evidence at all', [], {}, 'INCOMPLETE'],
    ['only skipped evidence', [{ status: 'skipped' }], {}, 'INCOMPLETE'],
    ['only optional checks that never ran', [{ ...optional, status: 'not_run' }], {}, 'INCOMPLETE'],
    ['only the impact analysis', [{ category: 'impact' }], {}, 'INCOMPLETE'],
    ['everything passed', [passed, { category: 'build' }], {}, 'READY'],
    [
      'passed with an optional unknown',
      [passed, { ...optional, status: 'unknown', severity: 'low' }],
      {},
      'READY',
    ],
    [
      'passed with a warning',
      [passed, { ...optional, status: 'warning', severity: 'info' }],
      {},
      'READY_WITH_WARNINGS',
    ],
    [
      'optional failure',
      [passed, { ...failed, ...optional, severity: 'info' }],
      {},
      'READY_WITH_WARNINGS',
    ],
    ['required not_run', [passed, { status: 'not_run' }], {}, 'INCOMPLETE'],
    ['required unknown', [passed, { status: 'unknown', severity: 'info' }], {}, 'INCOMPLETE'],
    ['required failure without a gate', [passed, failedEnvironment], {}, 'READY_WITH_WARNINGS'],
    ['required failure behind a gate', [passed, { ...failed, severity: 'info' }], {}, 'BLOCKED'],
    ['failed gate wins over missing evidence', [failed, missingPreview], {}, 'BLOCKED'],
    [
      'missing evidence wins over an ungated failure',
      [passed, failedEnvironment, missingPreview],
      {},
      'INCOMPLETE',
    ],
    ['score at the warning threshold', [passed], { warnAtScore: 0 }, 'READY_WITH_WARNINGS'],
    ['score at the blocking threshold', [passed], { blockAtScore: 0 }, 'BLOCKED'],
    [
      'blocking score wins over missing evidence',
      [{ status: 'not_run' }],
      { blockAtScore: 1 },
      'BLOCKED',
    ],
    ['score blocking switched off', [passed], { blockAtScore: null }, 'READY'],
  ];
  it.each(rows)('%s', (_, items, policy, expected) => {
    expect(run(items, policyWith(policy)).decision).toBe(expected);
  });

  it('compares thresholds with the published score', () => {
    // Environment: failed high, required → 75 × 0.10 = 7.5
    const items: Items = [passed, failedEnvironment];
    expect(run(items, policyWith({ blockAtScore: 7.5 })).decision).toBe('BLOCKED');
    expect(run(items, policyWith({ blockAtScore: 7.6 })).decision).toBe('READY_WITH_WARNINGS');
  });

  it('never averages a failed required test away', () => {
    const noise: Items = Array.from({ length: 200 }, () => ({ category: 'build' }));
    const result = run([{ ...failed, severity: 'info' }, ...noise]);
    expect(result.score).toBe(15);
    expect(result.decision).toBe('BLOCKED');
  });
});

describe('gates', () => {
  const orMissing = { when: 'failed_or_missing' } as const;
  const rows: [string, Partial<GateRule>, Items, boolean, string[]][] = [
    ['required failure', {}, [failed], false, ['E-001']],
    ['optional failure is out of scope', {}, [{ ...failed, ...optional }], true, []],
    [
      'optional failure in scope',
      { requiredOnly: false },
      [{ ...failed, ...optional }],
      false,
      ['E-001'],
    ],
    ['other category', {}, [{ ...failed, category: 'build' }], true, []],
    ['missing is tolerated by "failed"', {}, [{ status: 'not_run' }], true, ['E-001']],
    [
      'missing fails "failed_or_missing"',
      orMissing,
      [passed, { status: 'unknown' }],
      false,
      ['E-002'],
    ],
    ['warning does not fail a gate', orMissing, [{ status: 'warning' }], true, ['E-001']],
    ['skipped is not inspected', orMissing, [{ status: 'skipped' }], true, []],
    ['nothing to inspect', orMissing, [], true, []],
  ];
  it.each(rows)('%s', (_, rule, items, isPassed, evidenceIds) => {
    const result = run(items, policyWith({ gates: [gate(rule)] }));
    expect(result.gates).toHaveLength(1);
    expect(result.gates[0]).toMatchObject({ gateId: 'g', passed: isPassed, evidenceIds });
    expect(result.decision === 'BLOCKED').toBe(!isPassed);
  });

  it('leaves disabled gates out and lets their failures end in a warning', () => {
    const result = run([passed, failed], policyWith({ gates: [gate({ enabled: false })] }));
    expect(result.gates).toEqual([]);
    expect(result.decision).toBe('READY_WITH_WARNINGS');
    expect(result.decisionReasons[0]).toContain('without an enabled gate');
  });

  it('does not claim that a gate without evidence proved anything', () => {
    const [first] = run([]).gates;
    expect(first!.passed).toBe(true);
    expect(first!.message).toContain('no required API contract evidence to inspect');
  });

  it('mentions missing results that a gate does not block on', () => {
    const [result] = run([{ status: 'not_run' }], policyWith({ gates: [gate({})] })).gates;
    expect(result!.message).toContain('E-001 produced no result');
  });
});

describe('reasons and unknowns', () => {
  it('starts with the reason for the decision and keeps the order of precedence', () => {
    const result = run(
      [
        { category: 'preview', status: 'warning', required: false },
        { category: 'environment', status: 'failed' },
        { category: 'build', status: 'not_run' },
        {
          category: 'api_contract',
          status: 'failed',
          severity: 'critical',
          key: 'contract:GET /api/users/:param',
        },
        { category: 'security', status: 'unknown', required: false },
      ],
      policyWith({ blockAtScore: 10 }),
    );
    expect(result.decision).toBe('BLOCKED');
    expect(result.decisionReasons).toEqual([
      'Gate "breaking-contract" blocks this change: E-004 failed (API contract: contract:GET /api/users/:param).',
      `The risk score of ${result.score} reaches the blocking threshold of 10.`,
      'Required evidence is missing, so readiness cannot be established: E-003 was not run (build: check:E-003).',
      'A required check failed without an enabled gate to block on it, so this change cannot be READY: E-002 failed (environment: check:E-002).',
      'Warnings need a look: E-001 reported a warning (preview: check:E-001).',
      'Optional checks without a result: E-005 could not be determined (security: check:E-005).',
    ]);
    expect(result.missingRequired).toEqual(['E-003']);
  });

  it('explains READY with the checks that ran', () => {
    const result = run([passed, { category: 'build' }, { category: 'impact' }]);
    expect(result.decisionReasons).toEqual([
      '2 checks ran and all passed (E-001, E-002) and the risk score of 0 is below the warning threshold of 25.',
    ]);
  });

  it('never lets a result that was set by hand read like a check that passed', () => {
    const byHand = { category: 'build', status: 'passed', executor: 'manual' } as const;
    const result = run([passed, byHand]);
    expect(result.decision).toBe('READY');
    expect(result.decisionReasons).toEqual([
      '1 check ran and passed (E-001) and the risk score of 0 is below the warning threshold of 25.',
      'No check stands behind what was set to passed by hand: E-002.',
    ]);

    const alone = run([byHand]);
    expect(alone.decision).toBe('INCOMPLETE');
    expect(alone.decisionReasons).toEqual([
      'No check produced a result, so nothing is known about whether this change is safe.',
      'No check stands behind what was set to passed by hand: E-001.',
    ]);
  });

  it('keeps sentences short when there are hundreds of items', () => {
    const result = run(Array.from({ length: 300 }, () => failed));
    expect(result.decisionReasons[0]).toContain('and 295 more');
    expect(result.gates.find((g) => !g.passed)!.evidenceIds).toHaveLength(300);
  });

  it('lists every unknown, required ones first, followed by limitations', () => {
    const result = scoreRisk(
      input({
        evidence: list(
          { status: 'unknown', required: false },
          { status: 'not_run' },
          { status: 'skipped' },
          { status: 'skipped', required: false },
        ),
        impact: { ...ISOLATED_CHANGE, limitations: ['2 routes use computed paths', 'a', 'a'] },
      }),
    );
    expect(result.unknowns).toEqual([
      'E-002 was not run (test: check:E-002). This check is required.',
      'E-003 was skipped (test: check:E-003). This check is required but was left out of the assessment.',
      'E-001 could not be determined (test: check:E-001).',
      '2 routes use computed paths',
      'a',
    ]);
  });
});

describe('canonical scenario: a renamed API field that another repository reads', () => {
  const scenario = (contract: Partial<EvidenceForRisk>) =>
    scoreRisk(
      input({
        evidence: list(
          { category: 'api_contract', executor: 'static', relatedNodeIds: [WEB], ...contract },
          { category: 'tests', status: 'passed', relatedNodeIds: [API] },
          { category: 'typecheck', status: 'passed', relatedNodeIds: [API] },
        ),
        impact: CROSS_REPOSITORY_CHANGE,
        componentCriticality: { [API]: 'high', [WEB]: 'high' },
      }),
    );

  it('is BLOCKED although the API tests and type check passed', () => {
    const result = scenario({ status: 'failed', severity: 'critical' });
    expect(result.decision).toBe('BLOCKED');
    expect(result.decisionReasons[0]).toContain('E-001');
    expect(result.impactCoverage).toMatchObject({ covered: 1, total: 2, failedComponents: [WEB] });
  });

  it('is not BLOCKED once the API returns both fields', () => {
    const result = scenario({ status: 'passed', severity: 'info' });
    expect(result.decision).toBe('READY');
    expect(result.impactCoverage.percent).toBe(100);
  });
});
