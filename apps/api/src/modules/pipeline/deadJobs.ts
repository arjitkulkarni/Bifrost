import {
  Job,
  PullRequest,
  RiskAssessment,
  ValidationRun,
  type IJob,
  type IPullRequest,
  type IValidationRun,
} from '../../db/models';
import type { JobPayloads, JobType } from '../../jobs/types';
import { toObjectId } from '../../lib/validation';
import { WORKING_STATES } from '../pullRequests/current';
import { findPreviewDeployment } from './deployments';
import { isResult } from './evidence';
import { failPipeline } from './failPipeline';
import { reasonOf, sentence } from './failures';
import { commitOf, correlationOf, findNewestRun, findRun } from './heads';
import { findPreviewEvidence, reassess, updatePreviewEvidence } from './preview';
import { endRun } from './runs';
import { findOpenAnalyses } from './steps';

/**
 * What people see when a job was given up. Without this a pull request would stay "in progress" for
 * ever. Other modules look after their own jobs.
 */
export async function handleDeadJob(job: IJob, error: string): Promise<void> {
  const reason = reasonOf(error);
  switch (job.type as JobType) {
    case 'pr.analyse':
      return analysisDied(job, reason);
    case 'validation.dispatch':
    case 'validation.poll':
    case 'validation.ingest':
      return validationDied(job, reason);
    case 'risk.assess':
      return assessmentDied(job, reason);
    case 'preview.check':
      return previewDied(job, reason);
    default:
      return;
  }
}

const payloadOf = <T extends JobType>(job: IJob): JobPayloads[T] =>
  job.payload as unknown as JobPayloads[T];

async function analysisDied(job: IJob, reason: string): Promise<void> {
  const { pullRequestId, headSha } = payloadOf<'pr.analyse'>(job);
  const pullRequest = await PullRequest.findOne({
    _id: toObjectId(pullRequestId),
    headSha,
  }).lean<IPullRequest>();
  if (!pullRequest) return;
  // The same commit is being analysed again, and that attempt decides what people see.
  if ((await findOpenAnalyses(pullRequest)).length > 0) return;

  const run = await ValidationRun.findOne({
    organizationId: pullRequest.organizationId,
    correlationId: correlationOf(String(job._id)),
  }).lean<IValidationRun>();
  if (run) await endRun(run, { status: 'failed', error: reason });
  await failPipeline(commitOf(pullRequest), {
    reason,
    from: WORKING_STATES,
    cause: String(job._id),
  });
}

async function validationDied(job: IJob, reason: string): Promise<void> {
  const { validationRunId } = payloadOf<'validation.poll'>(job);
  const run = await findRun(validationRunId);
  if (!run || run.finishedAt) return;
  // This was an extra look. The job that accompanies the run goes on.
  if (job.type === 'validation.ingest' && (await isStillPolled(run))) return;

  const ended = await endRun(run, { status: 'failed', error: reason });
  if (!ended || !(await isNewest(ended))) return;
  await failPipeline(run, {
    reason,
    from: ['validating', 'assessing'],
    cause: String(job._id),
  });
}

const isStillPolled = async (run: IValidationRun): Promise<boolean> =>
  (await Job.exists({
    type: 'validation.poll',
    status: { $in: ['queued', 'running'] },
    'payload.validationRunId': String(run._id),
  })) !== null;

const isNewest = async (run: IValidationRun): Promise<boolean> =>
  (await findNewestRun(run))?._id.equals(run._id) ?? false;

async function assessmentDied(job: IJob, reason: string): Promise<void> {
  const { validationRunId } = payloadOf<'risk.assess'>(job);
  const run = await findRun(validationRunId);
  if (!run || run.status === 'cancelled' || !(await isNewest(run))) return;
  const { _id, organizationId } = run;
  // A run that has a decision stays what it was. Then only the update of the decision is missing.
  if (!(await RiskAssessment.exists({ organizationId, validationRunId: _id }))) {
    await ValidationRun.updateOne(
      { _id, organizationId },
      { $set: { status: 'failed', error: reason } },
    );
  }
  await failPipeline(run, {
    reason,
    from: ['validating', 'assessing', 'reported'],
    cause: String(job._id),
  });
}

/** The rest of the report is right, so only this one check loses its result. */
async function previewDied(job: IJob, reason: string): Promise<void> {
  const payload = payloadOf<'preview.check'>(job);
  const { pullRequestId, headSha, deploymentUrl, deploymentId } = payload;
  const pullRequest = await PullRequest.findOne({
    _id: toObjectId(pullRequestId),
    headSha,
    githubState: 'open',
  }).lean<IPullRequest>();
  if (!pullRequest) return;
  const run = await findNewestRun(commitOf(pullRequest));
  const row = run && (await findPreviewEvidence(run));
  if (!run || !row) return;
  const newest = await findPreviewDeployment(pullRequest);
  if (deploymentId && newest && String(newest._id) !== deploymentId) return;
  // An earlier check of the same deployment came to an end, and its answer still holds.
  const origin = URL.canParse(deploymentUrl) ? new URL(deploymentUrl).origin : null;
  if (isResult(row) && row.details.deployment === origin) return;

  await updatePreviewEvidence(run, {
    status: 'unknown',
    severity: row.required ? 'high' : 'low',
    title: `${row.checkName}: no clear result`,
    summary: `The requests to the preview deployment could not be completed. ${sentence(reason)} Run the analysis again to repeat them.`,
    details: row.details,
    ...(row.reproduce ? { reproduce: row.reproduce } : {}),
  });
  await reassess(run, `preview:${String(job._id)}`);
}
