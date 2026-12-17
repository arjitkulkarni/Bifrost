/** Coverage credits a component only when a check that ran and passed provably concerns it. */
import { nodeId, type EvidenceForRisk, type ImpactAnalysis } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { scoreRisk } from '../../src/risk/score';
import {
  API,
  API_ENDPOINT,
  API_SERVICE,
  CROSS_REPOSITORY_CHANGE,
  impacted,
  input,
  list,
  NO_IMPACT,
  WEB,
  WEB_PAGE,
} from './helpers';

type Items = Partial<EvidenceForRisk>[];
const coverage = (items: Items, impact: ImpactAnalysis = CROSS_REPOSITORY_CHANGE) =>
  scoreRisk(input({ evidence: list(...items), impact })).impactCoverage;

it('has no percentage when nothing is affected', () => {
  expect(coverage([{ relatedNodeIds: [API] }], NO_IMPACT)).toEqual({
    covered: 0,
    total: 0,
    percent: null,
    coveredComponents: [],
    uncoveredComponents: [],
    failedComponents: [],
    limitations: [],
  });
});

describe('one affected component per repository', () => {
  const web = { relatedNodeIds: [WEB] };
  const rows: [string, Items, string[], string[]][] = [
    ['no evidence', [], [], []],
    ['component id', [web], [WEB], []],
    ['module on a contains path', [{ relatedNodeIds: [WEB_PAGE] }], [WEB], []],

    ['one item for both', [{ relatedNodeIds: [API_SERVICE, WEB_PAGE] }], [API, WEB], []],
    ['unaffected node', [{ relatedNodeIds: ['module:acme/web:other.ts'] }], [], []],
    ['hostile ids', [{ relatedNodeIds: ['__proto__', 'constructor', ''] }], [], []],
    ['a whole repository', [{ relatedNodeIds: ['repo:acme/api'] }], [], []],
    ['not run', [{ ...web, status: 'not_run' }], [], []],
    ['unknown', [{ ...web, status: 'unknown' }], [], []],
    ['skipped', [{ ...web, status: 'skipped' }], [], []],
    ['warning is not a pass', [{ ...web, status: 'warning' }], [], []],
    ['impact analysis is not validation', [{ ...web, category: 'impact' }], [], []],
    ['a pass set by hand is not validation', [{ ...web, executor: 'manual' }], [], []],
    ['failure', [{ ...web, status: 'failed', required: false }], [], [WEB]],
    [
      'failure outweighs a pass',
      [web, { relatedNodeIds: [WEB_PAGE], status: 'failed' }],
      [],
      [WEB],
    ],
  ];
  it.each(rows)('%s', (_, items, covered, failed) => {
    const result = coverage(items);
    expect(result).toEqual({
      covered: covered.length,
      total: 2,
      percent: covered.length * 50,
      coveredComponents: covered,
      failedComponents: failed,
      uncoveredComponents: [API, WEB].filter((id) => ![...covered, ...failed].includes(id)),
      limitations: [],
    });
  });
});

describe('affected code without an established owner', () => {
  // No path says which component has the endpoint. It may belong to none: `scripts/` for example.
  const pass: Items = [{ relatedNodeIds: [API_ENDPOINT] }];

  it('does not credit the only affected component of the repository', () => {
    const result = coverage(pass);
    expect(result).toMatchObject({ covered: 0, uncoveredComponents: [API, WEB] });
    expect(result.limitations).toEqual([
      'E-001: affected code could not be tied to a single component, ' +
        'so this evidence was not counted as coverage for it.',
    ]);
  });

  it('credits the component when the same evidence names it', () => {
    const result = coverage([{ relatedNodeIds: [API_ENDPOINT, API] }]);
    expect(result).toMatchObject({ coveredComponents: [API], limitations: [] });
  });

  it('still blames that component for a failure, because a doubt must not hide one', () => {
    const result = coverage([{ relatedNodeIds: [API_ENDPOINT], status: 'failed' }]);
    expect(result).toMatchObject({ covered: 0, failedComponents: [API] });
  });
});

describe('checks that say nothing about the code of a component', () => {
  const variable = nodeId.envVar('acme/api', 'TOKEN');
  const migration = nodeId.migration('acme/api', 'migrations/1.js');
  const impact: ImpactAnalysis = {
    changed: [variable, migration].map((id) => ({ nodeId: id, reason: 'file_modified' })),
    impacted: [
      impacted(variable, [variable], []),
      impacted(migration, [migration], []),
      impacted(API, [variable, API], ['contains']),
    ],
    affectedComponents: [API],
    limitations: [],
  };

  it.each([
    ['a variable that is set', variable, 'environment'],
    ['a safe migration', migration, 'database_migration'],
  ] as const)('does not cover the component with %s', (_, id, category) => {
    const result = coverage([{ relatedNodeIds: [id], category }], impact);
    expect(result).toMatchObject({ covered: 0, percent: 0, uncoveredComponents: [API] });
    const failed = coverage([{ relatedNodeIds: [id], category, status: 'failed' }], impact);
    expect(failed.failedComponents).toEqual([API]);
  });
});

describe('several affected components in one repository', () => {
  const core = nodeId.component('acme/mono', 'core');
  const ui = nodeId.component('acme/mono', 'ui');
  const edited = nodeId.module('acme/mono', 'core/a.ts');
  const open = nodeId.module('acme/mono', 'somewhere.ts');
  const page = nodeId.module('acme/mono', 'ui/page.tsx');
  const impact: ImpactAnalysis = {
    changed: [{ nodeId: edited, reason: 'file_modified' }],
    impacted: [
      impacted(edited, [edited], []),
      impacted(core, [edited, core], ['contains']),
      impacted(open, [edited, open], ['imports']),
      impacted(page, [edited, page], ['imports']),
      impacted(ui, [edited, page, ui], ['imports', 'contains']),
    ],
    affectedComponents: [ui, core, ui],
    limitations: ['1 file was skipped'],
  };

  it('uses contains steps to tell the components apart', () => {
    const result = coverage([{ relatedNodeIds: [page] }], impact);
    expect(result).toMatchObject({ covered: 1, total: 2, coveredComponents: [ui] });
    expect(result.limitations).toEqual(['1 file was skipped']);
  });

  it('credits nobody when the owner is open, and says so', () => {
    const result = coverage([{ relatedNodeIds: [open] }], impact);
    expect(result).toMatchObject({ covered: 0, uncoveredComponents: [core, ui] });
    expect(result.limitations[1]).toContain(
      'E-001: affected code could not be tied to a single component',
    );
  });

  it('does not call a component covered while a failure may belong to it', () => {
    const passes: Items = [{ relatedNodeIds: [core] }, { relatedNodeIds: [ui] }];
    expect(coverage(passes, impact).covered).toBe(2);
    const result = coverage([...passes, { relatedNodeIds: [open], status: 'failed' }], impact);
    expect(result).toMatchObject({ covered: 0, failedComponents: [] });
  });

  it('settles an open node when the evidence names the component', () => {
    const result = coverage(
      [{ relatedNodeIds: [ui] }, { relatedNodeIds: [core, open], status: 'failed' }],
      impact,
    );
    expect(result).toMatchObject({ coveredComponents: [ui], failedComponents: [core] });
    expect(result.limitations).toEqual(['1 file was skipped']);
  });
});
