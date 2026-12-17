import type { ComponentType } from 'react';

/**
 * The parts of the page below the hero. Titles and introductions ship with the page itself, so
 * its outline exists at once; the interactive bodies are separate downloads. They arrive when the
 * browser is idle or when the reader gets close, whichever is first.
 */

const loaders = {
  reason: () => import('./reason/Reason'),
  decides: () => import('./pipeline/Pipeline'),
  playground: () => import('./playground/Playground'),
  built: () => import('./built/Built'),
  run: () => import('./run/Run'),
  why: () => import('./why/Why'),
  closing: () => import('./Closing'),
  footer: () => import('./Footer'),
} satisfies Record<string, () => Promise<{ default: ComponentType }>>;

export type PartId = keyof typeof loaders;
/** The parts a reader can jump to: they have a title, a link and a place in the address bar. */
export type SectionId = Exclude<PartId, 'closing' | 'footer'>;
const PART_IDS = Object.keys(loaders) as PartId[];
export const SECTION_IDS = PART_IDS.filter(
  (id): id is SectionId => id !== 'closing' && id !== 'footer',
);

type Entry = ComponentType | 'failed';
/** Kept for the whole visit, so that coming back to the page restores its scroll position. */
const loaded = new Map<PartId, Entry>();
const listeners = new Set<() => void>();

export const getSection = (id: PartId) => loaded.get(id);
export function subscribeSections(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function loadSection(id: PartId) {
  const entry = loaded.get(id);
  if (entry && entry !== 'failed') return;
  try {
    loaded.set(id, (await loaders[id]()).default);
  } catch {
    loaded.set(id, 'failed');
  }
  for (const listener of listeners) listener();
}

export const loadAllSections = () => Promise.all(PART_IDS.map(loadSection));

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

export async function goToSection(id: SectionId) {
  await loadAllSections();
  // Two frames: one for React to render the new parts, one for the browser to lay them out.
  await frame();
  await frame();
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.getElementById(id)?.scrollIntoView({ behavior: still ? 'auto' : 'smooth' });
  // The keyboard continues from the heading the reader jumped to.
  document.getElementById(`${id}-title`)?.focus({ preventScroll: true });
}

/** Fetch the rest once the first screen is done, unless the visitor asked to save data. */
export function loadWhenIdle(): () => void {
  const connection = (navigator as { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return () => undefined;
  let idle = 0;
  const timer = window.setTimeout(() => {
    if ('requestIdleCallback' in window)
      idle = requestIdleCallback(() => void loadAllSections(), { timeout: 4000 });
    else void loadAllSections();
  }, 2000);
  return () => {
    window.clearTimeout(timer);
    if (idle) cancelIdleCallback(idle);
  };
}
