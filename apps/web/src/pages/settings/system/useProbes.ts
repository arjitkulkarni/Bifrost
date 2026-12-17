import { useQuery } from '@tanstack/react-query';

/** One look at the API: how long /api/health took, and what it and /api/ready said. */
export interface Probe {
  at: number;
  /** Round trip of /api/health in milliseconds, or null when nothing came back. */
  ms: number | null;
  health: { status: string; version: string; time: string } | null;
  database: string | null;
}

const KEEP = 40;
const TIMEOUT_MS = 5000;
export const INTERVAL_MS = 5000;

// The probes sit outside /api/v1, so the shared client (which adds that prefix) does not fit.
// cache: 'no-store' because a cached answer would measure the browser and not the API.
async function getJson<T>(path: string, signal: AbortSignal): Promise<{ ok: boolean; body: T }> {
  const response = await fetch(path, {
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });
  return { ok: response.ok, body: (await response.json()) as T };
}

async function probe(signal: AbortSignal): Promise<Probe> {
  const at = Date.now();
  const result: Probe = { at, ms: null, health: null, database: null };
  try {
    const start = performance.now();
    const health = await getJson<NonNullable<Probe['health']>>('/api/health', signal);
    const ms = performance.now() - start;
    if (health.ok) Object.assign(result, { ms, health: health.body });
    // After the timed request, so the two do not compete. Answers 503 when not connected, which
    // still says what state the database is in.
    result.database = (await getJson<{ database: string }>('/api/ready', signal)).body.database;
  } catch (error) {
    // Leaving the page is not an outage. Everything else is, and belongs in the history.
    if (signal.aborted) throw error;
  }
  return result;
}

/**
 * The last checks, oldest first. A failed check is data here, so the query itself only fails when
 * it is cancelled. React Query pauses the interval while the browser tab is hidden.
 */
export function useProbes(auto: boolean) {
  return useQuery({
    queryKey: ['system-probes'],
    queryFn: async ({ client, queryKey, signal }) => {
      const next = await probe(signal);
      return [...(client.getQueryData<Probe[]>(queryKey) ?? []), next].slice(-KEEP);
    },
    refetchInterval: auto && INTERVAL_MS,
    refetchOnWindowFocus: false,
    staleTime: 0,
    retry: false,
  });
}
