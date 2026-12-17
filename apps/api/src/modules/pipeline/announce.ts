import type { OutboundEventType } from '@bifrost/shared';
import { providers } from '../../context';
import {
  AuditLog,
  type IPullRequest,
  type IRiskAssessment,
  type IValidationRun,
} from '../../db/models';
import { RetryLater, type JobContext } from '../../jobs/types';
import { recordAudit } from '../audit/service';
import { emitEvent } from '../automations/emitter';
import { reportUrl } from '../pullRequests/links';
import { SYSTEM } from './heads';
import type { RunFacts } from './riskInput';
import { queueExplanation, queuePublication } from './steps';

/**
 * Tells everyone about a new decision, exactly once.
 *
 * The audit entry is written last and shows that everything before it has been done. Whoever wrote
 * the assessment announces it. Another execution that finds it without this entry first gives the
 * writer time to finish, and then does it all again for a process that died. Events and
 * explanations know the assessment they belong to, so whoever has them already gets nothing new.
 */

export interface Decided {
  pullRequest: IPullRequest;
  run: IValidationRun;
  assessment: IRiskAssessment;
  previous: IRiskAssessment | null;
  facts: RunFacts;
  isNew: boolean;
}

/** Far longer than an announcement takes. */
const TIME_TO_ANNOUNCE_MS = 30_000;
const MAX_REASONS = 5;

export async function announceDecision(decided: Decided, ctx: JobContext): Promise<void> {
  const { pullRequest, run, assessment, isNew } = decided;
  const { organizationId, projectId } = run;
  if (!isNew) {
    if (await isAnnounced(assessment)) return;
    const age = providers().now().getTime() - assessment.createdAt.getTime();
    if (age < TIME_TO_ANNOUNCE_MS) {
      throw new RetryLater(TIME_TO_ANNOUNCE_MS - age, 'the decision is being announced');
    }
  }
  const data = eventData(decided);
  const emit = (type: OutboundEventType, extra: Record<string, unknown> = {}) =>
    emitEvent(organizationId, type, { ...data, ...extra }, projectId);
  await emit('readiness.decided');
  if (assessment.decision === 'BLOCKED') await emit('pull_request.blocked');
  const failedChecks = newFailures(decided);
  if (failedChecks) await emit('validation.failed', failedChecks);

  await queueExplanation(assessment._id, organizationId);
  await queuePublication(pullRequest, `decided:${String(assessment._id)}:${ctx.jobId}`);
  await recordAudit({
    organizationId,
    action: 'decision.recorded',
    actor: SYSTEM,
    target: { type: 'pull_request', id: String(pullRequest._id) },
    metadata: {
      repository: pullRequest.repoFullName,
      number: pullRequest.number,
      headSha: run.headSha,
      decision: assessment.decision,
      score: assessment.score,
      assessmentId: String(assessment._id),
    },
    // Two executions can both find it not yet recorded; only one of them records it.
    dedupeKey: `decision.recorded:${String(assessment._id)}`,
  });
}

const isAnnounced = async ({ _id, organizationId, pullRequestId }: IRiskAssessment) =>
  (await AuditLog.exists({
    organizationId,
    action: 'decision.recorded',
    'target.type': 'pull_request',
    'target.id': String(pullRequestId),
    'metadata.assessmentId': String(_id),
  })) !== null;

/** Ids, numbers and the sentences of the decision. Never code, output or credentials. */
function eventData({ pullRequest, run, assessment, previous, facts }: Decided) {
  return {
    pullRequestId: String(pullRequest._id),
    repository: pullRequest.repoFullName,
    number: pullRequest.number,
    title: pullRequest.title,
    headSha: run.headSha,
    decision: assessment.decision,
    previousDecision: previous?.decision ?? null,
    score: assessment.score,
    band: assessment.band,
    reasons: assessment.decisionReasons.slice(0, MAX_REASONS),
    impactCoveragePercent: assessment.impactCoverage.percent,
    affectedComponents: facts.impact.affectedComponents.length,
    assessmentId: String(assessment._id),
    url: reportUrl(pullRequest._id),
  };
}

/**
 * Failed checks and runs that nobody has been told about. The runner is done before the first
 * assessment, so its failures belong to that one. A preview can be checked later and again.
 */
function newFailures({ run, previous, facts }: Decided): Record<string, unknown> | null {
  const isFirst = previous === null;
  const isNews = ({ executor, finishedAt }: RunFacts['evidence'][number]) =>
    isFirst ||
    (executor === 'preview' &&
      finishedAt !== null &&
      new Date(finishedAt).getTime() >= previous.createdAt.getTime());
  const failed = facts.evidence.filter(
    (row) =>
      row.status === 'failed' &&
      (row.executor === 'runner' || row.executor === 'preview') &&
      isNews(row),
  );
  const runFailed = isFirst && (run.status === 'failed' || run.status === 'timed_out');
  if (failed.length === 0 && !runFailed) return null;
  return {
    runStatus: run.status,
    error: runFailed ? run.error : null,
    failedChecks: failed.map((row) => ({ evidenceId: row.evidenceId, key: row.key })),
  };
}
