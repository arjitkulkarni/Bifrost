import { useMemo, useSyncExternalStore } from 'react';
import { STORAGE_KEY } from '@/data/store';
import { workspace } from '@/data/workspace';

/** What this browser keeps for the sample workspace, as the store wrote it. */
export interface StoredChanges {
  bytes: number;
  /** When the sample data was built. Dates in the workspace are relative to this moment. */
  anchor: string | null;
  /** Names of whole collections that differ from the original data. */
  collections: string[];
  /** How many pull requests differ. */
  pulls: number;
}

const NOTHING: StoredChanges = { bytes: 0, anchor: null, collections: [], pulls: 0 };

function read(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    // Blocked site data: the workspace then lives in memory only.
    return null;
  }
}

function parse(raw: string | null): StoredChanges {
  if (!raw) return NOTHING;
  try {
    const value = JSON.parse(raw) as {
      anchor: string;
      collections: Record<string, unknown>;
      pulls: Record<string, unknown>;
    };
    return {
      bytes: new Blob([raw]).size,
      anchor: value.anchor,
      collections: Object.keys(value.collections),
      pulls: Object.keys(value.pulls).length,
    };
  } catch {
    return NOTHING;
  }
}

/** Follows the store, so the numbers move as soon as something in the workspace changes. */
export function useStoredChanges(): StoredChanges {
  const raw = useSyncExternalStore(workspace.subscribe, read);
  return useMemo(() => parse(raw), [raw]);
}
