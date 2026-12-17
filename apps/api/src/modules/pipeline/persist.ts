import { randomBytes } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import type { EvidenceDraft, PlannedCheck } from '@bifrost/shared';
import { providers } from '../../context';
import {
  ChangeAnalysis,
  EvidenceRecord,
  ValidationRun,
  type IPullRequest,
  type IValidationRun,
} from '../../db/models';
import { PermanentJobError } from '../../jobs/types';
import { sha256Hex } from '../../lib/crypto';
import type { AnalysisContent } from './compare';
import { insertEvidence, isResult, toEvidenceRow } from './evidence';

/**
 * Stores an analysis with its evidence and its validation run as if it were one step.
 *
 * A job can be repeated and can even run twice at the same time, and there is no transaction here.
 * The run is written last, and its correlation id is unique and comes from the job: whoever writes
 * it first has won. The other execution removes its own rows and goes on with the winner's. Until
 * then every attempt has ids of its own, so that the rows of two attempts are never mixed.
 */

export interface AnalysisToStore {
  pullRequest: IPullRequest;
  correlationId: string;
  trigger: IValidationRun['trigger'];
  analysis: AnalysisContent;
  /** Evidence that is known now, in the order of its numbers. */
  evidence: EvidenceDraft[];
  runner: IValidationRun['runner'];
  /** Checks a runner is going to execute. Their evidence gets the numbers after the rest. */
  runnerChecks: PlannedCheck[];
  notes: string[];
}

/** MongoDB stores at most 16 MB in one document. */
const MAX_BYTES = 14 * 1024 * 1024;
/** Longer than any job can work, so rows without a run are certainly left over by then. */
const ABANDONED_AFTER_MS = 10 * 60_000;

export async function storeAnalysis(input: AnalysisToStore): Promise<IValidationRun> {
  const { pullRequest, correlationId, analysis, evidence, runnerChecks } = input;
  const { organizationId, projectId, _id: pullRequestId, headSha } = pullRequest;
  const owner = { organizationId, pullRequestId };
  const now = providers().now();
  await removeAbandoned(owner, now);

  const _id = new Types.ObjectId(attemptsOf(correlationId) + randomBytes(4).toString('hex'));
  const total = evidence.length + runnerChecks.length;
  const hasEnded = runnerChecks.length === 0;
  const run = {
    _id,
    ...owner,
    projectId,
    analysisId: _id,
    headSha,
    status: hasEnded ? ('completed' as const) : ('queued' as const),
    trigger: input.trigger,
    runner: input.runner,
    runnerChecks,
    correlationId,
    checksPlanned: total,
    checksCompleted: evidence.filter(isResult).length,
    evidenceSeq: total,
    startedAt: hasEnded ? now : null,
    finishedAt: hasEnded ? now : null,
    notes: input.notes,
    createdAt: now,
  };
  const row = { _id, ...owner, projectId, ...analysis, createdAt: now };
  assertStorable(row);
  try {
    await ChangeAnalysis.create(row);
    await insertEvidence(
      evidence.map((draft, i) => toEvidenceRow({ ...run, projectId }, draft, i + 1, now)),
    );
    return (await ValidationRun.create(run)).toObject();
  } catch (err) {
    // If this look fails as well, the rows stay: the run may have been written after all.
    const stored = await ValidationRun.findOne({ ...owner, correlationId }).lean<IValidationRun>();
    if (stored?._id.equals(_id)) return stored;
    await removeRows(owner.organizationId, [_id]);
    if (stored) return stored;
    throw err;
  }
}

function assertStorable(row: object): void {
  const bytes = mongoose.mongo.BSON.calculateObjectSize(row);
  if (bytes <= MAX_BYTES) return;
  throw new PermanentJobError(
    `The analysis of this change has ${Math.round(bytes / 1024 / 1024)} MB and cannot be stored, because the change reaches too many parts of the project. Split it into smaller pull requests.`,
  );
}

/** The ids of all attempts of one job begin alike. The rest is different for each of them. */
const attemptsOf = (correlationId: string): string => sha256Hex(correlationId).slice(0, 16);

/**
 * Removes what other attempts of the same job have left behind. Called when the job has its run,
 * because from then on no other attempt can win, or when nobody needs a run any more.
 */
export async function removeOtherAttempts(
  job: { organizationId: Types.ObjectId; correlationId: string },
  keep: Types.ObjectId | null,
): Promise<void> {
  const all = attemptsOf(job.correlationId);
  const found = await ChangeAnalysis.distinct('_id', {
    organizationId: job.organizationId,
    _id: {
      $gte: new Types.ObjectId(`${all}00000000`),
      $lte: new Types.ObjectId(`${all}ffffffff`),
    },
  });
  await removeRows(
    job.organizationId,
    found.filter((id) => !keep?.equals(id)),
  );
}

/** The same for jobs that nobody repeats, because the pull request has moved on since. */
async function removeAbandoned(
  owner: { organizationId: Types.ObjectId; pullRequestId: Types.ObjectId },
  now: Date,
): Promise<void> {
  const before = new Date(now.getTime() - ABANDONED_AFTER_MS);
  const [old, used] = await Promise.all([
    ChangeAnalysis.distinct('_id', { ...owner, createdAt: { $lt: before } }),
    ValidationRun.distinct('analysisId', owner),
  ]);
  const known = new Set(used.map(String));
  await removeRows(
    owner.organizationId,
    old.filter((id) => !known.has(String(id))),
  );
}

async function removeRows(organizationId: Types.ObjectId, ids: Types.ObjectId[]): Promise<void> {
  if (ids.length === 0) return;
  await EvidenceRecord.deleteMany({ organizationId, validationRunId: { $in: ids } });
  await ChangeAnalysis.deleteMany({ organizationId, _id: { $in: ids } });
}
