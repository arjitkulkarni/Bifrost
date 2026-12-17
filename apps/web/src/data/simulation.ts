import { stepRun, type RunStep } from './actions/runs';
import type { WorkspaceStore } from './store';
import type { StoredPull, WorkspaceState } from './types';

/**
 * Plays a validation run: queued, then running, then one check after another reports. The results
 * are already known (they are sample data); only their arrival is spread over a few seconds.
 */

const driving = new Set<string>();
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Static checks answer first, then the runner jobs, then the preview, as they would for real. */
const EXECUTOR_ORDER = ['static', 'runner', 'preview', 'manual'];
const arrivalOrder = (pull: StoredPull) =>
  [...pull.evidence]
    .sort(
      (a, b) =>
        EXECUTOR_ORDER.indexOf(a.executor) - EXECUTOR_ORDER.indexOf(b.executor) ||
        (a.durationMs ?? 0) - (b.durationMs ?? 0),
    )
    .map((e) => e.key);

export async function driveRun(
  store: WorkspaceStore,
  pullId: string,
  runId: string,
  stepMs: number,
): Promise<void> {
  if (driving.has(runId)) return;
  driving.add(runId);
  const step = (s: RunStep) =>
    store.transact((state) => stepRun(state, pullId, runId, s, store.now()));
  try {
    await wait(stepMs * 1.5);
    if (!(await step({ type: 'start' }))) return;
    const pull = (await store.getState()).pulls[pullId];
    for (const key of pull ? arrivalOrder(pull) : []) {
      await wait(stepMs);
      if (!(await step({ type: 'arrive', key }))) return;
    }
    await wait(stepMs);
    await step({ type: 'finish' });
  } finally {
    driving.delete(runId);
  }
}

/** After a page reload, picks up runs that were still going. */
export function resumeRuns(store: WorkspaceStore, state: WorkspaceState, stepMs: number): void {
  for (const pull of Object.values(state.pulls)) {
    const run = pull.arrived ? pull.runs[pull.runs.length - 1] : undefined;
    if (run) void driveRun(store, pull.id, run.id, stepMs);
  }
}
