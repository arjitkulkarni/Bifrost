import { describe, expect, it } from 'vitest';
import {
  DECISIONS,
  EDGE_KINDS,
  EVIDENCE_CATEGORIES,
  EVIDENCE_STATUSES,
  NODE_KINDS,
  RELEASE_OUTCOMES,
  evidenceDraftSchema,
} from '@bifrost/shared';
import { buildAnalytics } from '../analytics';
import { AUDIT_ACTIONS, AUDIT_TARGET_TYPES } from '../audit';
import { derivePull, toRelease } from '../derive';
import { explain } from '../explain';
import { impactSubgraph } from '../impact';
import { CANONICAL_PULL_REQUEST_ID, nodeId } from '../ids';
import { planOf } from '../report';
import { buildSeed } from './index';

const DAY = 86_400_000;
const ANCHOR = Date.UTC(2026, 11, 15, 12);
const { state, audit } = buildSeed(ANCHOR);
const pulls = Object.values(state.pulls);
const derived = pulls.map((pull) => ({ pull, ...derivePull(state, pull) }));
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

describe('sample workspace', () => {
  it('is a pure function of its anchor', () => {
    expect(buildSeed(ANCHOR)).toEqual({ state, audit });
  });

  it('has three projects with graphs of 15 to 35 connected nodes', () => {
    expect(state.projects).toHaveLength(3);
    for (const { graph } of Object.values(state.graphs)) {
      expect(graph.nodes.length).toBeGreaterThanOrEqual(15);
      expect(graph.nodes.length).toBeLessThanOrEqual(35);
      const ids = new Set(graph.nodes.map((n) => n.id));
      const linked = new Set(graph.edges.flatMap((e) => [e.from, e.to]));
      expect(ids.size).toBe(graph.nodes.length);
      for (const n of graph.nodes) {
        expect(NODE_KINDS).toContain(n.kind);
        expect(linked.has(n.id), n.id).toBe(true);
      }
      for (const e of graph.edges) {
        expect(EDGE_KINDS).toContain(e.kind);
        expect(ids.has(e.from) && ids.has(e.to), e.id).toBe(true);
      }
    }
  });

  it('covers every decision, evidence status, category and release outcome', () => {
    const open = derived.filter((d) => d.pull.githubState === 'open');
    expect(new Set(open.map((d) => d.assessment.decision))).toEqual(new Set(DECISIONS));
    const evidence = pulls.flatMap((p) => p.evidence);
    expect(new Set(evidence.map((e) => e.status))).toEqual(new Set(EVIDENCE_STATUSES));
    expect(new Set(evidence.map((e) => e.category))).toEqual(new Set(EVIDENCE_CATEGORIES));
    expect(new Set(state.releases.map((r) => r.outcome))).toEqual(new Set(RELEASE_OUTCOMES));
    expect(new Set(pulls.map((p) => p.githubState))).toEqual(new Set(['open', 'merged', 'closed']));
  });

  it('holds valid evidence about nodes that exist', () => {
    for (const pull of pulls) {
      const name = `${pull.repoKey}#${pull.number}`;
      const nodes = new Set(state.graphs[pull.projectId]!.graph.nodes.map((n) => n.id));
      const keys = new Set(pull.evidence.map((e) => e.key));
      expect(keys.size, name).toBe(pull.evidence.length);
      const fixes = pull.fix?.results ?? [];
      for (const e of [...pull.evidence, ...fixes]) {
        expect(evidenceDraftSchema.safeParse(e).success, `${name} ${e.key}`).toBe(true);
        for (const id of e.relatedNodeIds) expect(nodes.has(id), `${name} ${id}`).toBe(true);
        // The map and the impact list read the state of a changed file from here.
        const { file } = e.details as { file?: string };
        const migration = nodeId.migration(pull.repoKey, file ?? '');
        if (e.category === 'database_migration' && nodes.has(migration))
          expect(e.relatedNodeIds, `${name} ${e.key}`).toContain(migration);
        // A check that did not run has no duration to show.
        if (e.status === 'not_run') expect(e.durationMs, `${name} ${e.key}`).toBeUndefined();
      }
      for (const fix of fixes) expect(keys.has(fix.key), `${name} ${fix.key}`).toBe(true);
    }
  });

  it('reaches the consumers of a change through the graph', () => {
    const rename = state.pulls[CANONICAL_PULL_REQUEST_ID]!;
    const page = rename.impact.impacted.find((n) => n.nodeId.endsWith('/CustomerPage.tsx'))!;
    expect(page.path).toHaveLength(page.distance + 1);
    expect(page.via).toHaveLength(page.distance);
    expect(rename.impact.affectedComponents).toEqual([
      'component:acme/customer-api:api',
      'component:acme/customer-web:web',
    ]);
    const subgraph = impactSubgraph(state.graphs[rename.projectId]!.graph, rename.impact);
    expect(subgraph.nodes.some((n) => n.label === 'SignInPage.tsx')).toBe(false);
    expect(subgraph.edges.length).toBeGreaterThan(5);
  });

  it('keeps every date in the past, in order, over more than 60 days', () => {
    const text = JSON.stringify({ ...state, apiKeys: [], audit });
    const dates = (text.match(/\d{4}-\d\d-\d\dT[\d:.]+Z/g) ?? []).map((d) => Date.parse(d));
    expect(Math.max(...dates)).toBeLessThanOrEqual(ANCHOR);
    expect(Math.min(...pulls.map((p) => Date.parse(p.openedAt)))).toBeLessThan(ANCHOR - 60 * DAY);
    for (const p of pulls) {
      const name = `${p.repoKey}#${p.number}`;
      expect(p.openedAt < p.assessedAt, name).toBe(true);
      if (p.mergedAt) expect(p.assessedAt < p.mergedAt, name).toBe(true);
      for (const a of p.approvals) expect(a.createdAt > p.openedAt, name).toBe(true);
    }
  });

  it('never merges a pull request that was not approved under the rules', () => {
    for (const release of state.releases) {
      const dto = toRelease(state, release);
      expect(dto.approvedForRelease, `${dto.repoFullName}#${dto.prNumber}`).toBe(true);
    }
  });

  it('uses only fictional people on example.com and links to nothing real', () => {
    for (const m of state.members) expect(m.email).toMatch(/@example\.com$/);
    for (const w of state.webhooks) expect(new URL(w.url).hostname).toMatch(/example\.com$/);
    expect(state.repositories.every((r) => r.htmlUrl === null)).toBe(true);
  });

  it('derives an audit history with known actions and targets', () => {
    expect(audit.length).toBeGreaterThan(150);
    for (const e of audit) {
      expect(AUDIT_ACTIONS).toContain(e.action);
      expect(AUDIT_TARGET_TYPES).toContain(e.target.type);
    }
  });
});

