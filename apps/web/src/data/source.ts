import { useEffect } from 'react';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { isApiError } from '@/lib/api';
import { shouldRetryQuery } from '@/lib/queryClient';
import type { Context } from './actions/common';
import { subscribeActingUser } from './actor';
import { isConflict, isTemporary, WorkspaceError } from './errors';
import { STORAGE_KEY, type Change } from './store';
import type { WorkspaceState } from './types';
import { LIVE_ROOT, useWorkspaceView, type LiveView, type WorkspaceView } from './view';
import { change, simulateLatency, workspace } from './workspace';

/**
 * Reads and changes that work on both workspaces. A hook gives the sample and the live version of
 * the same thing side by side, so a screen never has to know which one it shows.
 *
 * Invalidation is central in both. Any change to the sample (a mutation, a simulated run reporting
 * a check, another tab) refreshes every sample query on screen. A change through the API refreshes
 * every live query on screen, because one approval moves the report, the lists, the analytics and
 * the audit log, and forgetting one of them would show two different truths.
 */

const SAMPLE_ROOT = 'workspace';

/** Keeping the organisation in the key means that one can never show the data of another. */
export const rootKey = (view: WorkspaceView): QueryKey =>
  view.kind === 'live' ? [LIVE_ROOT, view.organizationId] : [SAMPLE_ROOT];

// ── reads ──

export interface ReadSources<T> {
  /** Leave one out when only one of the two workspaces has this. The query then stays idle. */
  sample?: (state: WorkspaceState) => T | Promise<T>;
  live?: (signal: AbortSignal) => Promise<T>;
}

export interface ReadOptions<T> {
  enabled?: boolean;
  /** While the next page or filter loads, keep showing the one before it. */
  keepPrevious?: boolean;
  /**
   * Live only. Milliseconds until the next look at the API, given the latest answer and how many
   * answers there have been. Without it, data is refreshed on focus and after changes. Polling
   * pauses while the browser tab is hidden.
   */
  poll?: (data: T | undefined, answers: number) => number | false;
}

/** A live answer is trusted for this long. After that it is refreshed behind what is on screen. */
const LIVE_STALE_MS = 10_000;

export function useRead<T>(
  key: readonly unknown[],
  { sample, live }: ReadSources<T>,
  { enabled = true, keepPrevious = false, poll }: ReadOptions<T> = {},
): UseQueryResult<T, Error> {
  const view = useWorkspaceView();
  const isLive = view.kind === 'live';
  useSampleUpdates(!isLive);
  const root = rootKey(view);
  const fromSameWorkspace = (previous: T | undefined, query?: { queryKey: QueryKey }) =>
    query && root.every((part, i) => query.queryKey[i] === part) ? previous : undefined;

  const query = useQuery<T, Error>({
    queryKey: [...root, ...key],
    queryFn: async ({ client, queryKey, signal }) => {
      if (isLive) return live!(signal);
      // Only the first load is delayed. Refreshes after a change have to feel immediate.
      if (client.getQueryData(queryKey) === undefined) await simulateLatency();
      return sample!(await workspace.getState());
    },
    enabled: enabled && (isLive ? live : sample) !== undefined,
    // The sample says itself when something changed, so it never has to be asked again.
    staleTime: isLive ? LIVE_STALE_MS : Infinity,
    retry: isLive ? shouldRetryQuery : false,
    refetchOnWindowFocus: isLive,
    refetchInterval:
      isLive && poll ? ({ state }) => poll(state.data, state.dataUpdateCount) : false,
    ...(keepPrevious ? { placeholderData: fromSameWorkspace as never } : {}),
  });
  return keepOnScreen(query);
}

/**
 * A refresh that failed because the API did not answer is no reason to replace a page by an error:
 * what is on screen is still the last known answer, and the shell says that it may be out of date
 * (useUnansweredRefresh). A definite answer such as "not found" does replace it.
 */
function keepOnScreen<T>(query: UseQueryResult<T, Error>): UseQueryResult<T, Error> {
  if (!query.isRefetchError || !isTemporary(query.error)) return query;
  return {
    ...query,
    status: 'success',
    error: null,
    isError: false,
    isRefetchError: false,
    isSuccess: true,
  } as unknown as UseQueryResult<T, Error>;
}

// ── changes ──

export interface ChangeSources<V, T> {
  sample?: (state: WorkspaceState, variables: V, ctx: Context) => Change<T> | Promise<Change<T>>;
  live?: (variables: V, view: LiveView) => Promise<T>;
  /** Live only: this sends several requests, so a failure can come after something was changed. */
  inSteps?: boolean;
  /** Sample only: called after the change was applied, for example to play the simulated run. */
  afterSample?: (result: T) => void;
}

/** The screen is behind: someone else changed or removed the thing, or the person's role. */
const isOutdated = (error: unknown) =>
  isConflict(error) || (isApiError(error) && (error.status === 403 || error.status === 404));

export function useChange<V, T>({
  sample,
  live,
  inSteps = false,
  afterSample,
}: ChangeSources<V, T>): UseMutationResult<T, Error, V> {
  const view = useWorkspaceView();
  const client = useQueryClient();
  useSampleUpdates(view.kind === 'sample');

  // React Query waits for this, so a change counts as done when the screen shows the result.
  const refresh = () =>
    view.kind === 'live' ? client.invalidateQueries({ queryKey: rootKey(view) }) : undefined;

  return useMutation<T, Error, V>({
    mutationFn: async (variables) => {
      if (view.kind === 'live') {
        if (!live) throw new WorkspaceError('invalid', 'Only the sample workspace can do this.');
        return live(variables, view);
      }
      if (!sample)
        throw new WorkspaceError(
          'invalid',
          'The sample workspace cannot do this. Sign in to do it with your own repositories.',
        );
      const result = await change((state, ctx) => sample(state, variables, ctx));
      afterSample?.(result);
      return result;
    },
    onSuccess: refresh,
    onError: (error) => (inSteps || isOutdated(error) ? refresh() : undefined),
    retry: false,
  });
}

// ── following the sample workspace ──

const bound = new WeakSet<QueryClient>();

/** Connects a query client to the sample, once. The subscription lives as long as the app. */
function bindClient(client: QueryClient): void {
  if (bound.has(client)) return;
  bound.add(client);
  const refresh = () => void client.invalidateQueries({ queryKey: [SAMPLE_ROOT] });
  workspace.subscribe(refresh);
  // Whether "approve" is allowed depends on who is asking.
  subscribeActingUser(refresh);
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY || event.key === null) void workspace.reload();
  });
}

function useSampleUpdates(active: boolean): void {
  const client = useQueryClient();
  useEffect(() => {
    if (active) bindClient(client);
  }, [active, client]);
}
