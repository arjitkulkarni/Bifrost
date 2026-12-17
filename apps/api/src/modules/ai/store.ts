import { Types } from 'mongoose';
import type { AiAnalysisDTO } from '@bifrost/shared';
import {
  AiAnalysis,
  PullRequest,
  type IAiAnalysis,
  type IPullRequest,
  type IRiskAssessment,
} from '../../db/models';
import { providers } from '../../context';
import { sha256Hex } from '../../lib/crypto';
import { currentResult } from '../pullRequests/current';
import type { ExplanationTexts } from './explain';
import { toAiAnalysisDTO } from './mappers';

/** Explanations in the database: writing them, finding earlier ones, counting paid ones. */

export interface StoredValidation extends AiValidation {
  /** The model answered and its answer was not used. It has been paid for all the same. */
  modelAnswered?: boolean;
  /** Copied from this explanation, without asking the model. */
  reusedFrom?: string;
  /** The model is still being asked. */
  isInterim?: boolean;
}
type AiValidation = AiAnalysisDTO['validation'];

export interface Draft {
  source: IAiAnalysis['source'];
  model: string | null;
  promptVersion: string;
  texts: ExplanationTexts;
  validation: StoredValidation;
  usage: IAiAnalysis['usage'];
  error: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const isInterim = ({ validation }: Pick<IAiAnalysis, 'validation'>): boolean =>
  Boolean((validation as StoredValidation).isInterim);

/**
 * Every job writes one row, which a repeated run of the job finds again. The id is worked out from
 * the job, because a job cannot remember anything else from its last attempt.
 */
export const rowIdOf = (jobId: string): Types.ObjectId =>
  new Types.ObjectId(sha256Hex(`ai.explain:${jobId}`).slice(0, 24));

export async function saveExplanation(
  _id: Types.ObjectId,
  assessment: IRiskAssessment,
  inputHash: string,
  { texts, ...draft }: Draft,
): Promise<void> {
  const { organizationId, projectId, pullRequestId, validationRunId, headSha, decision } =
    assessment;
  await AiAnalysis.replaceOne(
    { _id, organizationId },
    {
      organizationId,
      projectId,
      pullRequestId,
      validationRunId,
      assessmentId: assessment._id,
      headSha,
      inputHash,
      decisionAtGeneration: decision,
      ...texts,
      ...draft,
      createdAt: providers().now(),
    },
    { upsert: true, timestamps: false },
  );
  await linkExplanation(_id, assessment);
}

/** Shows an explanation with the result it explains, unless another result has taken its place. */
export const linkExplanation = (_id: Types.ObjectId, assessment: IRiskAssessment) =>
  PullRequest.updateOne(
    {
      _id: assessment.pullRequestId,
      organizationId: assessment.organizationId,
      headSha: assessment.headSha,
      'latest.assessmentId': assessment._id,
    },
    { $set: { 'latest.aiAnalysisId': _id } },
    // Nothing happened to the pull request itself, so it keeps its place in lists.
    { timestamps: false },
  );

/**
 * The job was given up while the model was still being asked. The text stays as it is, but nobody
 * is told any more that another one is on its way.
 */
export const endInterim = (organizationId: Types.ObjectId, jobId: string, error: string) =>
  AiAnalysis.updateOne(
    { _id: rowIdOf(jobId), organizationId, 'validation.isInterim': true },
    {
      $set: { error, 'validation.notes': ['Written by fixed rules from the evidence.'] },
      $unset: { 'validation.isInterim': 1 },
    },
  );

/** A finished explanation of this assessment: the one of this job, or without `force` any. */
export async function findFinished(
  jobRowId: Types.ObjectId,
  { _id: assessmentId, organizationId }: IRiskAssessment,
  force: boolean,
): Promise<IAiAnalysis | null> {
  const row = await AiAnalysis.findOne({
    organizationId,
    assessmentId,
    ...(force ? { _id: jobRowId } : {}),
  })
    .sort({ createdAt: -1 })
    .lean<IAiAnalysis>();
  return row && !isInterim(row) ? row : null;
}

/** An answer of the model to exactly this question. */
export const findAnswer = (
  { organizationId, pullRequestId }: IRiskAssessment,
  question: Pick<IAiAnalysis, 'inputHash' | 'model' | 'promptVersion'>,
): Promise<IAiAnalysis | null> =>
  AiAnalysis.findOne({ organizationId, pullRequestId, source: 'grok', ...question })
    .sort({ createdAt: -1 })
    .lean<IAiAnalysis>()
    .exec();

/**
 * When the organisation may ask the model again: null when it may now.
 *
 * Every answer counts that was paid for in the last 24 hours, also one that could not be used.
 * Copies of earlier answers are free.
 */
export async function limitedUntil(
  organizationId: Types.ObjectId,
  limit: number,
): Promise<Date | null> {
  const paid = {
    organizationId,
    createdAt: { $gt: new Date(providers().now().getTime() - DAY_MS) },
    $or: [
      { source: 'grok' as const, 'validation.reusedFrom': { $exists: false } },
      { 'validation.modelAnswered': true },
    ],
  };
  const count = await AiAnalysis.countDocuments(paid);
  if (count < limit) return null;
  const leavesNext = await AiAnalysis.findOne(paid)
    .sort({ createdAt: 1 })
    .skip(count - limit)
    .select('createdAt')
    .lean<Pick<IAiAnalysis, 'createdAt'>>();
  return new Date((leavesNext?.createdAt ?? providers().now()).getTime() + DAY_MS);
}

/**
 * The explanation of the result people see. One that was written for another run would cite
 * evidence that is not there, and one for another decision would explain a decision that is gone.
 */
export async function currentExplanation(
  pullRequest: Pick<IPullRequest, 'organizationId' | 'headSha' | 'latest'>,
): Promise<AiAnalysisDTO | null> {
  const result = currentResult(pullRequest);
  if (!result?.aiAnalysisId) return null;
  const row = await AiAnalysis.findOne({
    _id: result.aiAnalysisId,
    organizationId: pullRequest.organizationId,
  }).lean<IAiAnalysis>();
  return row &&
    String(row.validationRunId) === String(result.validationRunId) &&
    row.decisionAtGeneration === result.decision
    ? toAiAnalysisDTO(row)
    : null;
}
