import { providers } from '../../context';
import {
  PullRequest,
  ValidationRun,
  type IPullRequest,
  type IValidationRun,
} from '../../db/models';
import { waitForTurn } from '../../jobs/serial';
import { RetryLater, type JobContext } from '../../jobs/types';
import { logger } from '../../lib/logger';
import type { RunnerPollResult } from '../../providers/types';
import { reasonOf } from './failures';
import { findAtHead, findRun } from './heads';
import { ingestResults } from './ingest';
import { isRefusal, reachRunner, rememberReference } from './runnerAccess';
import { cancelOutdated, endAndAssess, isSettled } from './runs';
import { queueIngest, queuePoll } from './steps';
import type { RunnerCompletedInput } from './types';

/** Waiting for the runner, and what to do when it answers, fails or stays silent. */

const SHORTEST_PAUSE_MS = 5_000;
const LONGEST_PAUSE_MS = 30_000;

/** One job of this kind accompanies a run until its end. */
export async function pollRun(validationRunId: string, ctx: JobContext): Promise<void> {
  const pause = await look(validationRunId, ctx);
  if (pause !== null) throw new RetryLater(pause, 'the runner is still working');
}

/** GitHub reported the end of the workflow, so this looks at once instead of after the pause. */
export async function ingestRun(validationRunId: string, ctx: JobContext): Promise<void> {
  const pause = await look(validationRunId, ctx);
  if (pause === null) return;
  // The report can be faster than the interface that hands out the results.
  const run = await findRun(validationRunId);
  if (run) await queuePoll(run, pause);
}

async function look(validationRunId: string, ctx: JobContext): Promise<number | null> {
  await waitForTurn(ctx, 'validation.poll', { validationRunId });
  await waitForTurn(ctx, 'validation.ingest', { validationRunId });
  const run = await findRun(validationRunId);
  return run ? advanceRun(run) : null;
}

/** Looks at the runner once. Returns the pause until the next look, or null when the run has ended. */
export async function advanceRun(run: IValidationRun): Promise<number | null> {
  if (await isSettled(run)) return null;
  const pullRequest = await findAtHead(run);
  if (!pullRequest) {
    await cancelOutdated(run);
    return null;
  }
  // Nobody has started it yet. That is the business of validation.dispatch.
  if (run.status === 'queued') return SHORTEST_PAUSE_MS;

  // Taken before the runner is asked, so that a result which arrives in time is never turned down.
  const now = providers().now();
  const answer = await ask(run, pullRequest);
  await rememberReference(run, answer);
  switch (answer.state) {
    case 'completed':
      await ingestResults(run, answer.results, answer.externalRunUrl ?? run.externalRunUrl);
      return null;
    case 'failed':
      await endAndAssess(run, { status: 'failed', error: reasonOf(answer.error) });
      return null;
    case 'pending':
      if (!run.deadlineAt || now < run.deadlineAt) return pauseOf(run, now);
      await timeOut(run);
      return null;
  }
}

/** A bad connection says nothing about the checks: the run goes on, and the deadline limits it. */
async function ask(run: IValidationRun, pullRequest: IPullRequest): Promise<RunnerPollResult> {
  try {
    const { runner, input } = await reachRunner(run, pullRequest);
    return await runner.poll({ ...input, externalRunId: run.externalRunId });
  } catch (err) {
    if (isRefusal(err)) return { state: 'failed', error: reasonOf(err) };
    logger.warn({ err, validationRunId: String(run._id) }, 'the runner could not be asked');
    return { state: 'pending' };
  }
}

/** Short checks are noticed soon, and a long run is not asked hundreds of times. */
function pauseOf({ startedAt, deadlineAt }: IValidationRun, now: Date): number {
  const elapsed = now.getTime() - (startedAt ?? now).getTime();
  const pause = Math.min(LONGEST_PAUSE_MS, Math.max(SHORTEST_PAUSE_MS, elapsed / 6));
  const left = deadlineAt ? deadlineAt.getTime() - now.getTime() : pause;
  return Math.round(Math.max(1_000, Math.min(pause, left)));
}

/** Also for a run whose results were accepted by a process that died before it had stored them. */
export const timeOut = (run: IValidationRun): Promise<void> =>
  endAndAssess(run, {
    status: 'timed_out',
    error: silenceOf(run),
    mayReplace: ['queued', 'running', 'completed', 'timed_out'],
  });

function silenceOf({ startedAt, deadlineAt }: IValidationRun): string {
  if (!startedAt || !deadlineAt) {
    return 'The checks were never started, because the job that starts them was lost. Run the analysis again';
  }
  const minutes = Math.max(1, Math.round((deadlineAt.getTime() - startedAt.getTime()) / 60_000));
  return `The runner sent no result within ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/**
 * GitHub says that a workflow has ended. This is only a reason to look now: which execution counts
 * and what it found is read from GitHub itself. False when the run is unknown in this repository.
 */
export async function handleRunnerCompleted(input: RunnerCompletedInput): Promise<boolean> {
  const { repositoryId, correlationId, externalRunId, htmlUrl } = input;
  const run = await ValidationRun.findOne({ correlationId }).lean<IValidationRun>();
  if (!run) return false;
  const { organizationId, pullRequestId } = run;
  const isOwn = await PullRequest.exists({ _id: pullRequestId, organizationId, repositoryId });
  if (!isOwn) return false;
  if (run.finishedAt) return true;
  await rememberReference(run, {
    externalRunId: String(externalRunId),
    externalRunUrl: htmlUrl,
  });
  await queueIngest(run, String(externalRunId));
  return true;
}
