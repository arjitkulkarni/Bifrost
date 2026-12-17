import type { ProjectGraphDTO, RepositoryDTO } from '@bifrost/shared';
import { api } from '@/lib/api';

/**
 * The API reads repositories and rebuilds the graph in the background, and answers at once. This
 * file knows how to tell that such a rebuild is over.
 */

const STEP_MS = 1_000;
const GIVE_UP_MS = 45_000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface SyncedRepository extends RepositoryDTO {
  /** False when reading takes longer than anyone wants to look at a spinner. It goes on by itself. */
  finished: boolean;
}

/**
 * Asks for a synchronisation and waits for its outcome, so that a button stays busy until there is
 * something new to see. Null when the repository was disconnected meanwhile.
 */
export async function synchronise(
  projectId: string,
  repositoryId: string,
): Promise<SyncedRepository | null> {
  const project = `/projects/${encodeURIComponent(projectId)}`;
  const read = async () =>
    (await api.get<RepositoryDTO[]>(`${project}/repositories`)).find((r) => r.id === repositoryId);
  const rebuiltAt = async () => (await api.get<ProjectGraphDTO>(`${project}/graph`)).generatedAt;

  const old = await read();
  // A repository that fails again for the same reason looks just as before. The graph tells the
  // difference: it gets a new time with every rebuild, also when a repository could not be read.
  const oldGraph = old?.syncError ? await rebuiltAt() : null;
  await api.post(`${project}/repositories/${repositoryId}/sync`);

  let current = old;
  for (let waited = 0; waited < GIVE_UP_MS; waited += STEP_MS) {
    await wait(STEP_MS);
    current = await read();
    if (!current) return null;
    if (current.lastSyncedAt !== old?.lastSyncedAt || current.syncError !== old?.syncError)
      return { ...current, finished: true };
    if (old?.syncError && (await rebuiltAt()) !== oldGraph) {
      // The outcome of each repository is stored right after the graph.
      await wait(STEP_MS);
      current = await read();
      return current ? { ...current, finished: true } : null;
    }
  }
  return current ? { ...current, finished: false } : null;
}

// ── a graph that is about to change ──

/** When each repository had been read before the change. */
type Readings = ReadonlyMap<string, string | null>;

const expected = new Map<string, { since: number; before: Readings }>();

const LOSE_PATIENCE_MS = 60_000;
/** Two quick changes cause two rebuilds, so the first new reading is not the end of it at once. */
const SETTLE_MS = 6_000;

/**
 * Disconnecting a repository or editing a component rebuilds the graph a few seconds later. The
 * list of repositories is small and shows when that has happened, so it is read more often until
 * then. The graph itself can be large and is only fetched again when there is a new one.
 */
export function expectRebuild(
  projectId: string,
  before: readonly RepositoryDTO[] | undefined = [],
): void {
  const readings = new Map(before.map((r) => [r.id, r.lastSyncedAt]));
  expected.set(projectId, { since: Date.now(), before: readings });
}

export function isRebuildExpected(projectId: string, now: readonly RepositoryDTO[]): boolean {
  const entry = expected.get(projectId);
  if (!entry) return false;
  const isRebuilt = now.some((r) => r.lastSyncedAt !== entry.before.get(r.id));
  if (Date.now() - entry.since < (isRebuilt ? SETTLE_MS : LOSE_PATIENCE_MS)) return true;
  expected.delete(projectId);
  return false;
}
