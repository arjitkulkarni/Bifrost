import { buildDependencyGraph, computeImpact } from '@bifrost/engine';
import { providers } from '../../context';
import { Component, Project, Repository, type IProject, type IRepository } from '../../db/models';
import { logger } from '../../lib/logger';
import { toObjectId } from '../../lib/validation';
import { mapLimited } from '../../providers/source/mapLimited';
import { redactDeep } from '../ai/redact';
import { requestReassessment } from '../pipeline/service';
import { loadRepository, sourceFor, type LoadedRepository } from '../projects/repoModels';
import { explainRepositoryError } from '../projects/repositoryErrors';
import { carryOver } from './carryOver';
import { deleteOrphanedComponents, syncComponents } from './componentSync';
import { NO_REPOSITORIES } from './mappers';
import { refreshRepository } from './refresh';
import {
  deleteGenerations,
  newGeneration,
  readGeneration,
  swapGeneration,
  writeGeneration,
  type ProjectRef,
} from './store';

/**
 * Rebuilds the dependency graph of a project from the default branches of its repositories.
 *
 * Two rebuilds may overlap, and people connect, disconnect and delete things meanwhile. So nothing
 * is taken for granted: the new graph only becomes current if no other one did since this rebuild
 * started, and whoever finds out that the world moved on starts again.
 */

export interface GraphSyncResult {
  generation: number;
  repositories: number;
  /** Full names of repositories that could not be read. The graph says so in its limitations. */
  failed: string[];
}

type SyncedProject = Pick<
  IProject,
  '_id' | 'organizationId' | 'graphGeneration' | 'graphSnapshots'
>;

type Reading =
  | { repository: IRepository; sha: string; loaded: LoadedRepository }
  | { repository: IRepository; failure: string };

type Success = Extract<Reading, { sha: string }>;
type Failure = Extract<Reading, { failure: string }>;

/** Each repository is downloaded and unpacked in memory. */
const PARALLEL_READS = 3;
const MAX_ATTEMPTS = 5;

const isSuccess = (reading: Reading): reading is Success => 'sha' in reading;
const isFailure = (reading: Reading): reading is Failure => 'failure' in reading;

/** Reads every repository at its default branch and replaces the stored graph in one step. */
export async function syncProjectGraph(projectId: string): Promise<GraphSyncResult> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const project = await Project.findById(toObjectId(projectId))
      .select('organizationId graphGeneration graphSnapshots')
      .lean<SyncedProject>();
    // Deleted while the job was waiting: there is nothing left to do.
    if (!project) return { generation: 0, repositories: 0, failed: [] };
    const result = await rebuild(project);
    if (result) return result;
  }
  throw new Error('The dependency graph kept changing while it was rebuilt');
}

/** Null when something else changed the project meanwhile, so that this result is out of date. */
async function rebuild(project: SyncedProject): Promise<GraphSyncResult | null> {
  const ref = { organizationId: project.organizationId, projectId: project._id };
  const repositories = await Repository.find(ref).sort({ repoKey: 1 }).lean<IRepository[]>();
  const readings = await mapLimited(repositories, PARALLEL_READS, readRepository);
  const { graph, snapshots, limitations } = await combine(project, ref, readings);

  const generation = newGeneration(project.graphGeneration);
  await writeGeneration(ref, generation, graph);
  const isCurrent = await swapGeneration(ref, project.graphGeneration, {
    graphGeneration: generation,
    graphGeneratedAt: providers().now(),
    graphSnapshots: snapshots,
    graphLimitations: limitations,
  });
  if (!isCurrent) {
    await deleteGenerations(ref, { only: generation });
    return null;
  }
  await deleteGenerations(ref, { before: generation });
  await storeReadings(ref, readings);
  if (!(await isStillCurrent(ref, generation))) return null;
  return {
    generation,
    repositories: repositories.length,
    failed: readings.filter(isFailure).map((r) => r.repository.fullName),
  };
}

