import type {
  AnalysisCandidateDTO,
  LocalRepositoryDTO,
  ProjectDTO,
  PullRequestSummaryDTO,
  RepositoryDTO,
} from '@bifrost/shared';
import { api } from '@/lib/api';
import { WorkspaceError } from '../errors';
import { synchronise } from './sync';

/**
 * From an empty organisation to its first decisions in one go. Every step is an ordinary request
 * and skips what is there already, so trying again after a failure goes on where it stopped.
 */

export type ExampleStep = 'project' | 'repositories' | 'reading' | 'analysing';

export interface ExampleSetup {
  repositories: LocalRepositoryDTO[];
  /** Told when a step begins. */
  onStep?: (step: ExampleStep) => void;
}

const PROJECT = {
  name: 'Customer platform',
  description:
    'An API and the web app that reads it, to see how a change in one reaches the other.',
};

const LOOK_AGAIN_MS = 1_000;
const GIVE_UP_MS = 60_000;

export async function setUpExample({
  repositories,
  onStep,
}: ExampleSetup): Promise<{ projectId: string }> {
  onStep?.('project');
  const projects = await api.get<ProjectDTO[]>('/projects');
  const { id: projectId } =
    projects.find((p) => p.name === PROJECT.name) ??
    (await api.post<ProjectDTO>('/projects', PROJECT));

  onStep?.('repositories');
  const path = `/projects/${projectId}/repositories`;
  const before = await api.get<RepositoryDTO[]>(path);
  for (const { fullName, localPath } of repositories)
    if (!before.some((r) => r.fullName === fullName))
      await api.post<RepositoryDTO>(path, { provider: 'local', fullName, localPath });

  // An analysis compares a branch with the dependency graph, so the graph has to be there first.
  onStep?.('reading');
  // A reading that failed is not repeated by itself, and its old reason would end this attempt too.
  const failed = before.find((r) => r.syncError);
  if (failed) await synchronise(projectId, failed.id);
  const connected = await untilRead(() => api.get<RepositoryDTO[]>(path));

  onStep?.('analysing');
  for (const { id: repositoryId } of connected) {
    const branches = await api.get<AnalysisCandidateDTO[]>(`${path}/${repositoryId}/candidates`);
    for (const { headRef, title } of branches.filter((b) => b.pullRequestId === null))
      await api.post<PullRequestSummaryDTO>('/pull-requests/analyse', {
        repositoryId,
        headRef,
        title,
      });
  }
  return { projectId };
}

/** Resolves when every repository was read once. */
async function untilRead(read: () => Promise<RepositoryDTO[]>): Promise<RepositoryDTO[]> {
  for (let waited = 0; waited < GIVE_UP_MS; waited += LOOK_AGAIN_MS) {
    const repositories = await read();
    const failed = repositories.find((r) => r.syncError);
    if (failed) throw new WorkspaceError('invalid', `${failed.fullName}: ${failed.syncError}`);
    if (repositories.every((r) => r.lastSyncedAt)) return repositories;
    await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
  }
  throw new WorkspaceError(
    'invalid',
    'Reading the repositories takes longer than expected. Try again in a minute to go on from here.',
  );
}
