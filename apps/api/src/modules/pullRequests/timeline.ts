import { canonicalJson, type ApprovalAction, type TimelineEventDTO } from '@bifrost/shared';
import type {
  IApproval,
  IAuditLog,
  IPullRequest,
  IRelease,
  IRiskAssessment,
} from '../../db/models';
import { shortSha } from './links';
import type { RunForReport } from './mappers';

/**
 * What happened to a pull request, oldest first. Nothing is stored for it: every event is read off
 * a record that exists anyway, so the timeline cannot tell a different story than the report.
 */

export interface AnalysisForTimeline {
  headSha: string;
  createdAt: Date;
  changedFiles: number;
  affectedComponents: number;
}
export type AssessmentForTimeline = Pick<
  IRiskAssessment,
  '_id' | 'validationRunId' | 'headSha' | 'decision' | 'score' | 'policy' | 'createdAt'
>;
export type LogEntry = Pick<IAuditLog, 'action' | 'actor' | 'metadata' | 'createdAt'>;

/** Audit entries that tell something the other records do not: pushes, failures and who closed it. */
export const TIMELINE_ACTIONS = [
  'pull_request.synchronized',
  'pipeline.failed',
  'pull_request.closed',
];

/** Every list oldest first, so that events with the same time keep the order they happened in. */
export interface TimelineFacts {
  pullRequest: IPullRequest;
  log: readonly LogEntry[];
  analyses: readonly AnalysisForTimeline[];
  runs: readonly RunForReport[];
  assessments: readonly AssessmentForTimeline[];
  approvals: readonly IApproval[];
  release: Pick<
    IRelease,
    'outcome' | 'outcomeNote' | 'outcomeRecordedAt' | 'outcomeRecordedBy'
  > | null;
}

const MAX_DETAIL = 500;

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

function event(
  at: Date,
  type: string,
  title: string,
  more: { detail?: unknown; actor?: string | null } = {},
): TimelineEventDTO {
  const detail = typeof more.detail === 'string' ? more.detail.trim() : '';
  return {
    at: at.toISOString(),
    type,
    title,
    ...(detail
      ? { detail: detail.length > MAX_DETAIL ? `${detail.slice(0, MAX_DETAIL - 1)}…` : detail }
      : {}),
    ...(more.actor ? { actor: more.actor } : {}),
  };
}

/** GitHub's webhook has the name "github", which does not tell who it was. */
const person = (entry: LogEntry | undefined): string | null =>
  entry?.actor.type === 'user' || entry?.actor.type === 'api_key' ? entry.actor.name : null;

