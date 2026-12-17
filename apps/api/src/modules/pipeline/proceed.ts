import {
  PullRequest,
  ValidationRun,
  type IPullRequest,
  type IValidationRun,
} from '../../db/models';
import { useReportedDeployment } from './deployments';
import { ACTIVE_RUN, READING, atHead, findAtHead, isOpenRun } from './heads';
import { cancelOutdated, cancelRuns } from './runs';
import { queueAnalysis, queueAssessment, queueDispatch } from './steps';

/**
 * Starts what comes after a stored analysis. Everything in here can be repeated.
 *
 * Moving the pull request on is the last word about whether the analysis still fits. The base
 * branch is part of the condition, because a request that arrives while the commit is being read
 * leaves the work to this analysis and only puts the state back to "received". Null as the base
 * means that this is a repeated job, which cannot tell any more what it was compared with.
 */
export async function proceed(
  run: IValidationRun,
  trigger: IValidationRun['trigger'],
  baseSha: string | null,
): Promise<void> {
  if (run.status === 'cancelled') return;
  const waitsForRunner = ACTIVE_RUN.includes(run.status);
  const next = waitsForRunner ? 'validating' : 'assessing';
  const moved = await PullRequest.findOneAndUpdate(
    {
      ...atHead(run),
      ...(baseSha === null
        ? { pipelineState: 'analysing' }
        : { pipelineState: { $in: READING }, baseSha }),
    },
    { $set: { pipelineState: next } },
    { returnDocument: 'after' },
  ).lean<IPullRequest>();

  const pullRequest = moved ?? (await findAtHead(run));
  if (!pullRequest) return cancelOutdated(run);
  if (!moved && READING.includes(pullRequest.pipelineState)) {
    // In this order, because a repeated job stops at a run that was called off.
    await queueAnalysis(pullRequest, trigger, run.correlationId);
    await cancelRuns(run, [run._id], 'Stopped, because the pull request has another base now');
    return;
  }
  // An earlier attempt came this far already, and the run has been assessed since.
  if (!moved && pullRequest.pipelineState === 'reported') return;

  await cancelOlderRuns(run);
  if (waitsForRunner) await queueDispatch(run);
  else await queueAssessment(run, 'finished');
  await useReportedDeployment(pullRequest, run);
}

/**
 * Normally the request for this analysis has done that. Two runs for one commit must not go on, and
 * not call each other off either, so the order is the one that decides which run is the newest.
 */
async function cancelOlderRuns(run: IValidationRun): Promise<void> {
  const { organizationId, pullRequestId, _id, createdAt } = run;
  const older = await ValidationRun.distinct('_id', {
    organizationId,
    pullRequestId,
    ...isOpenRun,
    $or: [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: _id } }],
  });
  await cancelRuns(
    run,
    older,
    'Stopped, because a newer analysis of this pull request was started',
  );
}
