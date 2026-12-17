import type { Types } from 'mongoose';
import type { z } from 'zod';
import {
  EVIDENCE_CATEGORIES,
  RISK_BANDS,
  type AnalyticsOverviewDTO,
  type Decision,
  type EvidenceCategory,
  type EvidenceStatus,
  type analyticsQuerySchema,
} from '@bifrost/shared';
import { providers } from '../../context';
import { projectFilter } from '../pullRequests/listing';
import {
  COVERAGE_BOUNDS,
  countApprovals,
  countContractBreaks,
  countDecided,
  countEvidence,
  countReleases,
  listAssessed,
  listDecided,
  listTopComponents,
  sumAiUsage,
  type DecidedCounts,
  type EvidenceCount,
} from './queries';

/**
 * Numbers about the pull requests decided, and the releases merged, inside a window that ends now.
 * Days are UTC days. Where there is nothing to calculate from the answer is null and not 0, because
 * "no incidents" and "no releases" are different statements.
 */

const DAY = 86_400_000;
const MINUTE = 60_000;
const TOP_COMPONENTS = 8;
const DECISION_TIMES = 1_000;
const COVERAGE_LABELS = ['0-24%', '25-49%', '50-74%', '75-99%', '100%'];

const round1 = (n: number): number => Math.round(n * 10) / 10;
const percent = (part: number, whole: number): number | null =>
  whole === 0 ? null : round1((100 * part) / whole);
const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

export async function loadOverview(
  organizationId: Types.ObjectId,
  query: z.output<typeof analyticsQuerySchema>,
): Promise<AnalyticsOverviewDTO> {
  const scope = { organizationId, ...(await projectFilter(organizationId, query.projectId)) };
  const to = providers().now();
  const window = { from: new Date(to.getTime() - query.days * DAY), to };

  const [decided, pulls, releases, ai] = await Promise.all([
    countDecided(scope, window),
    listDecided(scope, window),
    countReleases(scope, window),
    sumAiUsage(scope, window),
  ]);
  const pullIds = pulls.map((pull) => pull._id);
  const [assessed, evidence, approvals, components] = await Promise.all([
    listAssessed(scope, pullIds),
    countEvidence(scope, present(pulls.map((pull) => pull.latest.validationRunId))),
    countApprovals(scope, pullIds),
    listTopComponents(scope, present(pulls.map((pull) => pull.latest.analysisId)), TOP_COMPONENTS),
  ]);
  const contractBreaksCaught = await countContractBreaks(scope, assessed);

  const decisions = (decision: Decision): number =>
    sum(decided.byDay.filter((g) => g._id.decision === decision).map((g) => g.count));
  const firstDecision = new Map(assessed.map((a) => [String(a._id), a.firstDecisionAt.getTime()]));
  // A pull request whose assessments were deleted after the retention period has no known time.
  const minutes = pulls.flatMap((pull) => {
    const at = firstDecision.get(String(pull._id));
    return at === undefined ? [] : [Math.max(0, at - pull.openedAt.getTime()) / MINUTE];
  });

  return {
    range: { from: window.from.toISOString(), to: to.toISOString(), days: query.days },
    totals: {
      pullRequests: decided.pullRequests,
      analysed: decided.analysed,
      ready: decisions('READY'),
      readyWithWarnings: decisions('READY_WITH_WARNINGS'),
      blocked: decisions('BLOCKED'),
      incomplete: decisions('INCOMPLETE'),
      approvals,
      releases: sum(releases.map((r) => r.releases)),
      contractBreaksCaught,
      evidenceRecords: sum(evidence.map((g) => g.count)),
    },
    decisionTrend: decisionTrend(window.from, query.days, decided.byDay),
    validation: validationRates(evidence),
    meanTimeToDecisionMinutes: minutes.length === 0 ? null : round1(sum(minutes) / minutes.length),
    decisionMinutes: minutes.slice(0, DECISION_TIMES).map(round1),
    impactCoverage: {
      average: decided.averageCoverage === null ? null : round1(decided.averageCoverage),
      histogram: COVERAGE_LABELS.map((bucket, i) => ({
        bucket,
        count: decided.byCoverage.find((g) => g._id === COVERAGE_BOUNDS[i])?.count ?? 0,
      })),
    },
    riskDistribution: RISK_BANDS.map((band) => ({
      band,
      count: decided.byBand.find((g) => g._id === band)?.count ?? 0,
    })),
    riskCalibration: RISK_BANDS.map((band) => {
      const of = releases.find((r) => r._id === band);
      const [withOutcome, incidents] = [of?.withOutcome ?? 0, of?.incidents ?? 0];
      return {
        band,
        releases: of?.releases ?? 0,
        withOutcome,
        incidents,
        incidentRate: percent(incidents, withOutcome),
      };
    }),
    topAffectedComponents: components.map(({ nodeId, name, count }) => ({
      nodeId,
      name: name ?? componentLabel(nodeId),
      count,
    })),
    aiUsage: {
      analyses: ai?.analyses ?? 0,
      grok: ai?.grok ?? 0,
      deterministic: (ai?.analyses ?? 0) - (ai?.grok ?? 0),
      inputTokens: ai?.inputTokens ?? 0,
      outputTokens: ai?.outputTokens ?? 0,
      // Adding many small amounts leaves digits behind that nobody was charged for.
      estimatedCostUsd: Math.round((ai?.estimatedCostUsd ?? 0) * 1e6) / 1e6,
      avgLatencyMs: typeof ai?.avgLatencyMs === 'number' ? Math.round(ai.avgLatencyMs) : null,
    },
  };
}

