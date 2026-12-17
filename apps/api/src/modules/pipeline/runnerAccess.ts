import { providers } from '../../context';
import {
  Repository,
  ValidationRun,
  type IPullRequest,
  type IRepository,
  type IValidationRun,
} from '../../db/models';
import { PermanentJobError } from '../../jobs/types';
import { runnerAvailability } from '../../providers/runners/availability';
import type { RunnerDispatchInput, ValidationRunner } from '../../providers/types';
import { sourceFor } from '../projects/repoModels';
import { isLasting, notConnected } from './failures';
import { buildRunnerRequest } from './runnerRequest';

/** Reaching the runner of a run, and remembering under which number it works. */

/** The runner refuses, and asking again would not change that. The message says what would. */
export class RunnerRefusal extends Error {}

export interface RunnerAccess {
  runner: ValidationRunner;
  input: RunnerDispatchInput;
}

export async function findRepository(
  pullRequest: Pick<IPullRequest, 'organizationId' | 'repositoryId' | 'repoFullName'>,
): Promise<IRepository> {
  const { organizationId, repositoryId } = pullRequest;
  const repository = await Repository.findOne({
    _id: repositoryId,
    organizationId,
  }).lean<IRepository>();
  if (!repository) throw notConnected(pullRequest);
  return repository;
}

/**
 * Asked again before every contact: between the analysis and this step somebody may have switched
 * the runner off or removed the token.
 */
export async function reachRunner(
  run: IValidationRun,
  pullRequest: IPullRequest,
): Promise<RunnerAccess> {
  const repository = await findRepository(pullRequest);
  const { ref } = await sourceFor(repository);
  const availability = runnerAvailability(repository, {
    hasToken: Boolean(ref.token),
    fromFork: pullRequest.fromFork,
  });
  if (!availability.available) throw new RunnerRefusal(availability.reason);
  return {
    runner: providers().runner(availability.kind),
    input: {
      runId: String(run._id),
      correlationId: run.correlationId,
      repo: ref,
      headRef: pullRequest.headBranch,
      headSha: run.headSha,
      request: run.runnerRequest ?? buildRunnerRequest(run).request,
      workflowFile: repository.runner.workflowFile,
    },
  };
}

export const isRefusal = (err: unknown): boolean =>
  err instanceof RunnerRefusal || err instanceof PermanentJobError || isLasting(err);

interface Reference {
  externalRunId?: string | null;
  externalRunUrl?: string | null;
}

/** The first number stays: results count only for the execution that was found first. */
export async function rememberReference(
  run: Pick<IValidationRun, '_id' | 'organizationId'>,
  { externalRunId, externalRunUrl }: Reference,
): Promise<void> {
  if (!externalRunId) return;
  await ValidationRun.updateOne(
    {
      _id: run._id,
      organizationId: run.organizationId,
      externalRunId: { $in: [null, externalRunId] },
    },
    {
      $set: {
        externalRunId,
        ...(webAddress(externalRunUrl) ? { externalRunUrl: webAddress(externalRunUrl) } : {}),
      },
    },
  );
}

/** Shown as a link, so nothing but a web address may be in it, and no password either. */
export function webAddress(text: string | null | undefined): string | null {
  if (!text || !URL.canParse(text)) return null;
  const url = new URL(text);
  url.username = '';
  url.password = '';
  return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
}
