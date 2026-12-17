import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

/**
 * A piece of view state (tab, filter, page) stored in a URL search parameter.
 *
 * The default value is left out of the URL, unknown values fall back to the default, and updates
 * replace the history entry so that Back leaves the page instead of undoing each filter.
 */
export function useParamState<V extends string>(
  param: string | null,
  allowed: readonly V[] | null,
  fallback: V,
): [V, (next: V) => void] {
  const [params, setParams] = useSearchParams();
  const raw = param ? params.get(param) : null;
  const value = raw !== null && (!allowed || allowed.includes(raw as V)) ? (raw as V) : fallback;

  const setValue = useCallback(
    (next: V) => {
      if (!param) return;
      setParams(
        (current) => {
          const updated = new URLSearchParams(current);
          if (next === fallback) updated.delete(param);
          else updated.set(param, next);
          return updated;
        },
        { replace: true, preventScrollReset: true },
      );
    },
    [param, fallback, setParams],
  );
  return [value, setValue];
}
