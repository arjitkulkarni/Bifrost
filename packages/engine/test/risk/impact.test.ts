/**
 * The scoring core reads components and repositories out of impact paths. These tests run it on
 * the output of the real computeImpact, so that a change in how paths are written cannot silently
 * change scores.
 */
import { edgeId, nodeId, type EdgeKind, type GraphNode } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { computeImpact } from '../../src/graph/impact';
import { scoreRisk } from '../../src/risk/score';
import {
  API,
  API_ENDPOINT,
  API_ROUTE,
  API_SERVICE,
  factor,
  input,
  list,
  WEB,
  WEB_PAGE,
} from './helpers';

const API_TEST = nodeId.testSuite('acme/api', 'user.test.ts');
const E2E_TEST = nodeId.testSuite('acme/e2e', 'login.test.ts');
const E2E_HELPER = nodeId.module('acme/e2e', 'client.ts');

const edges: [string, EdgeKind, string][] = [
  [API, 'contains', API_SERVICE],
  [API, 'contains', API_ROUTE],
  [API, 'contains', API_ENDPOINT],
  [WEB, 'contains', WEB_PAGE],
  [API_ROUTE, 'imports', API_SERVICE],
  [API_ENDPOINT, 'serves', API_ROUTE],
  [WEB_PAGE, 'consumes', API_ENDPOINT],
  [API_TEST, 'validates', API_SERVICE],
  [E2E_TEST, 'validates', API_SERVICE],
  [E2E_HELPER, 'consumes', API_ENDPOINT],
];

const KINDS: Record<string, GraphNode['kind']> = { test: 'testSuite' };
const kindOf = (id: string) => {
  const prefix = id.slice(0, id.indexOf(':'));
  return KINDS[prefix] ?? (prefix as GraphNode['kind']);
};

const impactOf = (changed: string, without: string[] = []) => {
  const kept = edges.filter(([from, , to]) => !without.includes(from) && !without.includes(to));
  return computeImpact(
    {
      nodes: [...new Set(kept.flatMap(([from, , to]) => [from, to]))].map((id) => ({
        id,
        kind: kindOf(id),
        label: id,
      })),
      edges: kept.map(([from, kind, to]) => ({
        id: edgeId(from, kind, to),
        from,
        to,
        kind,
        confidence: 'static' as const,
        provenance: { extractor: 'test' },
      })),
    },
    [{ nodeId: changed, reason: 'file_modified' }],
  );
};

describe('scoring the output of computeImpact', () => {
  it('counts both components and each repository the change reaches', () => {
    const impact = impactOf(API_SERVICE);
    expect(impact.affectedComponents).toEqual([API, WEB]);
    const d = factor(
      scoreRisk(input({ impact, componentCriticality: { [API]: 'high', [WEB]: 'low' } })),
      'D',
    );
    // high 35 + low 10 + acme/web 10 + acme/e2e 10
    expect(d.score).toBe(65);
    expect(d.rationale.join(' ')).toContain('2 other repositories (acme/e2e, acme/web)');
  });

  it('does not count a repository whose tests were only selected', () => {
    const d = factor(
      scoreRisk(
        input({
          impact: impactOf(API_SERVICE, [E2E_HELPER, WEB_PAGE]),
          componentCriticality: { [API]: 'high' },
        }),
      ),
      'D',
    );
    expect(d.score).toBe(35);
  });

  it('gives no dependency points when only the edited file is affected', () => {
    const impact = impactOf(WEB_PAGE);
    expect(impact.affectedComponents).toEqual([WEB]);
    expect(factor(scoreRisk(input({ impact })), 'D').score).toBe(0);
  });

  it('relates evidence to the component it names or that a path shows as the owner', () => {
    const { impactCoverage } = scoreRisk(
      input({
        impact: impactOf(API_SERVICE),
        evidence: list(
          // Contract evidence names the component of the endpoint next to the endpoint itself.
          { relatedNodeIds: [API_ENDPOINT, API] },
          { relatedNodeIds: [WEB_PAGE], category: 'api_contract', status: 'failed' },
        ),
      }),
    );
    expect(impactCoverage).toMatchObject({
      coveredComponents: [API],
      failedComponents: [WEB],
      uncoveredComponents: [],
    });
  });
});
