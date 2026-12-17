import { providers } from '../../context';
import { PullRequest, Release, Repository, type IRepository } from '../../db/models';
import { unprocessable } from '../../lib/errors';
import { inspectLocalRepository } from '../../providers/source/localRepository';
import { recordAudit } from '../audit/service';
import { getGithubToken } from '../integrations/access';
import { sourceFor } from '../projects/repoModels';

/**
 * Compares a stored repository with where it lives, before it is read. On GitHub it may have been
 * renamed, or have another default branch. `repoKey` never changes: it is part of every node id and
 * of the evidence of earlier analyses.
 */

type Location = Pick<
  IRepository,
  'fullName' | 'owner' | 'name' | 'defaultBranch' | 'htmlUrl' | 'githubRepoId'
>;

export async function refreshRepository(repository: IRepository): Promise<IRepository> {
  const current =
    repository.provider === 'github'
      ? await locateOnGitHub(repository)
      : await locateLocally(repository);
  const changed = (Object.keys(current) as (keyof Location)[]).filter(
    (key) => current[key] !== repository[key],
  );
  if (changed.length === 0) return repository;
  // Only one of two overlapping rebuilds finds the old values, so the change is recorded once.
  const result = await Repository.updateOne(
    {
      _id: repository._id,
      organizationId: repository.organizationId,
      fullName: repository.fullName,
      defaultBranch: repository.defaultBranch,
    },
    { $set: current },
  );
  const refreshed = { ...repository, ...current };
  if (result.modifiedCount === 1) await recordMove(repository, refreshed);
  return refreshed;
}

const locationOf = (repository: IRepository): Location => {
  const { fullName, owner, name, defaultBranch, htmlUrl, githubRepoId } = repository;
  return { fullName, owner, name, defaultBranch, htmlUrl, githubRepoId };
};

async function locateOnGitHub(repository: IRepository): Promise<Location> {
  const token = await getGithubToken(repository.organizationId);
  // The source provider reports the missing token as soon as something is read.
  if (!token) return locationOf(repository);
  const remote = await providers().github(token).getRepository(repository.owner, repository.name);
  if (repository.githubRepoId !== null && repository.githubRepoId !== remote.id) {
    // Reading on would silently replace the code of one repository with that of another.
    throw unprocessable(
      `GitHub now has a different repository under the name ${repository.fullName}. Disconnect it and connect the right one.`,
    );
  }
  const [owner = repository.owner, name = repository.name] = remote.fullName.split('/');
  return {
    fullName: remote.fullName,
    owner,
    name,
    defaultBranch: remote.defaultBranch,
    htmlUrl: remote.htmlUrl,
    githubRepoId: remote.id,
  };
}

/** The branch stays the one that was connected, also while another one is checked out. */
async function locateLocally(repository: IRepository): Promise<Location> {
  const { defaultBranch } = repository;
  const { source, ref } = await sourceFor(repository);
  try {
    await source.resolveRef(ref, defaultBranch);
    return locationOf(repository);
  } catch (err) {
    const folder = await inspectLocalRepository(repository.localPath ?? '').catch(() => null);
    if (!folder || folder.defaultBranch === defaultBranch) throw err;
    return { ...locationOf(repository), defaultBranch: folder.defaultBranch };
  }
}

async function recordMove(before: IRepository, after: IRepository): Promise<void> {
  const { _id, organizationId } = before;
  const isRenamed = before.fullName !== after.fullName;
  const isBranchNew = before.defaultBranch !== after.defaultBranch;
  if (!isRenamed && !isBranchNew) return;
  if (isRenamed) {
    const label = { $set: { repoFullName: after.fullName } };
    const own = { organizationId, repositoryId: _id };
    // A new label is no activity, and the lists are ordered by activity.
    await Promise.all([
      PullRequest.updateMany(own, label, { timestamps: false }),
      Release.updateMany(own, label, { timestamps: false }),
    ]);
  }
  await recordAudit({
    organizationId,
    action: 'repository.updated',
    actor: { type: 'system', id: null, name: null },
    target: { type: 'repository', id: String(_id) },
    metadata: {
      repository: after.fullName,
      changed: [...(isRenamed ? ['name'] : []), ...(isBranchNew ? ['defaultBranch'] : [])],
      ...(isRenamed ? { previousName: before.fullName } : {}),
      ...(isBranchNew
        ? { previousBranch: before.defaultBranch, defaultBranch: after.defaultBranch }
        : {}),
    },
  });
}
