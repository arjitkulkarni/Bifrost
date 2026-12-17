import type { Types } from 'mongoose';
import type { Decision, EvidenceCategory, EvidenceStatus, RiskBand } from '@bifrost/shared';
import {
  AiAnalysis,
  Approval,
  ChangeAnalysis,
  Component,
  EvidenceRecord,
  PullRequest,
  Release,
  RiskAssessment,
  type IComponent,
  type IPullRequest,
} from '../../db/models';
import { WORKING_STATES } from '../pullRequests/current';

/**
 * The counting for the analytics page. Everything is grouped in the database, and no query runs
 * once per pull request.
 */

export interface Scope {
  organizationId: Types.ObjectId;
  projectId?: Types.ObjectId;
}
export interface Window {
  from: Date;
  to: Date;
}

const within = ({ from, to }: Window) => ({ $gte: from, $lte: to });
const countIf = (condition: unknown) => ({ $sum: { $cond: [condition, 1, 0] } });

/** A pull request belongs to the window when its latest decision was made in it. */
const decidedIn = (scope: Scope, window: Window) => ({
  ...scope,
  'latest.decidedAt': within(window),
});

export interface DecidedCounts {
  pullRequests: number;
  analysed: number;
  averageCoverage: number | null;
  byDay: Array<{ _id: { day: string; decision: Decision | null }; count: number }>;
  byBand: Array<{ _id: RiskBand | null; count: number }>;
  /** Lower bound of the bucket → pull requests. Those without a coverage are in none. */
  byCoverage: Array<{ _id: number | string; count: number }>;
}

export const COVERAGE_BOUNDS = [0, 25, 50, 75, 100, 101];

export async function countDecided(scope: Scope, window: Window): Promise<DecidedCounts> {
  const [row] = await PullRequest.aggregate<{
    totals: Array<Pick<DecidedCounts, 'pullRequests' | 'analysed' | 'averageCoverage'>>;
    byDay: DecidedCounts['byDay'];
    byBand: DecidedCounts['byBand'];
    byCoverage: DecidedCounts['byCoverage'];
  }>([
    { $match: decidedIn(scope, window) },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              pullRequests: { $sum: 1 },
              analysed: countIf({ $not: [{ $in: ['$pipelineState', [...WORKING_STATES]] }] }),
              averageCoverage: { $avg: '$latest.impactCoveragePercent' },
            },
          },
        ],
        byDay: [
          {
            $group: {
              _id: {
                day: {
                  $dateToString: {
                    format: '%Y-%m-%d',
                    date: '$latest.decidedAt',
                    timezone: 'UTC',
                  },
                },
                decision: '$latest.decision',
              },
              count: { $sum: 1 },
            },
          },
        ],
        byBand: [{ $group: { _id: '$latest.riskBand', count: { $sum: 1 } } }],
        byCoverage: [
          { $match: { 'latest.impactCoveragePercent': { $type: 'number' } } },
          {
            $bucket: {
              groupBy: '$latest.impactCoveragePercent',
              boundaries: COVERAGE_BOUNDS,
              default: 'other',
              output: { count: { $sum: 1 } },
            },
          },
        ],
      },
    },
  ]);
  return {
    pullRequests: row?.totals[0]?.pullRequests ?? 0,
    analysed: row?.totals[0]?.analysed ?? 0,
    averageCoverage: row?.totals[0]?.averageCoverage ?? null,
    byDay: row?.byDay ?? [],
    byBand: row?.byBand ?? [],
    byCoverage: row?.byCoverage ?? [],
  };
}

export type DecidedPull = Pick<IPullRequest, '_id' | 'openedAt'> & {
  latest: Pick<IPullRequest['latest'], 'validationRunId' | 'analysisId'>;
};

/** The same pull requests, most recently decided first, with the ids of what belongs to them. */
export const listDecided = (scope: Scope, window: Window): Promise<DecidedPull[]> =>
  PullRequest.find(decidedIn(scope, window))
    .select('openedAt latest.validationRunId latest.analysisId')
    .sort({ 'latest.decidedAt': -1, _id: -1 })
    .lean<DecidedPull[]>()
    .exec();

export interface AssessedPull {
  _id: Types.ObjectId;
  firstDecisionAt: Date;
  runIds: Types.ObjectId[];
}

export const listAssessed = (
  { organizationId }: Scope,
  pullRequestIds: Types.ObjectId[],
): Promise<AssessedPull[]> =>
  RiskAssessment.aggregate<AssessedPull>([
    { $match: { organizationId, pullRequestId: { $in: pullRequestIds } } },
    {
      $group: {
        _id: '$pullRequestId',
        firstDecisionAt: { $min: '$createdAt' },
        runIds: { $addToSet: '$validationRunId' },
      },
    },
  ]).exec();

