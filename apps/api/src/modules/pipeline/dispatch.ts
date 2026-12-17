import { getConfig } from '../../config/env';
import { providers } from '../../context';
import { ValidationRun, type IPullRequest, type IValidationRun } from '../../db/models';
import { waitForTurn } from '../../jobs/serial';
import { RetryLater, type JobContext } from '../../jobs/types';
import { reasonOf } from './failures';
import { findAtHead, findRun } from './heads';
import { buildRunnerRequest } from './runnerRequest';
import { isRefusal, reachRunner, rememberReference } from './runnerAccess';
import { cancelOutdated, endAndAssess, isSettled } from './runs';
import { queuePoll } from './steps';

const FIRST_LOOK_MS = 5_000;
/** An execution that was started a moment ago is not listed by GitHub yet. */
const UNTIL_LISTED_MS = 15_000;

/**
 * Hands the checks of a run to its runner.
 *
 * The answer to the start can get lost, and the checks must not run twice because of that. So the
 * run is marked as running before the runner is called, and an attempt that finds this mark asks
 * the runner what it knows before it starts anything.
 */
export async function dispatchRun(validationRunId: string, ctx: JobContext): Promise<void> {
  await waitForTurn(ctx, 'validation.dispatch', { validationRunId });
  const run = await findRun(validationRunId);
  // Completed means that results are there already, so there is nothing to start.
  if (!run || run.status === 'completed' || (await isSettled(run))) return;
  const pullRequest = await findAtHead(run);
  if (!pullRequest) return cancelOutdated(run);

  try {
    const isKnown =
      run.status === 'running' &&
      (run.externalRunId !== null || (await isStarted(run, pullRequest)));
    if (!isKnown && !(await start(run, pullRequest))) return;
    await queuePoll(run, isKnown ? 0 : FIRST_LOOK_MS);
  } catch (err) {
    if (!isRefusal(err)) throw err;
    // What was found by reading the code still counts, so this is a result and no broken pipeline.
    await endAndAssess(run, { status: 'failed', error: reasonOf(err) });
  }
}

async function isStarted(run: IValidationRun, pullRequest: IPullRequest): Promise<boolean> {
  const since = providers().now().getTime() - (run.startedAt?.getTime() ?? 0);
  if (since < UNTIL_LISTED_MS) {
    throw new RetryLater(UNTIL_LISTED_MS - since, 'the runner may not list its execution yet');
  }
  const { runner, input } = await reachRunner(run, pullRequest);
  const answer = await runner.poll(input);
  await rememberReference(run, answer);
  return answer.state === 'completed' || Boolean(answer.externalRunId);
}

/** False when the run was called off in the meantime. */
async function start(run: IValidationRun, pullRequest: IPullRequest): Promise<boolean> {
  const { request, notes } = buildRunnerRequest(run);
  const startedAt = providers().now();
  const deadlineAt = new Date(startedAt.getTime() + getConfig().RUNNER_TIMEOUT_MINUTES * 60_000);
  const started = await ValidationRun.findOneAndUpdate(
    { _id: run._id, organizationId: run.organizationId, status: run.status, finishedAt: null },
    {
      $set: { status: 'running', runnerRequest: request, startedAt, deadlineAt },
      $addToSet: { notes: { $each: notes } },
    },
    { returnDocument: 'after' },
  ).lean<IValidationRun>();
  if (!started) return false;
  const { runner, input } = await reachRunner(started, pullRequest);
  await rememberReference(started, await runner.dispatch(input));
  return true;
}
