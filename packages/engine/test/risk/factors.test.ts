/** Expected numbers are worked out by hand from the documented formulae. */
import {
  CATEGORY_TO_FACTOR,
  EVIDENCE_CATEGORIES,
  nodeId,
  type Criticality,
  type EvidenceForRisk,
  type EvidenceStatus,
  type ImpactAnalysis,
  type RiskFactorKey,
  type Severity,
} from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { scoreRisk } from '../../src/risk/score';
import {
  API,
  API_SERVICE,
  CROSS_REPOSITORY_CHANGE,
  factor,
  impacted,
  input,
  ISOLATED_CHANGE,
  list,
  NO_IMPACT,
  policyWith,
  WEB,
} from './helpers';

const scoreOf = (key: RiskFactorKey, items: Partial<EvidenceForRisk>[], impact = NO_IMPACT) =>
  factor(scoreRisk(input({ evidence: list(...items), impact })), key).score;

describe('points of one item', () => {
  const rows: [EvidenceStatus, boolean, Record<Severity, number>][] = [
    ['failed', true, { info: 75, low: 75, medium: 75, high: 75, critical: 100 }],
    ['failed', false, { info: 5, low: 20, medium: 45, high: 75, critical: 100 }],
    ['warning', true, { info: 2.5, low: 10, medium: 22.5, high: 37.5, critical: 50 }],
    ['warning', false, { info: 2.5, low: 10, medium: 22.5, high: 37.5, critical: 50 }],
    ['not_run', true, { info: 3, low: 12, medium: 27, high: 45, critical: 60 }],
    ['not_run', false, { info: 1.25, low: 5, medium: 11.25, high: 18.75, critical: 25 }],
    ['unknown', true, { info: 3, low: 12, medium: 27, high: 45, critical: 60 }],
    ['unknown', false, { info: 1.25, low: 5, medium: 11.25, high: 18.75, critical: 25 }],
    ['passed', true, { info: 0, low: 0, medium: 0, high: 0, critical: 0 }],
    ['passed', false, { info: 0, low: 0, medium: 0, high: 0, critical: 0 }],
    ['skipped', true, { info: 0, low: 0, medium: 0, high: 0, critical: 0 }],
  ];
  const cases = rows.flatMap(([status, required, points]) =>
    Object.entries(points).map(
      ([severity, expected]) => [status, required, severity as Severity, expected] as const,
    ),
  );
  it.each(cases)('%s, required %s, %s → %d', (status, required, severity, expected) => {
    expect(scoreOf('C', [{ category: 'api_contract', status, required, severity }])).toBe(expected);
  });
});

describe('combining items', () => {
  const contract = (over: Partial<EvidenceForRisk>) => ({
    category: 'api_contract' as const,
    required: false,
    ...over,
  });

  it('adds 10% of every item after the worst one', () => {
    // 75 + 10% of (45 + 22.5) = 81.75
    const items = [
      contract({ status: 'failed', severity: 'medium' }),
      contract({ status: 'failed', severity: 'high' }),
      contract({ status: 'warning', severity: 'medium' }),
      contract({ status: 'passed', severity: 'critical' }),
    ];
    expect(scoreOf('C', items)).toBe(81.75);
  });

  it('keeps values that need three decimals exact', () => {
    // 18.75 + 1.875 = 20.625
    const item = contract({ status: 'unknown', severity: 'high' });
    expect(scoreOf('C', [item, item])).toBe(20.625);
    const { rationale } = factor(scoreRisk(input({ evidence: list(item, item) })), 'C');
    expect(rationale.join(' ')).toContain('the other one adds 10% of its 18.75 points');
  });

  it('caps a factor at 100', () => {
    const item = contract({ status: 'failed', severity: 'critical' });
    expect(
      scoreOf(
        'C',
        Array.from({ length: 40 }, () => item),
      ),
    ).toBe(100);
  });
});

