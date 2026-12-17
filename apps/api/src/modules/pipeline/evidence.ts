import type { Types } from 'mongoose';
import { MISSING_STATUSES, formatEvidenceId, type EvidenceDraft } from '@bifrost/shared';
import {
  EvidenceRecord,
  ValidationRun,
  type IEvidenceRecord,
  type IValidationRun,
} from '../../db/models';

/**
 * Storing evidence.
 *
 * Decisions, approvals and comments cite evidence by its number, so a number never changes within a
 * run. The order is fixed when the run is created: what was read from the code comes first, then
 * the preview check, then the checks of the runner in the order of the plan. Those rows are written
 * when the runner reports, under the numbers that were kept for them.
 */

export type RunIdentity = Pick<
  IValidationRun,
  '_id' | 'organizationId' | 'projectId' | 'pullRequestId' | 'headSha'
>;

export type NewEvidence = Omit<IEvidenceRecord, '_id'>;

export const toEvidenceRow = (
  run: RunIdentity,
  draft: EvidenceDraft,
  sequence: number,
  createdAt: Date,
): NewEvidence => ({
  organizationId: run.organizationId,
  projectId: run.projectId,
  pullRequestId: run.pullRequestId,
  validationRunId: run._id,
  headSha: run.headSha,
  evidenceId: formatEvidenceId(sequence),
  sequence,
  key: draft.key,
  category: draft.category,
  checkName: draft.checkName,
  status: draft.status,
  severity: draft.severity,
  required: draft.required,
  title: draft.title,
  summary: draft.summary,
  executor: draft.executor,
  source: draft.source ?? null,
  details: draft.details,
  relatedNodeIds: draft.relatedNodeIds,
  reproduce: draft.reproduce ?? null,
  startedAt: draft.startedAt ?? null,
  finishedAt: draft.finishedAt ?? null,
  durationMs: draft.durationMs ?? null,
  runUrl: draft.runUrl ?? null,
  createdAt,
});

/** Rows that are there already stay as they are, so a repeated job adds nothing. */
export async function insertEvidence(rows: NewEvidence[]): Promise<void> {
  if (rows.length === 0) return;
  try {
    // Without the second option, rows that the schema refuses would be left out in silence.
    await EvidenceRecord.insertMany(rows, { ordered: false, throwOnValidationError: true });
  } catch (err) {
    if (!isOnlyDuplicates(err)) throw err;
  }
}

function isOnlyDuplicates(err: unknown): boolean {
  const { writeErrors } = (err ?? {}) as { writeErrors?: Array<{ code?: number }> };
  return Boolean(writeErrors?.length) && writeErrors!.every(({ code }) => code === 11000);
}

type RunRef = { _id: Types.ObjectId; organizationId: Types.ObjectId };

export const ofRun = (run: RunRef) => ({
  organizationId: run.organizationId,
  validationRunId: run._id,
});

/** Whether the check says anything, good or bad. */
export const isResult = ({ status }: Pick<EvidenceDraft, 'status'>): boolean =>
  !MISSING_STATUSES.has(status);

/** How many checks of the run gave a result. */
export const countResults = (run: RunRef): Promise<number> =>
  EvidenceRecord.countDocuments({
    ...ofRun(run),
    status: { $nin: [...MISSING_STATUSES] },
  }).exec();

/**
 * Stores that number after evidence has changed. The preview can be ready while the run ends, and
 * then each side may count without the other. So whoever writes the number last looks once more.
 */
export async function correctCount(run: RunRef, stored: number | null = null): Promise<void> {
  const checksCompleted = await countResults(run);
  if (checksCompleted === stored) return;
  await ValidationRun.updateOne(
    { _id: run._id, organizationId: run.organizationId },
    { $set: { checksCompleted } },
  );
  return correctCount(run, checksCompleted);
}

/**
 * Writes the rows of the runner checks that have none yet. Each check has its number from the start:
 * the last ones of the run, in the order of the plan.
 */
export async function insertRunnerEvidence(
  run: IValidationRun,
  draftOf: (check: IValidationRun['runnerChecks'][number]) => EvidenceDraft,
  createdAt: Date,
): Promise<void> {
  const stored = new Set(await EvidenceRecord.distinct('key', ofRun(run)));
  const first = run.evidenceSeq - run.runnerChecks.length + 1;
  const rows = run.runnerChecks.flatMap((check, i) =>
    stored.has(check.checkId) ? [] : [toEvidenceRow(run, draftOf(check), first + i, createdAt)],
  );
  await insertEvidence(rows);
}