export function buildTimeline(facts: TimelineFacts): TimelineEventDTO[] {
  const { pullRequest, log, runs } = facts;
  const events = [
    event(pullRequest.openedAt, 'opened', `Opened #${pullRequest.number}`, {
      detail: `${pullRequest.headBranch} into ${pullRequest.baseBranch}`,
      actor: pullRequest.author,
    }),
    ...log
      .filter((entry) => entry.action === 'pull_request.synchronized')
      .map((entry) =>
        event(
          entry.createdAt,
          'commit',
          `New commit ${shortSha(String(entry.metadata.headSha ?? ''))}`.trim(),
          { detail: entry.metadata.message, actor: person(entry) },
        ),
      ),
    ...facts.analyses.map((analysis) =>
      event(analysis.createdAt, 'analysis', 'Change analysed', {
        detail: `${plural(analysis.changedFiles, 'changed file')} in ${shortSha(analysis.headSha)}, ${plural(analysis.affectedComponents, 'affected component')}`,
      }),
    ),
    ...runs.flatMap(runEvents),
    ...failureEvents(log, runs),
    ...decisionEvents(facts.assessments),
    ...facts.approvals.map((approval) =>
      event(approval.createdAt, 'approval', ACTION_TITLES[approval.action], {
        detail: approval.comment,
        actor: approval.userName,
      }),
    ),
    ...closingEvents(pullRequest, log),
    ...outcomeEvents(facts.release),
  ];
  // The sort is stable, so events with the same time stay in the causal order of the list above.
  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const ACTION_TITLES: Record<ApprovalAction, string> = {
  approve: 'Approved',
  request_changes: 'Changes requested',
  block: 'Blocked by a reviewer',
  override_approve: 'Approved by override',
};

const RUN_ENDS: Partial<Record<RunForReport['status'], [type: string, title: string]>> = {
  completed: ['validation_finished', 'Validation finished'],
  failed: ['validation_failed', 'Validation failed'],
  timed_out: ['validation_failed', 'Validation timed out'],
  cancelled: ['validation_cancelled', 'Validation cancelled'],
};

function runEvents(run: RunForReport): TimelineEventDTO[] {
  const started = event(
    run.startedAt ?? run.createdAt,
    'validation_started',
    'Validation started',
    { detail: `${plural(run.checksPlanned, 'check')} for ${shortSha(run.headSha)}` },
  );
  const end = RUN_ENDS[run.status];
  if (!end) return [started];
  const counted = `${run.checksCompleted} of ${run.checksPlanned} checks gave a result`;
  return [
    started,
    event(run.finishedAt ?? run.updatedAt, ...end, {
      detail: run.error ? `${counted}. ${run.error}` : counted,
    }),
  ];
}

/** A job that was given up. When it belongs to a run, the end of that run already tells the reason. */
function failureEvents(
  log: readonly LogEntry[],
  runs: readonly RunForReport[],
): TimelineEventDTO[] {
  const told = new Set(runs.map((run) => run.error).filter(Boolean));
  return log
    .filter((entry) => entry.action === 'pipeline.failed')
    .filter((entry) => !told.has(entry.metadata.reason as string))
    .map((entry) =>
      event(entry.createdAt, 'pipeline_failed', 'Analysis failed', {
        detail: entry.metadata.reason,
      }),
    );
}

/** The first assessment of a run is its decision. Later ones count when they changed something. */
function decisionEvents(assessments: readonly AssessmentForTimeline[]): TimelineEventDTO[] {
  const previous = new Map<string, AssessmentForTimeline>();
  return assessments.flatMap((next) => {
    const run = String(next.validationRunId);
    const before = previous.get(run);
    previous.set(run, next);
    if (!before) {
      return [
        event(next.createdAt, 'decision', `Decision: ${next.decision}`, {
          detail: `Risk score ${next.score}`,
        }),
      ];
    }
    if (before.decision === next.decision && before.score === next.score) return [];
    const samePolicy = canonicalJson(before.policy) === canonicalJson(next.policy);
    return [
      event(next.createdAt, 'reassessed', samePolicy ? 'Assessed again' : 'Risk policy changed', {
        detail:
          before.decision === next.decision
            ? `Still ${next.decision}, the score went from ${before.score} to ${next.score}`
            : `${before.decision} became ${next.decision} (score ${next.score})`,
      }),
    ];
  });
}

function closingEvents(pullRequest: IPullRequest, log: readonly LogEntry[]): TimelineEventDTO[] {
  const { githubState, mergedAt, closedAt, updatedAt } = pullRequest;
  const closings = log.filter((entry) => entry.action === 'pull_request.closed');
  // The row knows when the source closed it, the log only when that was noticed.
  const final = githubState === 'open' ? undefined : closings.pop();
  const reopenedLater = closings.map((entry) =>
    event(entry.createdAt, 'closed', 'Closed without merging', { actor: person(entry) }),
  );
  if (githubState === 'open') return reopenedLater;
  const at = mergedAt ?? closedAt ?? updatedAt;
  const actor = person(final);
  return [
    ...reopenedLater,
    githubState === 'merged'
      ? event(at, 'merged', `Merged into ${pullRequest.baseBranch}`, { actor })
      : event(at, 'closed', 'Closed without merging', { actor }),
  ];
}

function outcomeEvents(release: TimelineFacts['release']): TimelineEventDTO[] {
  if (!release?.outcomeRecordedAt) return [];
  return [
    event(
      release.outcomeRecordedAt,
      'outcome',
      `Release outcome: ${release.outcome.replace('_', ' ')}`,
      { detail: release.outcomeNote, actor: release.outcomeRecordedBy },
    ),
  ];
}
