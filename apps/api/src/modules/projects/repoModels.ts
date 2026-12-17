import { createHash } from 'node:crypto';
import { extractRepoModel, type RepoModel } from '@bifrost/engine';
import { canonicalJson } from '@bifrost/shared';
import { providers } from '../../context';
import { Component, type IRepository } from '../../db/models';
import { toRepoRef } from '../../providers/repoRef';
import type { RepoRef, SourceProvider } from '../../providers/types';
import { getGithubToken } from '../integrations/access';
import { pathProblem } from './componentPaths';
import {
  describeIssues,
  readConfigFile,
  sanitizeConfig,
  withManualComponents,
  type ConfigFile,
  type ManualComponent,
} from './repoConfig';

/**
 * Reading repositories: snapshot and extraction at one commit.
 *
 * A commit never changes, so its model can be reused: by the graph, by the analysis of several pull
 * requests and by the retry of a job. Only a few are kept, because a model of a large repository
 * takes a lot of memory.
 */

export { sanitizeConfig };

/** What is needed to reach a stored repository. */
export type RepositoryRow = Pick<
  IRepository,
  | '_id'
  | 'organizationId'
  | 'provider'
  | 'repoKey'
  | 'fullName'
  | 'owner'
  | 'name'
  | 'defaultBranch'
  | 'localPath'
>;

/** A model together with what the synchronisation stores about the config file. */
export interface LoadedRepository {
  model: RepoModel;
  configFile: ConfigFile;
  /** Keys that are declared in the file and were created by hand; the latter are used. */
  replacedComponents: string[];
}

const MAX_MODELS = 24;
const models = new Map<string, Promise<LoadedRepository>>();

/** The provider for a repository and a reference that carries the organisation's token. */
export async function sourceFor(
  repository: RepositoryRow,
): Promise<{ source: SourceProvider; ref: RepoRef }> {
  const token =
    repository.provider === 'github' ? await getGithubToken(repository.organizationId) : null;
  return {
    source: providers().source(repository.provider),
    ref: toRepoRef(repository, token),
  };
}

/** Snapshot and extraction at one commit, remembered for a while. Never change the returned model. */
export async function loadRepoModel(repository: RepositoryRow, sha: string): Promise<RepoModel> {
  return (await loadRepository(repository, sha)).model;
}

export async function loadRepository(
  repository: RepositoryRow,
  sha: string,
): Promise<LoadedRepository> {
  const manual = await manualComponents(repository);
  // Components that are added or edited by hand change the model of the same commit.
  const added = createHash('sha256').update(canonicalJson(manual)).digest('hex');
  return remember(`${String(repository._id)}@${sha}:${added}`, () =>
    readRepository(repository, sha, manual),
  );
}

/** Forgets every model. For tests. */
export const clearModelCache = (): void => models.clear();

/** Two callers that ask for the same commit at the same time share one download. */
function remember(key: string, load: () => Promise<LoadedRepository>): Promise<LoadedRepository> {
  const known = models.get(key);
  if (known) {
    // Moved to the end, because the first one is the next to go.
    models.delete(key);
    models.set(key, known);
    return known;
  }
  const loading = load();
  models.set(key, loading);
  loading.catch(() => {
    // The next caller tries again instead of getting an old error.
    if (models.get(key) === loading) models.delete(key);
  });
  for (const oldest of models.keys()) {
    if (models.size <= MAX_MODELS) break;
    models.delete(oldest);
  }
  return loading;
}

async function manualComponents(repository: RepositoryRow): Promise<ManualComponent[]> {
  const rows = await Component.find({
    organizationId: repository.organizationId,
    repositoryId: repository._id,
    source: 'manual',
  })
    .sort({ componentKey: 1 })
    .select('-_id componentKey name kind paths criticality')
    .lean<ManualComponent[]>();
  return rows.filter((row) => row.paths.every((path) => pathProblem(path) === null));
}

async function readRepository(
  repository: RepositoryRow,
  sha: string,
  manual: ManualComponent[],
): Promise<LoadedRepository> {
  const { source, ref } = await sourceFor(repository);
  const snapshot = await source.getSnapshot(ref, sha);
  const configFile = readConfigFile(snapshot.files);
  // An invalid file leaves the checks and the other components unknown. The engine has to say so,
  // which it only does when it reads the file itself.
  const combined =
    manual.length > 0 && configFile.status !== 'invalid'
      ? withManualComponents(configFile.config, manual)
      : null;
  const model = extractRepoModel(snapshot, combined ? { configOverride: combined.config } : {});
  return {
    model: { ...model, config: model.config && sanitizeConfig(model.config) },
    configFile: acceptedBy(model, configFile),
    replacedComponents: combined?.replaced ?? [],
  };
}

/** The engine also refuses files that match the schema, for example because of a path pattern. */
function acceptedBy(model: RepoModel, configFile: ConfigFile): ConfigFile {
  if (configFile.status !== 'valid' || model.config) return configFile;
  const issues = model.diagnostics.filter((d) => d.code === 'config_invalid').map((d) => d.message);
  return { status: 'invalid', issues: describeIssues(issues), config: null };
}
