import type { Types } from 'mongoose';
import {
  AuditLog,
  ChangeAnalysis,
  RiskAssessment,
  ValidationRun,
  type IPullRequest,
} from '../../db/models';
import type { RunForReport } from './mappers';
import {
  TIMELINE_ACTIONS,
  type AnalysisForTimeline,
  type AssessmentForTimeline,
  type LogEntry,
} from './timeline';

/** How far back the lists of a report reach. */
export const HISTORY_LIMIT = 200;

export interface History {
  /** Each list newest first. */
  runs: RunForReport[];
  assessments: AssessmentForTimeline[];
  analyses: Array<AnalysisForTimeline & { _id: Types.ObjectId }>;
  log: LogEntry[];
  /** There was more than the limit, which a reader has to be told. */
  wasCut: boolean;
}

/** Everything that was ever recorded for a pull request, without the parts only one run needs. */
export async function loadHistory(
  pullRequest: Pick<IPullRequest, '_id' | 'organizationId'>,
): Promise<History> {
  const { organizationId, _id: pullRequestId } = pullRequest;
  const owned = { organizationId, pullRequestId };
  const limit = HISTORY_LIMIT + 1;
  const [runs, assessments, analyses, log] = await Promise.all([
    ValidationRun.find(owned)
      .select('-runnerChecks -runnerRequest')
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean<RunForReport[]>(),
    RiskAssessment.find(owned)
      .select('validationRunId headSha decision score policy createdAt')
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean<AssessmentForTimeline[]>(),
    // Analyses are large, and here it only matters how much there was.
    ChangeAnalysis.aggregate<History['analyses'][number]>([
      { $match: owned },
      { $sort: { createdAt: -1 } },
      { $limit: limit },
      {
        $project: {
          headSha: 1,
          createdAt: 1,
          changedFiles: { $size: { $ifNull: ['$changes', []] } },
          affectedComponents: { $size: { $ifNull: ['$impact.affectedComponents', []] } },
        },
      },
    ]),
    AuditLog.find({
      organizationId,
      'target.type': 'pull_request',
      'target.id': String(pullRequestId),
      action: { $in: TIMELINE_ACTIONS },
    })
      .select('action actor metadata createdAt')
      .sort({ seq: -1 })
      .limit(limit)
      .lean<LogEntry[]>(),
  ]);
  return {
    runs: runs.slice(0, HISTORY_LIMIT),
    assessments: assessments.slice(0, HISTORY_LIMIT),
    analyses: analyses.slice(0, HISTORY_LIMIT),
    log: log.slice(0, HISTORY_LIMIT),
    wasCut: [runs, assessments, analyses, log].some((rows) => rows.length > HISTORY_LIMIT),
  };
}