describe('category mapping and applicability', () => {
  it.each(EVIDENCE_CATEGORIES)('%s feeds only its own factor', (category) => {
    const result = scoreRisk(
      input({ evidence: list({ category, status: 'failed', severity: 'critical' }) }),
    );
    for (const f of result.factors) {
      const isTarget = CATEGORY_TO_FACTOR[category] === f.key;
      expect(f.applicable, f.key).toBe(isTarget);
      expect(f.score, f.key).toBe(isTarget ? 100 : 0);
    }
  });

  it('reports factors in model order with name, weight and contribution', () => {
    const result = scoreRisk(
      input({
        evidence: list({ category: 'api_contract', status: 'failed', severity: 'critical' }),
      }),
    );
    expect(result.factors.map((f) => f.key).join('')).toBe('CDTMEP');
    expect(factor(result, 'C')).toMatchObject({
      name: 'Contract risk',
      weight: 0.25,
      contribution: 25,
      evidenceIds: ['E-001'],
    });
    expect(result.score).toBe(25);
  });

  it('treats a factor with only skipped evidence as not assessed', () => {
    const result = scoreRisk(
      input({ evidence: list({ category: 'preview', status: 'skipped', severity: 'critical' }) }),
    );
    expect(factor(result, 'P')).toMatchObject({ applicable: false, score: 0, evidenceIds: [] });
    expect(factor(result, 'P').rationale[0]).toContain('was not assessed');
  });

  it('computes the published example by hand', () => {
    const result = scoreRisk(
      input({
        evidence: list(
          { category: 'api_contract', status: 'failed', severity: 'critical' }, // C 100 → 25
          { category: 'tests', status: 'passed' }, // T 0
          { category: 'database_migration', status: 'warning', severity: 'high', required: false }, // M 37.5 → 5.625
          { category: 'environment', status: 'not_run', severity: 'low', required: false }, // E 5 → 0.5
        ),
        impact: CROSS_REPOSITORY_CHANGE, // D 35 + 20 + 10 = 65 → 13
        componentCriticality: { [API]: 'high', [WEB]: 'medium' },
      }),
    );
    expect(result.factors.map((f) => f.contribution)).toEqual([25, 13, 0, 5.63, 0.5, 0]);
    expect(result.score).toBe(44.1); // 44.125
    expect(result.band).toBe('moderate');
  });
});

describe('test evidence (T)', () => {
  const passedTypecheck = { category: 'typecheck', status: 'passed' } as const;

  it('is at least 50 when affected code has no test evidence at all', () => {
    const t = factor(scoreRisk(input({ impact: ISOLATED_CHANGE })), 'T');
    expect(t).toMatchObject({ score: 50, contribution: 10, applicable: true, evidenceIds: [] });
    expect(t.rationale[0]).toContain('no test evidence');
  });

  it('does not accept a type check or a build as test evidence', () => {
    expect(scoreOf('T', [passedTypecheck, { category: 'build' }], ISOLATED_CHANGE)).toBe(50);
  });

  it.each(['tests', 'integration'] as const)('drops to 0 when %s passed', (category) => {
    expect(scoreOf('T', [{ category, status: 'passed' }], ISOLATED_CHANGE)).toBe(0);
  });

  it('does not let a failing low severity test lower the factor', () => {
    const failing = {
      category: 'tests',
      status: 'failed',
      severity: 'low',
      required: false,
    } as const;
    expect(scoreOf('T', [], ISOLATED_CHANGE)).toBe(50);
    expect(scoreOf('T', [failing], ISOLATED_CHANGE)).toBe(50);
    expect(scoreOf('T', [failing, { category: 'tests' }], ISOLATED_CHANGE)).toBe(20);
  });

  it('does not treat a planned test that never ran as test evidence', () => {
    const t = factor(
      scoreRisk(input({ evidence: list({ status: 'not_run' }), impact: ISOLATED_CHANGE })),
      'T',
    );
    expect(t.score).toBe(50);
    expect(t.rationale.join(' ')).toContain('E-001');
  });

  it('exceeds the minimum when failures score higher', () => {
    expect(scoreOf('T', [{ status: 'failed' }], ISOLATED_CHANGE)).toBe(75);
  });

  it('has no minimum when nothing is affected', () => {
    expect(scoreOf('T', [passedTypecheck])).toBe(0);
    expect(factor(scoreRisk(input()), 'T').applicable).toBe(false);
  });
});

