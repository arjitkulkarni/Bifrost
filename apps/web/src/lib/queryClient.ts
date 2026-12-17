import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api';

/**
 * React Query defaults shared by the whole app.
 *
 * - staleTime 15 s: dashboards feel live without hammering the API on every mount.
 * - Queries are GETs (idempotent), so they may be retried, but only for network errors and 5xx.
 *   A 4xx is a definite answer (not found, forbidden, invalid filter) and retrying only delays
 *   the error state.
 * - Mutations are never retried automatically: they are not guaranteed idempotent.
 */

export const MAX_QUERY_RETRIES = 2;

export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_QUERY_RETRIES) return false;
  if (error instanceof ApiError) return error.status === 0 || error.status >= 500;
  return true;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        gcTime: 5 * 60_000,
        retry: shouldRetryQuery,
        retryDelay: (attempt) => Math.min(500 * 2 ** attempt, 4_000),
        refetchOnWindowFocus: true,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

/** The app-wide client. Tests create their own with `createQueryClient()`. */
export const queryClient = createQueryClient();