const present = (ids: ReadonlyArray<Types.ObjectId | null>): Types.ObjectId[] =>
  ids.filter((id) => id !== null && id !== undefined);

/**
 * One entry per day, the last one today. The window starts at this time of day, so it also reaches
 * into the day before the first entry. What was decided there is added to the first entry, so that
 * the trend adds up to the totals.
 */
function decisionTrend(
  from: Date,
  days: number,
  groups: DecidedCounts['byDay'],
): AnalyticsOverviewDTO['decisionTrend'] {
  const start = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  const trend = Array.from({ length: days }, (_, i) => ({
    date: new Date(start + (i + 1) * DAY).toISOString().slice(0, 10),
    READY: 0,
    READY_WITH_WARNINGS: 0,
    BLOCKED: 0,
    INCOMPLETE: 0,
  }));
  const byDate = new Map(trend.map((entry) => [entry.date, entry]));
  for (const { _id, count } of groups) {
    const entry = byDate.get(_id.day) ?? trend[0];
    if (entry && _id.decision) entry[_id.decision] += count;
  }
  return trend;
}

/** Skipped checks had nothing to prove, so they count neither for nor against the rate. */
function validationRates(evidence: readonly EvidenceCount[]): AnalyticsOverviewDTO['validation'] {
  const count = (category: EvidenceCategory, ...statuses: EvidenceStatus[]): number =>
    sum(
      evidence
        .filter((g) => g._id.category === category && statuses.includes(g._id.status))
        .map((g) => g.count),
    );
  const byCategory = EVIDENCE_CATEGORIES.map((category) => {
    const passed = count(category, 'passed');
    const failed = count(category, 'failed');
    const warning = count(category, 'warning');
    return {
      category,
      passed,
      failed,
      warning,
      missing: count(category, 'not_run', 'unknown'),
      rate: percent(passed, passed + failed + warning),
    };
  }).filter((c) => c.passed + c.failed + c.warning + c.missing > 0);
  return {
    successRate: percent(
      sum(byCategory.map((c) => c.passed)),
      sum(byCategory.map((c) => c.passed + c.failed + c.warning)),
    ),
    byCategory,
  };
}

/** "customer-web/web" for `component:acme/customer-web:web`, when the component no longer exists. */
function componentLabel(nodeId: string): string {
  const [, repoKey = '', ...key] = nodeId.split(':');
  return `${repoKey.split('/').pop()}/${key.join(':')}`;
}
