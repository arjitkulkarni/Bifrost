import type { Types } from 'mongoose';
import { expect } from 'vitest';
import { MISSING_STATUSES, formatEvidenceId, type Decision } from '@bifrost/shared';
import {
  AuditLog,
  ChangeAnalysis,
  EvidenceRecord,
  Job,
  PullRequest,
  Release,
  RiskAssessment,
  ValidationRun,
  type IChangeAnalysis,
  type IEvidenceRecord,
  type IJob,
  type IPullRequest,
  type IRiskAssessment,
  type IValidationRun,
} from '../src/db/models';

/** Reads and counts what the pipeline has stored and sent. */

export const runsOf = (pull: Pick<IPullRequest, '_id'>): Promise<IValidationRun[]> =>
  ValidationRun.find({ pullRequestId: pull._id })
    .sort({ createdAt: 1, _id: 1 })
    .lean<IValidationRun[]>()
    .exec();

export const newestRun = async (pull: Pick<IPullRequest, '_id'>): Promise<IValidationRun> =>
  (await runsOf(pull)).at(-1)!;

export const analysisOf = async (
  run: Pick<IValidationRun, 'analysisId'>,
): Promise<IChangeAnalysis> =>
  (await ChangeAnalysis.findById(run.analysisId).lean<IChangeAnalysis>())!;

export const evidenceOf = (run: Pick<IValidationRun, '_id'>): Promise<IEvidenceRecord[]> =>
  EvidenceRecord.find({ validationRunId: run._id })
    .sort({ sequence: 1 })
    .lean<IEvidenceRecord[]>()
    .exec();

/** Evidence of the newest run by key. */
export async function evidenceByKey(
  pull: Pick<IPullRequest, '_id'>,
): Promise<Record<string, IEvidenceRecord>> {
  const rows = await evidenceOf(await newestRun(pull));
  return Object.fromEntries(rows.map((row) => [row.key, row]));
}

export const assessmentsOf = (pull: Pick<IPullRequest, '_id'>): Promise<IRiskAssessment[]> =>
  RiskAssessment.find({ pullRequestId: pull._id })
    .sort({ createdAt: 1 })
    .lean<IRiskAssessment[]>()
    .exec();

export const jobsOf = (type: string): Promise<IJob[]> =>
  Job.find({ type }).sort({ createdAt: 1, _id: 1 }).lean<IJob[]>().exec();

export interface SentEvent {
  type: string;
  data: Record<string, any>;
}

export const eventsOf = async ({
  organizationId,
}: {
  organizationId: Types.ObjectId;
}): Promise<SentEvent[]> =>
  (
    await Job.find({ type: 'outbound.deliver', organizationId })
      .sort({ createdAt: 1, _id: 1 })
      .lean<IJob[]>()
  ).map((job) => job.payload.event as SentEvent);

export const auditOf = ({ organizationId }: { organizationId: Types.ObjectId }, action: string) =>
  AuditLog.find({ organizationId, action }).sort({ seq: 1 }).lean().exec();

const countBy = (names: string[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const name of [...names].sort()) counts[name] = (counts[name] ?? 0) + 1;
  return counts;
};

export interface Tally {
  analyses: number;
  runs: string[];
  evidence: number;
  decisions: Decision[];
  releases: number;
  events: Record<string, number>;
  audit: Record<string, number>;
  /** Assessments for which an explanation was asked. The job finds the one that is there already. */
  explanations: number;
}

