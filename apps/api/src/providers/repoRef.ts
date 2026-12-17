import type { IRepository } from '../db/models';
import type { RepoRef } from './types';

/** Build a provider-neutral reference from a stored repository and an (optional) decrypted token. */
export function toRepoRef(
  repo: Pick<
    IRepository,
    'provider' | 'repoKey' | 'fullName' | 'owner' | 'name' | 'defaultBranch' | 'localPath'
  >,
  token?: string | null,
): RepoRef {
  return {
    provider: repo.provider,
    repoKey: repo.repoKey,
    fullName: repo.fullName,
    owner: repo.owner,
    name: repo.name,
    defaultBranch: repo.defaultBranch,
    localPath: repo.localPath,
    token: token ?? null,
  };
}
