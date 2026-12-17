/**
 * Maps a file of a repository to the one graph node that represents it. Tests and migrations have
 * their own node kinds, so a file is never shown twice under two different ids.
 */
import { nodeId } from '@bifrost/shared';
import { testFilesOf } from '../checks/common';
import type { RepoModel } from '../types';
import { componentKeyForFile, toPosix } from '../util/paths';

export interface RepoFiles {
  kindOf(file: string): 'module' | 'testSuite' | 'migration';
  nodeFor(file: string): string;
  /** Key of the component that owns the file, when the repository config says so. */
  componentKeyOf(file: string): string | undefined;
  componentIdOf(file: string): string | undefined;
}

export function createRepoFiles(model: RepoModel): RepoFiles {
  const tests = testFilesOf(model);
  const migrations = new Set(model.migrations.map((m) => toPosix(m.file)));
  const owners = new Map<string, string | undefined>();
  for (const m of model.modules) owners.set(toPosix(m.file), m.componentKey);

  const kindOf: RepoFiles['kindOf'] = (file) => {
    const path = toPosix(file);
    if (migrations.has(path)) return 'migration';
    return tests.has(path) ? 'testSuite' : 'module';
  };
  // Glob matching is only needed for files that extraction did not model, such as SQL or CSS.
  const componentKeyOf: RepoFiles['componentKeyOf'] = (file) => {
    const path = toPosix(file);
    if (!owners.has(path)) owners.set(path, componentKeyForFile(model.config, path));
    return owners.get(path);
  };

  return {
    kindOf,
    componentKeyOf,
    nodeFor: (file) => nodeId[kindOf(file)](model.repoKey, toPosix(file)),
    componentIdOf: (file) => {
      const key = componentKeyOf(file);
      return key === undefined ? undefined : nodeId.component(model.repoKey, key);
    },
  };
}

/** One entry per repository; if a repository is listed twice, the first one in key order wins. */
export function repoFilesByKey(models: readonly RepoModel[]): Map<string, RepoFiles> {
  const files = new Map<string, RepoFiles>();
  for (const m of models) if (!files.has(m.repoKey)) files.set(m.repoKey, createRepoFiles(m));
  return files;
}