/** Everything the pipeline has written for an organisation, counted. */
export async function tally(world: { organizationId: Types.ObjectId }): Promise<Tally> {
  const own = { organizationId: world.organizationId };
  const [analyses, runs, evidence, assessments, releases, events, audit, explanations] =
    await Promise.all([
      ChangeAnalysis.countDocuments(own),
      ValidationRun.find(own).sort({ createdAt: 1, _id: 1 }).lean<IValidationRun[]>(),
      EvidenceRecord.countDocuments(own),
      RiskAssessment.find(own).sort({ createdAt: 1 }).lean<IRiskAssessment[]>(),
      Release.countDocuments(own),
      eventsOf(world),
      AuditLog.find(own).select('action').lean<Array<{ action: string }>>(),
      Job.distinct('payload.assessmentId', { ...own, type: 'ai.explain' }),
    ]);
  return {
    analyses,
    runs: runs.map((run) => run.status),
    evidence,
    decisions: assessments.map((assessment) => assessment.decision),
    releases,
    events: countBy(events.map((event) => event.type)),
    audit: countBy(audit.map((entry) => entry.action)),
    explanations: explanations.length,
  };
}

/**
 * What has to be true after any scenario, whatever happened on the way: no row twice, none without
 * the row it belongs to, and every decision told to everybody exactly once.
 */
export async function expectConsistent(world: { organizationId: Types.ObjectId }): Promise<void> {
  const own = { organizationId: world.organizationId };
  const [analyses, runs, evidence, assessments, pulls, events, recorded, explanations] =
    await Promise.all([
      ChangeAnalysis.find(own).select('pullRequestId headSha').lean<IChangeAnalysis[]>(),
      ValidationRun.find(own).lean<IValidationRun[]>(),
      EvidenceRecord.find(own).sort({ sequence: 1 }).lean<IEvidenceRecord[]>(),
      RiskAssessment.find(own).lean<IRiskAssessment[]>(),
      PullRequest.find(own).lean<IPullRequest[]>(),
      eventsOf(world),
      auditOf(world, 'decision.recorded'),
      Job.distinct('payload.assessmentId', { ...own, type: 'ai.explain' }),
    ]);

  // Every analysis belongs to exactly one run, and the other way round.
  expect(runs.map((run) => String(run.analysisId)).sort()).toEqual(
    analyses.map((analysis) => String(analysis._id)).sort(),
  );
  const runIds = new Set(runs.map((run) => String(run._id)));
  for (const row of evidence) expect(runIds).toContain(String(row.validationRunId));

  for (const run of runs) {
    const rows = evidence.filter((row) => row.validationRunId.equals(run._id));
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
    for (const row of rows) expect(row.evidenceId).toBe(formatEvidenceId(row.sequence));
    if (run.status === 'cancelled' || !run.finishedAt) continue;
    // Complete: no planned check is missing, and the numbers have no gap.
    expect(rows.map((row) => row.sequence)).toEqual(
      Array.from({ length: run.checksPlanned }, (_, i) => i + 1),
    );
    expect(run.checksCompleted).toBe(
      rows.filter((row) => !MISSING_STATUSES.has(row.status)).length,
    );
  }

  const told = (type: string) =>
    events
      .filter((event) => event.type === type)
      .map((event) => String(event.data.assessmentId))
      .sort();
  const ids = assessments.map((assessment) => String(assessment._id)).sort();
  const blocked = assessments.filter(({ decision }) => decision === 'BLOCKED');
  expect(told('readiness.decided')).toEqual(ids);
  expect(told('pull_request.blocked')).toEqual(blocked.map(({ _id }) => String(_id)).sort());
  expect(recorded.map((entry) => String(entry.metadata.assessmentId)).sort()).toEqual(ids);
  expect(explanations.map(String).sort()).toEqual(ids);

  for (const { latest, headSha, pipelineState, pipelineError } of pulls) {
    if (pipelineState !== 'failed') expect(pipelineError).toBeNull();
    if (pipelineState === 'reported') expect(latest.headSha).toBe(headSha);
    if (!latest.assessmentId) continue;
    const shown = assessments.find((assessment) => assessment._id.equals(latest.assessmentId));
    expect(shown).toMatchObject({
      headSha: latest.headSha,
      decision: latest.decision,
      score: latest.riskScore,
      band: latest.riskBand,
      validationRunId: latest.validationRunId,
      createdAt: latest.decidedAt,
    });
  }
}
