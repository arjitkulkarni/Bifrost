import type { PullRequestSummaryDTO } from '@bifrost/shared';
import { PullRequest, Repository, type IPullRequest, type IRepository } from '../../db/models';
import { conflict, notFound } from '../../lib/errors';
import { toPullRequestSummaryDTO } from './mappers';

/** Reading and checking single rows, shared by everything that changes a pull request. */

type Owned = Pick<IPullRequest, '_id' | 'organizationId'>;

export async function repositoryOf(
  pullRequest: Owned & Pick<IPullRequest, 'number' | 'repoFullName' | 'repositoryId'>,
): Promise<IRepository> {
  const repository = await Repository.findOne({
    _id: pullRequest.repositoryId,
    organizationId: pullRequest.organizationId,
  }).lean<IRepository>();
  if (repository) return repository;
  throw conflict(
    `${pullRequest.repoFullName} is no longer connected. Connect it again to work on pull request #${pullRequest.number}.`,
  );
}

export function assertOpen(pullRequest: Pick<IPullRequest, 'number' | 'githubState'>): void {
  if (pullRequest.githubState === 'open') return;
  throw conflict(
    `Pull request #${pullRequest.number} is ${pullRequest.githubState}. Only open pull requests can change.`,
  );
}

/** The row as it is now, after the pipeline or somebody else has changed it. */
export async function loadSummary({ _id, organizationId }: Owned): Promise<PullRequestSummaryDTO> {
  const pullRequest = await PullRequest.findOne({ _id, organizationId }).lean<IPullRequest>();
  if (!pullRequest) throw notFound('Pull request');
  return toPullRequestSummaryDTO(pullRequest);
}