async function readRepository(stored: IRepository): Promise<Reading> {
  let repository = stored;
  try {
    repository = await refreshRepository(stored);
    const { source, ref } = await sourceFor(repository);
    const sha = await source.resolveRef(ref, repository.defaultBranch);
    return { repository, sha, loaded: await loadRepository(repository, sha) };
  } catch (err) {
    const failure = explainRepositoryError(repository, err);
    logger.warn({ repositoryId: String(stored._id), failure }, 'repository could not be read');
    return { repository, failure };
  }
}

async function combine(project: SyncedProject, ref: ProjectRef, readings: Reading[]) {
  const successes = readings.filter(isSuccess);
  const failures = readings.filter(isFailure);
  const built = buildDependencyGraph(successes.map((r) => r.loaded.model)).graph;
  const unreadable = new Set(failures.map((r) => r.repository.repoKey));
  const { graph, carried } =
    failures.length > 0 && project.graphGeneration > 0
      ? carryOver(built, await readGeneration(ref, project.graphGeneration), unreadable)
      : { graph: built, carried: new Set<string>() };

  const snapshots: Record<string, string> = {};
  for (const { repository, sha } of successes) snapshots[repository.repoKey] = sha;
  for (const key of carried) {
    const sha = project.graphSnapshots?.[key];
    if (sha) snapshots[key] = sha;
  }
  const limitations = [
    ...(readings.length === 0 ? [NO_REPOSITORIES] : []),
    ...failures.map((r) => describeFailure(r, carried, snapshots)),
    ...successes.flatMap(describeReplaced),
    // Without a change, only the gaps of the graph itself are listed.
    ...computeImpact(graph, []).limitations,
  ];
  return { graph, snapshots, limitations: [...new Set(limitations)] };
}

function describeFailure(
  { repository, failure }: Failure,
  carried: ReadonlySet<string>,
  snapshots: Record<string, string>,
): string {
  const name = repository.fullName;
  if (!carried.has(repository.repoKey)) {
    return `${name} is missing from this graph, because it could not be read: ${failure}`;
  }
  const sha = snapshots[repository.repoKey];
  const as = sha ? `as it was at commit ${sha.slice(0, 7)}` : 'in an earlier state';
  return `${name} is shown ${as} and its connections may be out of date, because it could not be read: ${failure}`;
}

const describeReplaced = ({ repository, loaded }: Success): string[] =>
  loaded.replacedComponents.map(
    (key) =>
      `The component "${key}" of ${repository.fullName} is declared in bifrost.config.json and was also added by hand. The one added by hand is used.`,
  );

/** What the rebuild found out about each repository, stored after its graph became current. */
async function storeReadings(ref: ProjectRef, readings: Reading[]): Promise<void> {
  const now = providers().now();
  let isScoreAffected = false;
  for (const reading of readings) {
    const { _id, organizationId } = reading.repository;
    if (isFailure(reading)) {
      const failed = { $set: { lastSyncError: reading.failure } };
      await Repository.updateOne({ _id, organizationId }, failed);
      continue;
    }
    const { status, issues, config } = reading.loaded.configFile;
    const stored = await Repository.updateOne(
      { _id, organizationId },
      {
        $set: {
          lastSyncedAt: now,
          lastSyncError: null,
          // A command in the file can contain a secret as well.
          config: { status, issues, raw: redactDeep(config), fetchedSha: reading.sha },
        },
      },
    );
    if (stored.matchedCount === 0) continue; // disconnected meanwhile
    if (await syncComponents(reading.repository, reading.loaded.configFile)) isScoreAffected = true;
  }
  await deleteOrphanedComponents(ref);
  if (isScoreAffected) await requestReassessment(String(ref.projectId));
}

/**
 * A rebuild that was faster may have stored newer facts, which this one has just overwritten. And
 * a project that was deleted in the meantime must not leave anything behind.
 */
async function isStillCurrent(ref: ProjectRef, generation: number): Promise<boolean> {
  const { organizationId, projectId } = ref;
  const project = await Project.findOne({ _id: projectId, organizationId })
    .select('graphGeneration')
    .lean<Pick<IProject, 'graphGeneration'>>();
  if (project) return project.graphGeneration === generation;
  await Promise.all([deleteGenerations(ref, 'all'), Component.deleteMany(ref)]);
  return false;
}
