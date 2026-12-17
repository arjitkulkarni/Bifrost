import { useSyncExternalStore } from 'react';
import type { StepId } from './steps';

/**
 * Which tour is running in this tab, and how far it is. Kept free of the workspace and of the steps
 * themselves, because the router and the app shell load this with every page.
 */

export const TOUR_IDS = ['autopilot', 'author', 'lead'] as const;
export type TourId = (typeof TOUR_IDS)[number];

/** The page each tour begins on. tour.test.tsx compares this with the first step. */
export const TOUR_START: Record<TourId, string> = {
  autopilot: '/app',
  author: '/app',
  lead: '/app/pull-requests',
};

/** A step that has worked, with what the tour found to be true afterwards. */
export interface Proof {
  step: StepId;
  /** Left out when the result was simply the next page. */
  text?: string;
  /** Number of the audit entry that the step left behind. */
  entry?: number;
}

export interface TourSession {
  tour: TourId;
  step: number;
  /** The tour presses the buttons itself. Off means that it waits for the visitor. */
  auto: boolean;
  speed: 1 | 2;
  /** The sample still has to be put back to its first state. */
  fresh: boolean;
  startedAt: number;
  finishedAt: number | null;
  /** The last audit entry before the first step. Everything after it belongs to the tour. */
  base: number;
  proofs: Proof[];
}

const STORAGE_KEY = 'bf-tour';

function stored(): TourSession | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as TourSession | null;
    const usable =
      value !== null &&
      TOUR_IDS.includes(value.tour) &&
      Number.isInteger(value.step) &&
      Array.isArray(value.proofs);
    return usable ? value : null;
  } catch {
    // Blocked storage, or something that this version did not write.
    return null;
  }
}

let current = stored();
const listeners = new Set<() => void>();

function set(next: TourSession | null): void {
  current = next;
  try {
    if (next) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // The tour then lasts until the page is loaded again.
  }
  for (const listener of [...listeners]) listener();
}

export const getTour = (): TourSession | null => current;

export function startTour(tour: TourId): void {
  set({
    tour,
    step: 0,
    auto: tour === 'autopilot',
    speed: 1,
    fresh: true,
    startedAt: Date.now(),
    finishedAt: null,
    base: 0,
    proofs: [],
  });
}

/** Does nothing when the tour was closed in the meantime. */
export function updateTour(patch: Partial<TourSession>): void {
  if (current) set({ ...current, ...patch });
}

/** Each step counts once, also when somebody goes back to it. */
export function addProof(proof: Proof): void {
  if (!current || current.proofs.some((p) => p.step === proof.step)) return;
  set({ ...current, proofs: [...current.proofs, proof] });
}

/** The step has to be done again, for example because its dialog was closed by a reload. */
export function forgetProof(step: StepId): void {
  if (current) set({ ...current, proofs: current.proofs.filter((p) => p.step !== step) });
}

export const endTour = (): void => set(null);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useTour = (): TourSession | null => useSyncExternalStore(subscribe, getTour, getTour);
