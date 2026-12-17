import { setTimeout as pause } from 'node:timers/promises';
import type { FileChange, RepoModel } from '@bifrost/engine';
import { nodeId, type EvidenceDraft } from '@bifrost/shared';
import {
  Repository,
  type IChangeAnalysis,
  type IPullRequest,
  type IRepository,
} from '../../db/models';
import { mapLimited } from '../../providers/source/mapLimited';
import type { RepoRef, SourceProvider } from '../../providers/types';
import { loadRepoModel, sourceFor } from '../projects/repoModels';
import { explainRepositoryError } from '../projects/repositoryErrors';
import { isLasting, notConnected, repositoryFailure, sentence } from './failures';

/**
 * Reads the code an analysis compares: the pull request's repository where it started and where it
 * is now, and every other repository of the project at its default branch.
 */

/** Each repository is downloaded and unpacked in memory. */
const PARALLEL_READS = 3;
const RETRY_AFTER_MS = 500;

export interface SourceAccess {
  source: SourceProvider;
  ref: RepoRef;
}

export interface ProjectCode {
  repository: IRepository;
  access: SourceAccess;
  /**
   * The commit the pull request started from. Compared with the base branch as it is today, work
   * of other people that arrived there since would look as if this pull request removed it.
   */
  startSha: string;
  changes: FileChange[];
  base: RepoModel;
  head: RepoModel;
  others: RepoModel[];
  unread: UnreadRepository[];
  snapshots: IChangeAnalysis['snapshots'];
}

export interface UnreadRepository {
  repoKey: string;
  /** Ends with a full stop and says what to do where somebody can do something. */
  reason: string;
}

export async function readProjectCode(pullRequest: IPullRequest): Promise<ProjectCode> {
  const { organizationId, projectId, repositoryId, baseSha, headSha } = pullRequest;
  const repositories = await Repository.find({ organizationId, projectId })
    .sort({ repoKey: 1 })
    .lean<IRepository[]>();
  const repository = repositories.find((row) => row._id.equals(repositoryId));
  if (!repository) throw notConnected(pullRequest);
  const [own, others] = await Promise.all([
    readOwnCode(repository, baseSha, headSha),
    mapLimited(
      repositories.filter((row) => row !== repository),
      PARALLEL_READS,
      readDefaultBranch,
    ),
  ]);
  return {
    repository,
    ...own,
    others: others.flatMap((other) => ('model' in other ? [other.model] : [])),
    unread: others.flatMap((other) => ('reason' in other ? [other] : [])),
    snapshots: [
      ...others.map((other) => other.snapshot),
      snapshotOf(repository, pullRequest.headBranch, headSha),
    ].sort((a, b) => (a.repoKey < b.repoKey ? -1 : 1)),
  };
}

/** Nothing can be said without this code, so a failure ends the attempt with the reason. */
async function readOwnCode(repository: IRepository, baseSha: string, headSha: string) {
  try {
    const access = await sourceFor(repository);
    const { source, ref } = access;
    const startSha = await source.mergeBase(ref, baseSha, headSha);
    const [changes, base, head] = await Promise.all([
      source.getChangedFiles(ref, startSha, headSha),
      loadRepoModel(repository, startSha),
      loadRepoModel(repository, headSha),
    ]);
    return { access, startSha, changes, base, head };
  } catch (err) {
    throw repositoryFailure(repository, err);
  }
}

type Reading = { snapshot: IChangeAnalysis['snapshots'][number] } & (
  { model: RepoModel } | UnreadRepository
);

/**
 * The rest of the project is worth an answer even if one repository cannot be read. A short
 * interruption gets a second chance first, because the gap would hold the pull request back.
 */
async function readDefaultBranch(repository: IRepository): Promise<Reading> {
  const { repoKey, defaultBranch } = repository;
  const read = async (): Promise<Reading> => {
    const { source, ref } = await sourceFor(repository);
    const sha = await source.resolveRef(ref, defaultBranch);
    const model = await loadRepoModel(repository, sha);
    return { model, snapshot: snapshotOf(repository, defaultBranch, sha) };
  };
  try {
    return await read().catch(async (err: unknown) => {
      if (isLasting(err)) throw err;
      await pause(RETRY_AFTER_MS);
      return read();
    });
  } catch (err) {
    const reason = sentence(explainRepositoryError(repository, err));
    return { repoKey, reason, snapshot: snapshotOf(repository, defaultBranch, null) };
  }
}

const snapshotOf = (
  { _id, repoKey }: IRepository,
  branch: string,
  sha: string | null,
): IChangeAnalysis['snapshots'][number] => ({ repositoryId: _id, repoKey, branch, sha });

export const unreadLimitation = ({ repoKey, reason }: UnreadRepository): string =>
  `${repoKey} could not be read, so it is not known whether it uses what this pull request changes. ${reason}`;

/** Required, because a consumer in that repository could break without anybody seeing it. */
export const unreadEvidence = (
  { repoKey, reason }: UnreadRepository,
  prRepoKey: string,
): EvidenceDraft => ({
  key: `impact:load:${repoKey}`,
  category: 'impact',
  checkName: 'Repository access',
  status: 'unknown',
  severity: 'high',
  required: true,
  title: `${repoKey} could not be read`,
  summary: `${repoKey} belongs to the same project as ${prRepoKey}. Its code was not available, so nobody knows whether it uses an endpoint that this pull request changes. ${reason} Run the analysis again after that.`,
  executor: 'static',
  source: { repoKey },
  details: { changedNodes: 0, affectedNodes: 0, repositories: [repoKey], unresolved: [] },
  relatedNodeIds: [nodeId.repository(repoKey)],
  reproduce: {
    description: `Open the project settings and synchronise ${repoKey}. The result shows whether it can be read.`,
  },
});
