import { useSyncExternalStore } from 'react';

/**
 * Somebody who is signed in sees their organisation, and can still look at the sample workspace.
 * That choice belongs to one tab: a report opened from GitHub in a new tab has to show the real
 * thing, whatever another tab is looking at.
 */

const STORAGE_KEY = 'bf-view';
const SAMPLE_PARAM = 'workspace';

/**
 * A link that means the sample also for somebody who is signed in, for example on the landing page.
 * The shell turns the parameter into the choice of the tab and removes it, see useShownWorkspace.
 */
export const sampleHref = (path = '/app') => `${path}?${SAMPLE_PARAM}=sample`;

/** The rest of the query string when it asks for the sample, or null when it does not. */
export function withoutSampleParam(search: string): string | null {
  const params = new URLSearchParams(search);
  if (params.get(SAMPLE_PARAM) !== 'sample') return null;
  params.delete(SAMPLE_PARAM);
  return params.toString();
}

const listeners = new Set<() => void>();

function stored(): boolean {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === 'sample';
  } catch {
    // Storage can be blocked. The choice then lasts until the page is loaded again.
    return false;
  }
}

let sample = stored();

export function chooseSample(next: boolean): void {
  try {
    if (next) sessionStorage.setItem(STORAGE_KEY, 'sample');
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // See above.
  }
  if (next === sample) return;
  sample = next;
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useSampleChoice = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => sample,
    () => sample,
  );
