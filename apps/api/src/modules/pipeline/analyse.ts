import type { EvidenceDraft, PlannedCheck, ValidationPlan } from '@bifrost/shared';
import {
  PullRequest,
  ValidationRun,
  type IPullRequest,
  type IRepository,
  type IValidationRun,
} from '../../db/models';
import { RetryLater, type JobContext, type JobPayloads } from '../../jobs/types';
import { toObjectId } from '../../lib/validation';
import { runnerAvailability } from '../../providers/runners/availability';
import { sourceFor } from '../projects/repoModels';
import { comparePullRequest } from './compare';
import { atHead, commitOf, correlationOf, findAtHead, type CommitOfPullRequest } from './heads';
import { removeOtherAttempts, storeAnalysis, type AnalysisToStore } from './persist';
import { pendingPreview } from './previewEvidence';
import { proceed } from './proceed';
import { findRepository } from './runnerAccess';
import { missingEvidence } from './runnerEvidence';

/**
 * Analyses one commit: reads the code, stores what that proves and plans what has to be executed.
 *
 * The id of the job becomes part of the run. A repeated job finds its run by it and only goes on
 * where the first attempt stopped.
 */
export async function analysePullRequest(
  { pullRequestId, headSha, trigger }: JobPayloads['pr.analyse'],
  ctx: JobContext,
): Promise<void> {
  const pullRequest = await PullRequest.findById(toObjectId(pullRequestId)).lean<IPullRequest>();
  if (!pullRequest) return;
  const { organizationId } = pullRequest;
  const correlationId = correlationOf(ctx.jobId);
  const known = await ValidationRun.findOne({
    organizationId,
    correlationId,
  }).lean<IValidationRun>();
  const { run, baseSha } = known
    ? { run: known, baseSha: null }
    : await analyseCommit({ ...commitOf(pullRequest), headSha }, trigger, correlationId);
  await removeOtherAttempts({ organizationId, correlationId }, run?._id ?? null);
  if (run) await proceed(run, trigger, baseSha);
}

interface Analysed {
  /** Null when nobody needs the result any more. */
  run: IValidationRun | null;
  /** What the base branch was at when the code was compared. */
  baseSha: string | null;
}
const NOT_NEEDED: Analysed = { run: null, baseSha: null };

async function analyseCommit(
  commit: CommitOfPullRequest,
  trigger: IValidationRun['trigger'],
  correlationId: string,
): Promise<Analysed> {
  const pullRequest = await PullRequest.findOneAndUpdate(
    atHead(commit),
    { $set: { pipelineState: 'analysing', pipelineError: null } },
    { returnDocument: 'after' },
  ).lean<IPullRequest>();
  if (!pullRequest) return NOT_NEEDED;

  const { analysis, evidence } = await comparePullRequest(pullRequest);
  const rest = await planRest(pullRequest, analysis.plan);

  // Reading takes a while. What nobody needs any more is not stored, and a pull request that got
  // another base branch meanwhile has to be compared with that one.
  const current = await findAtHead(commit);
  if (!current) return NOT_NEEDED;
  if (current.baseSha !== pullRequest.baseSha) throw new RetryLater(0, 'the base has changed');

  const run = await storeAnalysis({
    pullRequest,
    correlationId,
    trigger,
    analysis,
    ...rest,
    evidence: [...evidence, ...rest.evidence],
  });
  return { run, baseSha: pullRequest.baseSha };
}

type Rest = Pick<AnalysisToStore, 'runner' | 'runnerChecks' | 'evidence' | 'notes'>;

/** Decides who executes the planned checks. What nobody can execute gets its evidence now. */
async function planRest(pullRequest: IPullRequest, plan: ValidationPlan): Promise<Rest> {
  const { headSha } = pullRequest;
  const previews = plan.checks
    .filter((check) => check.executor === 'preview')
    .map((check) => pendingPreview(check, headSha));
  const runnerChecks = plan.checks.filter((check) => check.executor === 'runner');
  if (runnerChecks.length === 0) {
    return { runner: 'static_only', runnerChecks, evidence: previews, notes: [] };
  }
  const repository = await findRepository(pullRequest);
  const availability = await askAvailability(repository, pullRequest);
  if (availability.available) {
    return { runner: availability.kind, runnerChecks, evidence: previews, notes: [] };
  }
  const { reason } = availability;
  const missing = (check: PlannedCheck): EvidenceDraft => missingEvidence(check, headSha, reason);
  return {
    runner: 'static_only',
    runnerChecks: [],
    evidence: [...previews, ...runnerChecks.map(missing)],
    notes: [reason],
  };
}

async function askAvailability(repository: IRepository, { fromFork }: IPullRequest) {
  const { ref } = await sourceFor(repository);
  return runnerAvailability(repository, { hasToken: Boolean(ref.token), fromFork });
}
