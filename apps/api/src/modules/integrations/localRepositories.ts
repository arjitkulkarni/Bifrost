import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { LocalRepositoryDTO } from '@bifrost/shared';
import { getConfig } from '../../config/env';

/**
 * The repositories below LOCAL_REPOS_ROOT, stored as owner/name, so that somebody who tries Bifröst
 * on their own computer can choose one instead of typing a path. Nothing else of the disk is listed.
 */

const MAX_LISTED = 100;
/** The names that can be connected, see connectRepositorySchema. Leaves out hidden folders. */
const USABLE_NAME = /^[\w-][\w.-]*$/;

export async function listLocalRepositories(): Promise<LocalRepositoryDTO[]> {
  const { ALLOW_LOCAL_REPOS, LOCAL_REPOS_ROOT } = getConfig();
  if (!ALLOW_LOCAL_REPOS || !LOCAL_REPOS_ROOT) return [];
  const root = LOCAL_REPOS_ROOT;
  const found: LocalRepositoryDTO[] = [];
  for (const owner of await foldersIn(root)) {
    for (const name of await foldersIn(path.join(root, owner))) {
      const localPath = path.join(root, owner, name);
      // A file instead of a folder in a worktree.
      const isRepository = await stat(path.join(localPath, '.git')).catch(() => null);
      if (isRepository) found.push({ fullName: `${owner}/${name}`, localPath });
      if (found.length === MAX_LISTED) return found;
    }
  }
  return found;
}

/** Links are left out, because they can lead out of the root. A folder that is gone has none. */
async function foldersIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory() && USABLE_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}