/** Pull requests with a failed contract check in any of these runs, also when a later commit fixed it. */
export async function countContractBreaks(
  { organizationId }: Scope,
  assessed: readonly AssessedPull[],
): Promise<number> {
  const rows = await EvidenceRecord.aggregate<{ _id: Types.ObjectId }>([
    {
      $match: {
        organizationId,
        validationRunId: { $in: assessed.flatMap((pull) => pull.runIds) },
        category: 'api_contract',
        status: 'failed',
      },
    },
    { $group: { _id: '$pullRequestId' } },
  ]);
  return rows.length;
}

export interface EvidenceCount {
  _id: { category: EvidenceCategory; status: EvidenceStatus };
  count: number;
}

export const countEvidence = (
  { organizationId }: Scope,
  runIds: Types.ObjectId[],
): Promise<EvidenceCount[]> =>
  EvidenceRecord.aggregate<EvidenceCount>([
    { $match: { organizationId, validationRunId: { $in: runIds } } },
    { $group: { _id: { category: '$category', status: '$status' }, count: { $sum: 1 } } },
  ]).exec();

export const countApprovals = (
  { organizationId }: Scope,
  pullRequestIds: Types.ObjectId[],
): Promise<number> =>
  Approval.countDocuments({
    organizationId,
    pullRequestId: { $in: pullRequestIds },
    action: { $in: ['approve', 'override_approve'] },
  }).exec();

export interface AffectedComponent {
  nodeId: string;
  name: string | null;
  count: number;
}

/** In how many of the analyses a component was affected, with its name as long as it exists. */
export async function listTopComponents(
  scope: Scope,
  analysisIds: Types.ObjectId[],
  limit: number,
): Promise<AffectedComponent[]> {
  const rows = await ChangeAnalysis.aggregate<{
    _id: string;
    count: number;
    projects: Types.ObjectId[];
  }>([
    { $match: { organizationId: scope.organizationId, _id: { $in: analysisIds } } },
    { $project: { nodeId: '$impact.affectedComponents', projectId: 1 } },
    { $unwind: '$nodeId' },
    {
      $group: { _id: '$nodeId', count: { $sum: 1 }, projects: { $addToSet: '$projectId' } },
    },
    { $sort: { count: -1, _id: 1 } },
    { $limit: limit },
  ]);
  const components = await Component.find({
    organizationId: scope.organizationId,
    projectId: { $in: rows.flatMap((r) => r.projects) },
    nodeId: { $in: rows.map((r) => r._id) },
  })
    .select('nodeId name')
    .lean<Array<Pick<IComponent, 'nodeId' | 'name'>>>();
  const names = new Map(components.map((c) => [c.nodeId, c.name]));
  return rows.map((r) => ({ nodeId: r._id, name: names.get(r._id) ?? null, count: r.count }));
}

export interface ReleasesOfBand {
  _id: RiskBand | null;
  releases: number;
  withOutcome: number;
  incidents: number;
}

export const countReleases = (scope: Scope, window: Window): Promise<ReleasesOfBand[]> =>
  Release.aggregate<ReleasesOfBand>([
    { $match: { ...scope, mergedAt: within(window) } },
    {
      $group: {
        _id: '$riskBandAtMerge',
        releases: { $sum: 1 },
        withOutcome: countIf({ $ne: ['$outcome', 'pending'] }),
        incidents: countIf({ $in: ['$outcome', ['incident', 'rolled_back']] }),
      },
    },
  ]).exec();

export interface AiTotals {
  analyses: number;
  grok: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  avgLatencyMs: number | null;
}

export async function sumAiUsage(scope: Scope, window: Window): Promise<AiTotals | null> {
  const [totals] = await AiAnalysis.aggregate<AiTotals>([
    { $match: { ...scope, createdAt: within(window) } },
    {
      $group: {
        _id: null,
        analyses: { $sum: 1 },
        grok: countIf({ $eq: ['$source', 'grok'] }),
        // Explanations without a model call have no usage. Sums and averages skip those.
        inputTokens: { $sum: '$usage.inputTokens' },
        outputTokens: { $sum: '$usage.outputTokens' },
        estimatedCostUsd: { $sum: '$usage.estimatedCostUsd' },
        avgLatencyMs: { $avg: '$usage.latencyMs' },
      },
    },
  ]);
  return totals ?? null;
}
