import type { Context } from './actions/common';
import { getActingUser } from './actor';
import { driveRun, resumeRuns } from './simulation';
import { createWorkspaceStore, type Change, type WorkspaceStore } from './store';
import type { WorkspaceState } from './types';

/** The one workspace of the running app, and the delays that make it feel like a remote service. */

const isTest = import.meta.env.MODE === 'test';

const timing = {
  /** Before a first load and before a change. Zero in tests. */
  latencyMs: isTest ? 0 : 120,
  /** Between two checks of a simulated run. About 4 seconds for a typical run. */
  runStepMs: isTest ? 0 : 450,
};

export function configureWorkspace(patch: Partial<typeof timing>): void {
  Object.assign(timing, patch);
}

export const workspace: WorkspaceStore = createWorkspaceStore({
  onLoad: (state) => resumeRuns(workspace, state, timing.runStepMs),
});

export const simulateLatency = (): Promise<void> =>
  timing.latencyMs > 0
    ? new Promise((resolve) => setTimeout(resolve, timing.latencyMs))
    : Promise.resolve();

/** Applies one change as the acting user. */
export async function change<T>(
  apply: (state: WorkspaceState, ctx: Context) => Change<T> | Promise<Change<T>>,
): Promise<T> {
  await simulateLatency();
  return workspace.transact((state) =>
    apply(state, { actor: getActingUser(), now: workspace.now() }),
  );
}

/** Plays a run in the background. The caller gets its answer as soon as the run is queued. */
export function startRun(pullId: string, runId: string): void {
  void driveRun(workspace, pullId, runId, timing.runStepMs);
}
