import type { Types } from 'mongoose';
import type { ConnectRepositoryInput, RepositoryDTO } from '@bifrost/shared';
import { providers } from '../../context';
import {
  Component,
  PullRequest,
  Repository,
  type IPullRequest,
  type IRepository,
} from '../../db/models';
import { notFound } from '../../lib/errors';
import { runnerAvailability } from '../../providers/runners/availability';
import { getGithubToken } from '../integrations/access';
import {
  handlePullRequestClosed,
  requestGraphSync,
  requestReassessment,
} from '../pipeline/service';
import type { Caller } from './caller';
import { connectStored } from './connect';
import { findInterrupted, leaveGitHub } from './leaveGitHub';
import { toRepositoryDTO } from './mappers';
import { findProject } from './service';

/** The repositories of a project: listing, connecting, synchronising and disconnecting. */

type Id = Types.ObjectId;

export async function findRepository(
  organizationId: Id,
  projectId: Id,
  repositoryId: Id,
): Promise<IRepository> {
  const own = { _id: repositoryId, organizationId, projectId };
  const repository = await Repository.findOne(own).lean<IRepository>();
  if (!repository) throw notFound('Repository');
  return repository;
}

export async function listRepositories(
  organizationId: Id,
  projectId: Id,
): Promise<RepositoryDTO[]> {
  await findProject(organizationId, projectId);
  const repositories = await Repository.find({ organizationId, projectId })
    .sort({ fullName: 1, _id: 1 })
    .lean<IRepository[]>();
  return describe(organizationId, repositories);
}

/** Adds what is not stored with a repository, with one query per kind. */
async function describe(organizationId: Id, repositories: IRepository[]): Promise<RepositoryDTO[]> {
  const isTokenNeeded = repositories.some((repository) => repository.provider === 'github');
  const [token, counted] = await Promise.all([
    isTokenNeeded ? getGithubToken(organizationId) : null,
    Component.aggregate<{ _id: Id; count: number }>([
      { $match: { organizationId, repositoryId: { $in: repositories.map((r) => r._id) } } },
      { $group: { _id: '$repositoryId', count: { $sum: 1 } } },
    ]),
  ]);
  const components = new Map(counted.map((row) => [String(row._id), row.count]));
  return repositories.map((repository) =>
    toRepositoryDTO(repository, {
      components: components.get(String(repository._id)) ?? 0,
      runner: runnerAvailability(repository, { hasToken: token !== null, fromFork: false }),
    }),
  );
}

export async function connectRepository(
  caller: Caller,
  projectId: Id,
  input: ConnectRepositoryInput,
): Promise<RepositoryDTO> {
  const { organizationId } = caller;
  await findProject(organizationId, projectId);
  const { _id, provider, fullName } = await connectStored({ organizationId, projectId }, input);
  const target = { type: 'repository', id: _id } as const;
  await caller.audit('repository.connected', target, { repository: fullName, provider });
  await requestGraphSync(String(projectId));
  // Read again: the webhook was installed after the row was written.
  const repository = await findRepository(organizationId, projectId, _id);
  return (await describe(organizationId, [repository]))[0]!;
}

/** Reads the default branch again. The graph connects repositories, so all of them are rebuilt. */
export async function syncRepository(
  caller: Caller,
  projectId: Id,
  repositoryId: Id,
): Promise<void> {
  const { fullName } = await findRepository(caller.organizationId, projectId, repositoryId);
  await requestGraphSync(String(projectId));
  const target = { type: 'repository', id: repositoryId } as const;
  await caller.audit('graph.sync_requested', target, { repository: fullName });
}

/**
 * Ends the connection. Reports, releases and approvals are records of what happened and stay. Open
 * pull requests are closed here, because nobody will ever report their end: left open, they would
 * wait in every list for good.
 */
export async function disconnectRepository(
  caller: Caller,
  projectId: Id,
  repositoryId: Id,
): Promise<void> {
  const { organizationId } = caller;
  const repository = await findRepository(organizationId, projectId, repositoryId);
  const own = { organizationId, projectId, repositoryId };
  const interrupted = await findInterrupted(own);
  // First what can fail as a whole: as long as the repository is there, it can be tried again.
  await closePullRequests(caller, own);
  const left = await leaveGitHub(organizationId, [repository], interrupted);
  const removed = await Repository.deleteOne({ _id: repositoryId, organizationId, projectId });
  // One may have been opened while the others were closed.
  await closePullRequests(caller, own);
  const { deletedCount: components } = await Component.deleteMany(own);
  // Somebody else disconnected it at the same moment and has written the audit entry.
  if (removed.deletedCount === 0) return;
  await caller.audit(
    'repository.disconnected',
    { type: 'repository', id: repositoryId },
    { repository: repository.fullName, ...left },
  );
  await requestGraphSync(String(projectId));
  // A criticality that somebody had set no longer counts.
  if (components > 0) await requestReassessment(String(projectId));
}

async function closePullRequests(
  caller: Caller,
  own: Pick<IPullRequest, 'organizationId' | 'projectId' | 'repositoryId'>,
): Promise<void> {
  const open = await PullRequest.find({ ...own, githubState: 'open' })
    .select('_id')
    .lean<Pick<IPullRequest, '_id'>[]>();
  for (const { _id } of open) {
    await handlePullRequestClosed({
      pullRequestId: String(_id),
      merged: false,
      mergeSha: null,
      closedAt: providers().now(),
      actor: caller.actor,
    });
  }
}
