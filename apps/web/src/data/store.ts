import { appendEntries } from './audit';
import { deriveAll } from './derive';
import { STORAGE_VERSION, parsePersisted, type Collections, type Persisted } from './persisted';
import type { AuditDraft, WorkspaceState } from './types';

/**
 * Holds the sample workspace in memory and persists what the visitor changed.
 *
 * - The seed is a pure function of its anchor time, so only the anchor and the changed records
 *   are written. Someone who changes nothing stores nothing, and always sees dates relative to
 *   today.
 * - Storage that is missing, full, corrupt or from another version never breaks the app: reading
 *   falls back to the seed and writing falls back to memory.
 * - Changes run one after another. Each one sees the result of the previous one, which the audit
 *   hash chain depends on.
 */

export const STORAGE_KEY = 'bf-workspace';

export interface Change<T> {
  state: WorkspaceState;
  result: T;
  audit?: AuditDraft[];
}

export interface StoreOptions {
  /** Defaults to localStorage. Null keeps everything in memory. */
  storage?: Storage | null;
  now?: () => number;
  /** Called once per load or reset, for work that has to resume. */
  onLoad?: (state: WorkspaceState) => void;
}

function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Reading the property throws when the browser blocks site data.
    return null;
  }
}

export type WorkspaceStore = ReturnType<typeof createWorkspaceStore>;

export function createWorkspaceStore(options: StoreOptions = {}) {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const now = options.now ?? Date.now;
  const listeners = new Set<() => void>();
  let seed: WorkspaceState | null = null;
  let current: WorkspaceState | null = null;
  let loading: Promise<WorkspaceState> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  function readPersisted(): Persisted | null {
    let raw: string | null | undefined;
    try {
      raw = storage?.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
    if (!raw) return null;
    const persisted = parsePersisted(raw);
    // Left in place, it would be reported as saved changes although none of it is in use.
    if (!persisted) clearStorage();
    return persisted;
  }

  async function buildFrom(persisted: Persisted | null): Promise<WorkspaceState> {
    // The seed is a separate chunk: pages that only import a hook do not pay for it up front.
    const { buildSeed } = await import('./seed');
    const built = buildSeed(persisted ? Date.parse(persisted.anchor) : now());
    // A stored log replaces the seeded one, so hashing the seeded one again would be wasted work.
    // The seed must not hold the stored log either: persist() leaves out whatever equals the seed,
    // and the next change that records nothing would then erase the log from storage.
    seed = persisted?.collections.audit
      ? built.state
      : {
          ...built.state,
          audit: await appendEntries(built.state.organization.id, [], built.audit, now),
        };
    if (!persisted) return seed;
    return { ...seed, ...persisted.collections, pulls: { ...seed.pulls, ...persisted.pulls } };
  }

  async function read(): Promise<WorkspaceState> {
    const persisted = readPersisted();
    try {
      const loaded = await buildFrom(persisted);
      // Every field can have the right type and still not fit together, such as a release without
      // its pull request. Deriving everything once finds that before a page does.
      if (persisted) deriveAll(loaded);
      return loaded;
    } catch (error) {
      if (!persisted) throw error;
      clearStorage();
      return buildFrom(null);
    }
  }

  function clearStorage() {
    try {
      storage?.removeItem(STORAGE_KEY);
    } catch {
      // Nothing to clean up when storage is blocked.
    }
  }

  function persist(state: WorkspaceState) {
    if (!storage || !seed) return;
    const collections: Partial<Record<keyof Collections, unknown>> = {};
    for (const key of Object.keys(state) as Array<keyof WorkspaceState>) {
      if (key !== 'anchor' && key !== 'pulls' && state[key] !== seed[key])
        collections[key] = state[key];
    }
    const original = seed.pulls;
    const pulls = Object.fromEntries(
      Object.entries(state.pulls).filter(([id, pull]) => pull !== original[id]),
    );
    const value: Persisted = {
      version: STORAGE_VERSION,
      anchor: state.anchor,
      collections: collections as Partial<Collections>,
      pulls,
    };
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(value));
    } catch {
      // Full or blocked storage: the session keeps working from memory.
    }
  }

  function load(): Promise<WorkspaceState> {
    loading ??= read().then(
      (state) => {
        current = state;
        options.onLoad?.(state);
        return state;
      },
      (error: unknown) => {
        // Usually the seed chunk that did not download. Forgetting the failed attempt is what
        // makes "Try again" on a page do something.
        loading = null;
        throw error;
      },
    );
    return loading;
  }

  async function getState(): Promise<WorkspaceState> {
    await load();
    return current!;
  }

  /** Runs after every earlier change. A change that throws rejects and leaves the state as it was. */
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work);
    queue = result.catch(() => undefined);
    return result;
  }

  function transact<T>(
    change: (state: WorkspaceState) => Change<T> | Promise<Change<T>>,
  ): Promise<T> {
    return enqueue(async () => {
      const { state, result, audit } = await change(await getState());
      current = audit?.length
        ? { ...state, audit: await appendEntries(state.organization.id, state.audit, audit, now) }
        : state;
      persist(current);
      notify();
      return result;
    });
  }

  function reset(): Promise<void> {
    return enqueue(async () => {
      clearStorage();
      loading = null;
      await load();
      notify();
    });
  }

  /** Another tab changed or reset the workspace. */
  function reload(): Promise<void> {
    return enqueue(async () => {
      current = await read();
      notify();
    });
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return { getState, transact, reset, reload, subscribe, now };
}