describe('dependency impact (D)', () => {
  const dScore = (impact: ImpactAnalysis, componentCriticality: Record<string, Criticality> = {}) =>
    factor(scoreRisk(input({ impact, componentCriticality })), 'D');

  it('is not applicable without impact', () => {
    expect(dScore(NO_IMPACT)).toMatchObject({ applicable: false, score: 0 });
  });

  it('ignores a component whose only affected code is the edited file', () => {
    const d = dScore(ISOLATED_CHANGE, { [API]: 'critical' });
    expect(d).toMatchObject({ applicable: true, score: 0 });
    expect(d.rationale).toHaveLength(1);
  });

  it.each([
    ['low', 10],
    ['medium', 20],
    ['high', 35],
    ['critical', 50],
  ] as const)('adds %s criticality as %d points', (criticality, points) => {
    const impact: ImpactAnalysis = {
      ...ISOLATED_CHANGE,
      impacted: [
        ...ISOLATED_CHANGE.impacted,
        impacted('module:acme/api:b.ts', [API_SERVICE, 'module:acme/api:b.ts'], ['imports']),
      ],
    };
    expect(dScore(impact, { [API]: criticality }).score).toBe(points);
  });

  it('adds components and 10 per additional repository', () => {
    // high 35 + critical 50 + one repository 10
    const d = dScore(CROSS_REPOSITORY_CHANGE, { [API]: 'high', [WEB]: 'critical' });
    expect(d.score).toBe(95);
    expect(d.rationale.join(' ')).toContain('1 other repository (acme/web): 10 points');
  });

  it('counts a repository even if the affected code there belongs to no component', () => {
    const outside = 'module:acme/docs:index.ts';
    const d = dScore({
      ...ISOLATED_CHANGE,
      impacted: [
        ...ISOLATED_CHANGE.impacted,
        impacted(outside, [API_SERVICE, outside], ['imports']),
      ],
    });
    expect(d.score).toBe(10);
  });

  it('caps at 100', () => {
    const ids = Array.from({ length: 9 }, (_, i) => nodeId.component(`acme/r${i}`, 'x'));
    const impact: ImpactAnalysis = {
      ...ISOLATED_CHANGE,
      impacted: ids.map((id) =>
        impacted(id, [API_SERVICE, `${id}/m`, id], ['imports', 'contains']),
      ),
      affectedComponents: ids,
    };
    const d = dScore(impact);
    expect(d.score).toBe(100);
    expect(d.rationale.at(-1)).toContain('capped at 100');
  });

  it('assumes medium for an undeclared criticality and says so', () => {
    const d = dScore(CROSS_REPOSITORY_CHANGE, { [API]: 'low' });
    expect(d.score).toBe(40); // 10 + 20 + 10
    expect(d.rationale.join(' ')).toContain('web (acme/web)');
    expect(d.rationale.join(' ')).toContain('criticality not declared, medium assumed');
  });

  it('counts a component when the analysis does not say how it was reached', () => {
    const d = dScore({ ...ISOLATED_CHANGE, affectedComponents: [API, 'component:acme/api:jobs'] });
    expect(d.rationale.join(' ')).toContain(
      'jobs (acme/api) is counted because it could not be shown',
    );
    expect(d.score).toBe(20);
  });

  it('is not changed by evidence, only cites the impact record', () => {
    const items = list({ category: 'impact', status: 'failed', severity: 'critical' });
    const d = factor(scoreRisk(input({ evidence: items, impact: ISOLATED_CHANGE })), 'D');
    expect(d).toMatchObject({ score: 0, evidenceIds: ['E-001'] });
  });
});

describe('score and rejected input', () => {
  it('reaches 100 and stays there when every factor is at its maximum', () => {
    const categories = [
      'api_contract',
      'tests',
      'database_migration',
      'environment',
      'preview',
    ] as const;
    const impact = {
      ...CROSS_REPOSITORY_CHANGE,
      affectedComponents: [API, WEB, 'component:acme/web:b'],
    };
    const result = scoreRisk(
      input({
        evidence: list(
          ...categories.map(
            (category) => ({ category, status: 'failed', severity: 'critical' }) as const,
          ),
        ),
        impact,
        componentCriticality: { [API]: 'critical', [WEB]: 'critical' },
      }),
    );
    expect(result.score).toBe(100);
    expect(result.band).toBe('critical');
  });

  const broken: [string, () => unknown][] = [
    [
      'NaN weight',
      () => policyWith({ weights: { C: NaN, D: 0.2, T: 0.2, M: 0.2, E: 0.2, P: 0.2 } }),
    ],
    [
      'weights that sum to 0.6',
      () => policyWith({ weights: { C: 0.1, D: 0.1, T: 0.1, M: 0.1, E: 0.1, P: 0.1 } }),
    ],
    ['negative weight', () => policyWith({ weights: { C: 1.2, D: -0.2, T: 0, M: 0, E: 0, P: 0 } })],
    ['NaN blocking threshold', () => policyWith({ blockAtScore: NaN })],
    ['NaN warning threshold', () => policyWith({ warnAtScore: NaN })],
  ];
  it.each(broken)('refuses a policy with %s', (_, policy) => {
    expect(() => scoreRisk(input({ policy: policy() as never }))).toThrow(RangeError);
  });

  it.each([
    ['status', 'green'],
    ['severity', 'constructor'],
    ['category', '__proto__'],
  ])('refuses evidence with an unrecognised %s instead of reading it as READY', (field, value) => {
    const items = list({ [field]: value } as never);
    expect(() => scoreRisk(input({ evidence: items }))).toThrow(/Unrecognised/);
  });

  it('refuses an unrecognised criticality', () => {
    expect(() =>
      scoreRisk(input({ componentCriticality: { [API]: 'toString' as never } })),
    ).toThrow(/criticality/);
  });
});
