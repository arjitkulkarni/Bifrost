import type { AnalyticsOverviewDTO, Decision, EvidenceCategory, RiskBand } from '@bifrost/shared';
import { componentLabel } from './ids';
import { derivePull, isContractBreak, toApprovals, toRelease } from './derive';
import type { WorkspaceState } from './types';

/** Aggregates over the pull requests decided, and the releases merged, inside the window. */

const DAY = 86_400_000;
const BANDS: RiskBand[] = ['low', 'moderate', 'high', 'critical'];
const CATEGORIES: EvidenceCategory[] = [
  'api_contract',
  'database_migration',
  'tests',
  'typecheck',
  'build',
  'environment',
  'preview',
  'integration',
  'security',
  'impact',
];
const BUCKETS: Array<[label: string, from: number, to: number]> = [
  ['0-24%', 0, 25],
  ['25-49%', 25, 50],
  ['50-74%', 50, 75],
  ['75-99%', 75, 100],
  ['100%', 100, 101],
];

const round1 = (n: number) => Math.round(n * 10) / 10;
const ratio = (part: number, whole: number) => (whole === 0 ? null : round1((100 * part) / whole));
const average = (values: readonly number[]) =>
  values.length === 0 ? null : round1(values.reduce((a, b) => a + b, 0) / values.length);

/** Calendar day in the viewer's time zone, as YYYY-MM-DD. */
function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function buildAnalytics(
  state: WorkspaceState,
  options: { projectId?: string | null; days: number },
  now: number,
): AnalyticsOverviewDTO {
  const days = Math.max(1, Math.min(365, Math.round(options.days)));
  const from = now - days * DAY;
  const inWindow = (at: string | null) =>
    at !== null && Date.parse(at) >= from && Date.parse(at) <= now;

  const rows = Object.values(state.pulls)
    .filter(
      (p) => (!options.projectId || p.projectId === options.projectId) && inWindow(p.assessedAt),
    )
    .map((pull) => ({ pull, ...derivePull(state, pull) }));
  const releases = state.releases
    .map((r) => toRelease(state, r))
    .filter(
      (r) => (!options.projectId || r.projectId === options.projectId) && inWindow(r.mergedAt),
    );
  const evidence = rows.flatMap((r) => r.evidence);
  const countDecision = (d: Decision) => rows.filter((r) => r.assessment.decision === d).length;

  const trend = new Map<string, { date: string } & Record<Decision, number>>();
  // Stepping through local calendar dates keeps days apart across a clock change.
  const start = new Date(from);
  for (let i = 1; i <= days; i++) {
    const date = dayKey(
      new Date(start.getFullYear(), start.getMonth(), start.getDate() + i, 12).getTime(),
    );
    trend.set(date, { date, READY: 0, READY_WITH_WARNINGS: 0, BLOCKED: 0, INCOMPLETE: 0 });
  }
  const firstDay = [...trend.values()][0]!;
  for (const r of rows)
    (trend.get(dayKey(Date.parse(r.pull.assessedAt))) ?? firstDay)[r.assessment.decision] += 1;

  const byCategory = CATEGORIES.map((category) => {
    const of = evidence.filter((e) => e.category === category);
    const n = (status: string) => of.filter((e) => e.status === status).length;
    const [passed, failed, warning] = [n('passed'), n('failed'), n('warning')];
    return {
      category,
      passed,
      failed,
      warning,
      missing: n('not_run') + n('unknown'),
      rate: ratio(passed, passed + failed + warning),
    };
  }).filter((c) => c.passed + c.failed + c.warning + c.missing > 0);
  const executed = byCategory.reduce((sum, c) => sum + c.passed + c.failed + c.warning, 0);

  const decisionMinutes = rows.map(
    ({ pull }) => (Date.parse(pull.decidedAt) - Date.parse(pull.openedAt)) / 60_000,
  );
  const coverage = rows
    .map((r) => r.assessment.impactCoverage.percent)
    .filter((p): p is number => p !== null);
  const affected = new Map<string, number>();
  for (const r of rows)
    for (const id of r.pull.impact.affectedComponents)
      affected.set(id, (affected.get(id) ?? 0) + 1);
  const names = new Map(state.components.map((c) => [c.nodeId, c.name]));

  return {
    range: { from: new Date(from).toISOString(), to: new Date(now).toISOString(), days },
    totals: {
      pullRequests: rows.length,
      analysed: rows.filter((r) => r.pull.arrived === null).length,
      ready: countDecision('READY'),
      readyWithWarnings: countDecision('READY_WITH_WARNINGS'),
      blocked: countDecision('BLOCKED'),
      incomplete: countDecision('INCOMPLETE'),
      approvals: rows.reduce(
        (sum, r) =>
          sum +
          toApprovals(r.pull).filter(
            (a) => a.action === 'approve' || a.action === 'override_approve',
          ).length,
        0,
      ),
      releases: releases.length,
      contractBreaksCaught: rows.filter(
        (r) => r.pull.contractBreakCaught || r.evidence.some(isContractBreak),
      ).length,
      evidenceRecords: evidence.length,
    },
    decisionTrend: [...trend.values()],
    validation: {
      successRate: ratio(
        byCategory.reduce((sum, c) => sum + c.passed, 0),
        executed,
      ),
      byCategory,
    },
    meanTimeToDecisionMinutes: average(decisionMinutes),
    decisionMinutes,
    impactCoverage: {
      average: average(coverage),
      histogram: BUCKETS.map(([bucket, min, max]) => ({
        bucket,
        count: coverage.filter((p) => p >= min && p < max).length,
      })),
    },
    riskDistribution: BANDS.map((band) => ({
      band,
      count: rows.filter((r) => r.assessment.band === band).length,
    })),
    riskCalibration: BANDS.map((band) => {
      const of = releases.filter((r) => r.riskBandAtMerge === band);
      const withOutcome = of.filter((r) => r.outcome !== 'pending').length;
      const incidents = of.filter(
        (r) => r.outcome === 'incident' || r.outcome === 'rolled_back',
      ).length;
      return {
        band,
        releases: of.length,
        withOutcome,
        incidents,
        incidentRate: ratio(incidents, withOutcome),
      };
    }),
    topAffectedComponents: [...affected]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([nodeId, count]) => ({
        nodeId,
        name: names.get(nodeId) ?? componentLabel(nodeId),
        count,
      })),
    // Explanations in the sample are written by fixed rules, so there is no model usage to report.
    aiUsage: {
      analyses: rows.length,
      grok: 0,
      deterministic: rows.length,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      avgLatencyMs: null,
    },
  };
}
