import { Types } from 'mongoose';
import { assessRisk } from '@bifrost/engine';
import type { PrPipelineState, RiskAssessmentResult, RiskPolicy } from '@bifrost/shared';
import { providers } from '../../context';
import {
  Project,
  PullRequest,
  RiskAssessment,
  type IPullRequest,
  type IRiskAssessment,
  type IValidationRun,
} from '../../db/models';
import { waitForTurn } from '../../jobs/serial';
import { RetryLater, type JobContext } from '../../jobs/types';
import { sha256Hex } from '../../lib/crypto';
import { isDuplicateKeyError } from '../../lib/errors';
import { currentResult } from '../pullRequests/current';
import { announceDecision } from './announce';
import { atHead, findAtHead, findNewestRun, findRun } from './heads';
import { loadRunFacts, riskInputOf, type RunFacts } from './riskInput';

/**
 * Works out the decision from the evidence of a run, and shows it.
 *
 * The same inputs always give the same result, so a repeated job finds the assessment it would
 * write and adds nothing. New inputs, such as a preview result or another policy, add a new
 * assessment and leave the earlier one as it was.
 */
export async function assessRun(validationRunId: string, ctx: JobContext): Promise<void> {
  await waitForTurn(ctx, 'risk.assess', { validationRunId });
  const run = await findRun(validationRunId);
  if (!run?.finishedAt || run.status === 'cancelled') return;
  const pullRequest = await findAtHead(run);
  if (!pullRequest) return;
  const isNewest = (await findNewestRun(run))?._id.equals(run._id) ?? false;
  // While a rerun is at work, the earlier result stays in view and still follows its inputs.
  const isShown = currentResult(pullRequest)?.validationRunId?.equals(run._id) ?? false;
  if (!isNewest && !isShown) return;

  const project = await Project.findOne({
    _id: run.projectId,
    organizationId: run.organizationId,
  })
    .select('policy')
    .lean<{ policy: RiskPolicy }>();
  if (!project) return;
  const facts = (await loadRunFacts(run, [run])).get(String(run._id));
  if (!facts) {
    throw new Error('The evidence of this run is not stored completely, so it cannot be assessed');
  }

  const result = assessRisk(riskInputOf(facts, project.policy));
  const { assessment, previous, isNew } = await storeAssessment(run, result, project.policy);
  const shown = await showAssessment(pullRequest, run, assessment, { facts, isNewest });
  await announceDecision({ pullRequest: shown, run, assessment, previous, facts, isNew }, ctx);
}

interface StoredAssessment {
  assessment: IRiskAssessment;
  /** The assessment of the same run that this one follows. */
  previous: IRiskAssessment | null;
  /** This execution wrote it. */
  isNew: boolean;
}

async function storeAssessment(
  run: IValidationRun,
  result: RiskAssessmentResult,
  policy: RiskPolicy,
): Promise<StoredAssessment> {
  const { organizationId, projectId, pullRequestId, headSha } = run;
  const owner = { organizationId, validationRunId: run._id };
  const [newest, second = null] = await RiskAssessment.find(owner)
    .sort({ createdAt: -1 })
    .limit(2)
    .lean<IRiskAssessment[]>();
  if (
    newest?.inputHash === result.inputHash &&
    newest.calculationVersion === result.calculationVersion
  ) {
    return { assessment: newest, previous: second, isNew: false };
  }

  const previous = newest ?? null;
  const now = providers().now();
  const row = {
    // Two executions at the same time work out the same id, so only one of them can store it.
    _id: assessmentId(run, previous, result),
    ...owner,
    projectId,
    pullRequestId,
    headSha,
    ...result,
    policy,
    // Never earlier than the one before, because the newest one counts.
    createdAt: new Date(Math.max(now.getTime(), (previous?.createdAt.getTime() ?? 0) + 1)),
  };
  try {
    const created = await RiskAssessment.create(row);
    return { assessment: created.toObject(), previous, isNew: true };
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    const stored = await RiskAssessment.findOne({
      _id: row._id,
      organizationId,
    }).lean<IRiskAssessment>();
    if (!stored) throw err;
    return { assessment: stored, previous, isNew: false };
  }
}

const assessmentId = (
  run: IValidationRun,
  previous: IRiskAssessment | null,
  { inputHash, calculationVersion }: RiskAssessmentResult,
): Types.ObjectId =>
  new Types.ObjectId(
    sha256Hex(
      [run._id, previous?._id ?? 'first', inputHash, calculationVersion].map(String).join(' '),
    ).slice(0, 24),
  );

/** In the other states a newer analysis of the same commit is reading the code. */
const REPORTABLE: readonly PrPipelineState[] = ['validating', 'assessing', 'reported', 'failed'];

/** Puts the assessment in front of people, unless something newer got there first. */
async function showAssessment(
  pullRequest: IPullRequest,
  run: IValidationRun,
  assessment: IRiskAssessment,
  { facts, isNewest }: { facts: RunFacts; isNewest: boolean },
): Promise<IPullRequest> {
  const isShown = pullRequest.latest.assessmentId?.equals(assessment._id) ?? false;
  const mayReport = isNewest && REPORTABLE.includes(pullRequest.pipelineState);
  if (isShown && (pullRequest.pipelineState === 'reported' || !mayReport)) return pullRequest;

  const latest: IPullRequest['latest'] = {
    headSha: run.headSha,
    analysisId: run.analysisId,
    validationRunId: run._id,
    assessmentId: assessment._id,
    // An explanation belongs to one assessment. The next one brings its own.
    aiAnalysisId: isShown ? pullRequest.latest.aiAnalysisId : null,
    decision: assessment.decision,
    riskScore: assessment.score,
    riskBand: assessment.band,
    impactCoveragePercent: assessment.impactCoverage.percent,
    affectedComponents: facts.impact.affectedComponents.length,
    decidedAt: assessment.createdAt,
  };
  // Whoever changed the result since it was read here knew more than this execution does.
  const unchanged = { ...atHead(run), 'latest.assessmentId': pullRequest.latest.assessmentId };
  const update = (filter: object, set: object) =>
    PullRequest.findOneAndUpdate(
      { ...unchanged, ...filter },
      { $set: { latest, ...set } },
      { returnDocument: 'after' },
    ).lean<IPullRequest>();

  const reported = mayReport
    ? await update(
        { pipelineState: { $in: REPORTABLE } },
        { pipelineState: 'reported', pipelineError: null },
      )
    : null;
  const shown = reported ?? (await update({}, {}));
  if (shown) return shown;
  if (!(await findAtHead(run))) return pullRequest;
  throw new RetryLater(1_000, 'the pull request has changed while its risk was calculated');
}
