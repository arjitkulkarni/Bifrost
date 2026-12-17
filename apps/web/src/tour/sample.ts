import { STORAGE_KEY } from '@/data/store';
import { workspace } from '@/data/workspace';
import { updateTour, type TourSession } from './session';

/**
 * A tour starts with untouched sample data, or its first step might already be done. Whatever the
 * visitor had changed before is put aside and can come back.
 */

const BEFORE_KEY = 'bf-tour-before';
const NOTHING_CHANGED = '';

function readBefore(): string | null {
  try {
    return sessionStorage.getItem(BEFORE_KEY);
  } catch {
    return null;
  }
}

function putAside(): void {
  // A second tour right after the first one keeps what was there before the first.
  if (readBefore() !== null) return;
  try {
    sessionStorage.setItem(BEFORE_KEY, localStorage.getItem(STORAGE_KEY) ?? NOTHING_CHANGED);
  } catch {
    // Blocked or full storage. The changes of the visitor were then never stored either.
  }
}

/** Once the tour is over, what is in the workspace belongs to the visitor again. */
export function forgetBefore(): void {
  try {
    sessionStorage.removeItem(BEFORE_KEY);
  } catch {
    // Nothing was put aside.
  }
}

let running: { startedAt: number; work: Promise<void> } | null = null;

/** Safe to call twice for the same tour, which React does during development. */
export function prepareSample({ startedAt }: TourSession): Promise<void> {
  if (running?.startedAt === startedAt) return running.work;
  const work = (async () => {
    putAside();
    await workspace.reset();
    const { audit } = await workspace.getState();
    updateTour({ fresh: false, base: audit.at(-1)?.seq ?? 0 });
  })();
  running = { startedAt, work };
  return work;
}

/** The sample as it was before the tour. Returns a function, so it also works after the tour. */
export function sampleBefore(): () => Promise<void> {
  const before = readBefore();
  return async () => {
    if (!before) return workspace.reset();
    localStorage.setItem(STORAGE_KEY, before);
    await workspace.reload();
  };
}