describe('explanations', () => {
  it('are rule-based, report no model or usage, and cite existing evidence only', () => {
    for (const { pull, evidence, assessment } of derived) {
      const ai = explain(pull, evidence, assessment);
      const known = new Set(evidence.map((e) => e.evidenceId));
      expect(ai).toMatchObject({ source: 'deterministic', model: null, usage: null });
      expect(ai.decisionAtGeneration).toBe(assessment.decision);
      for (const f of ai.findings) expect(f.evidenceIds.length).toBeGreaterThan(0);
      for (const id of JSON.stringify(ai).match(/E-\d{3}/g) ?? []) {
        expect(known.has(id), id).toBe(true);
      }
    }
  });
});

describe('plans', () => {
  it('list every check, and only impacted parts as unvalidated', () => {
    for (const { pull } of derived) {
      const plan = planOf(pull);
      expect(plan.checks).toHaveLength(pull.evidence.length);
      const impacted = new Set(pull.impact.impacted.map((n) => n.nodeId));
      for (const id of plan.unvalidatedNodeIds) expect(impacted.has(id)).toBe(true);
    }
  });
});

describe('analytics', () => {
  const overview = buildAnalytics(state, { days: 90 }, ANCHOR);

  it('adds up', () => {
    const { totals, decisionTrend, riskDistribution, impactCoverage, riskCalibration } = overview;
    const decided = totals.ready + totals.readyWithWarnings + totals.blocked + totals.incomplete;
    const perDay = decisionTrend.map(
      (d) => d.READY + d.READY_WITH_WARNINGS + d.BLOCKED + d.INCOMPLETE,
    );
    expect(totals.pullRequests).toBe(pulls.length);
    expect(decided).toBe(pulls.length);
    expect(new Set(decisionTrend.map((d) => d.date)).size).toBe(90);
    expect(sum(perDay)).toBe(pulls.length);
    expect(sum(riskDistribution.map((r) => r.count))).toBe(pulls.length);
    expect(sum(impactCoverage.histogram.map((b) => b.count))).toBe(pulls.length);
    expect(sum(riskCalibration.map((r) => r.releases))).toBe(totals.releases);
  });

  it('reports no model usage, because no model is connected', () => {
    expect(overview.aiUsage).toMatchObject({
      grok: 0,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      avgLatencyMs: null,
    });
  });

  it('narrows with the window and the project', () => {
    const week = buildAnalytics(state, { days: 7 }, ANCHOR);
    expect(week.totals.pullRequests).toBeLessThan(overview.totals.pullRequests);
    const perProject = state.projects.map(
      (p) => buildAnalytics(state, { days: 90, projectId: p.id }, ANCHOR).totals.pullRequests,
    );
    expect(sum(perProject)).toBe(overview.totals.pullRequests);
  });
});
