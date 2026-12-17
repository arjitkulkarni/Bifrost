import type { EvidenceDraft, PlannedCheck, PreviewRoute } from '@bifrost/shared';
import { providers } from '../../context';
import {
  ChangeAnalysis,
  EvidenceRecord,
  PullRequest,
  ValidationRun,
  type IChangeAnalysis,
  type IEvidenceRecord,
  type IPullRequest,
  type IValidationRun,
} from '../../db/models';
import { waitForTurn } from '../../jobs/serial';
import type { JobContext, JobPayloads } from '../../jobs/types';
import { toObjectId } from '../../lib/validation';
import { findPreviewDeployment } from './deployments';
import { correctCount, ofRun } from './evidence';
import { atHead, commitOf, findNewestRun } from './heads';
import { judgePreview, pendingPreview } from './previewEvidence';
import { UnusableDeployment, originOf, requestRoutes } from './previewRequests';
import { queueAssessment } from './steps';

/** Every route costs the deployment a request, and the job has to end in time. */
const MAX_ROUTES = 20;

/**
 * Requests the declared routes from a preview deployment and writes the result into the evidence
 * that was waiting for it. The number of that evidence stays, so whatever cites it stays right.
 */
export async function checkPreview(
  payload: JobPayloads['preview.check'],
  ctx: JobContext,
): Promise<void> {
  const { pullRequestId, headSha, deploymentUrl, deploymentId } = payload;
  await waitForTurn(ctx, 'preview.check', { pullRequestId });
  const pullRequest = await PullRequest.findOne({
    _id: toObjectId(pullRequestId),
    headSha,
    githubState: 'open',
  }).lean<IPullRequest>();
  if (!pullRequest) return;
  // Without a run the analysis is still at work. It looks for deployments itself when it is done.
  const run = await findNewestRun(commitOf(pullRequest));
  const check = run && (await findPreviewCheck(run));
  if (!check) return;
  // Every deployment brings its own job, and the newest one is what people will look at.
  const newest = await findPreviewDeployment(pullRequest);
  if (deploymentId && newest && String(newest._id) !== deploymentId) return;

  const startedAt = providers().now();
  const result = await testDeployment(check, headSha, deploymentUrl);
  await updatePreviewEvidence(run, {
    ...result,
    startedAt: startedAt.toISOString(),
    finishedAt: providers().now().toISOString(),
  });
  await reassess(run, `preview:${ctx.jobId}`);
}

async function testDeployment(
  check: PlannedCheck,
  headSha: string,
  deploymentUrl: string,
): Promise<Partial<EvidenceDraft>> {
  // Required routes first, so that a long list loses what matters least.
  const declared = [...(check.previewRoutes ?? [])].sort(
    (a, b) => Number(b.required) - Number(a.required),
  );
  const routes: PreviewRoute[] = declared.slice(0, MAX_ROUTES);
  try {
    const deployment = originOf(deploymentUrl);
    const answers = await requestRoutes(deployment, routes);
    return judgePreview(check, { deployment, answers, leftOut: declared.slice(MAX_ROUTES) });
  } catch (err) {
    if (!(err instanceof UnusableDeployment)) throw err;
    return pendingPreview(check, headSha, { reason: `No request was sent. ${err.message}` });
  }
}

/** The planned check of the run, as long as its evidence is stored. Null when none was planned. */
async function findPreviewCheck(run: IValidationRun): Promise<PlannedCheck | null> {
  const [analysis, row] = await Promise.all([
    ChangeAnalysis.findOne({ _id: run.analysisId, organizationId: run.organizationId })
      .select('plan')
      .lean<Pick<IChangeAnalysis, 'plan'>>(),
    findPreviewEvidence(run),
  ]);
  return analysis?.plan.checks.find((check) => check.checkId === row?.key) ?? null;
}

export const findPreviewEvidence = (
  run: Pick<IValidationRun, '_id' | 'organizationId'>,
): Promise<IEvidenceRecord | null> =>
  EvidenceRecord.findOne({ ...ofRun(run), executor: 'preview' })
    .lean<IEvidenceRecord>()
    .exec();

/** Replaces what the row says and keeps what it is: its number, its key and what it speaks about. */
export async function updatePreviewEvidence(
  run: Pick<IValidationRun, '_id' | 'organizationId'>,
  result: Partial<EvidenceDraft>,
): Promise<void> {
  const { status, severity, title, summary, details, reproduce, startedAt, finishedAt } = result;
  await EvidenceRecord.updateOne(
    { ...ofRun(run), executor: 'preview' },
    {
      $set: {
        status,
        severity,
        title,
        summary,
        details,
        reproduce: reproduce ?? null,
        startedAt: startedAt ?? null,
        finishedAt: finishedAt ?? null,
        durationMs: startedAt && finishedAt ? Date.parse(finishedAt) - Date.parse(startedAt) : null,
      },
    },
  );
  await correctCount(run);
}

/**
 * A run that still waits for its runner is assessed at its end, with this result. The end is read
 * after the evidence was written, so that one of the two sees the other in any order.
 */
export async function reassess(run: IValidationRun, cause: string): Promise<void> {
  const hasEnded = await ValidationRun.exists({
    _id: run._id,
    organizationId: run.organizationId,
    finishedAt: { $ne: null },
    status: { $ne: 'cancelled' },
  });
  const isCurrent = hasEnded && (await PullRequest.exists(atHead(run)));
  if (isCurrent) await queueAssessment(run, cause);
}
