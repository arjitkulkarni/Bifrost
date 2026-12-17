import { useCallback } from 'react';
import { useSearchParams } from 'react-router';
import { useSearchText } from '../projects/useSearchText';

export interface AuditFilterValues {
  q: string;
  action: string;
  type: string;
  /** Id of the thing that all entries are about. */
  target: string;
  page: number;
}

/** Log filters in the URL. Any change of a filter goes back to the first page. */
export function useAuditFilters() {
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useSearchText('q', ['page']);
  const values: AuditFilterValues = {
    q: params.get('q') ?? '',
    action: params.get('action') ?? '',
    type: params.get('type') ?? '',
    target: params.get('target') ?? '',
    page: Math.max(1, Math.floor(Number(params.get('page'))) || 1),
  };

  const update = useCallback(
    (patch: Partial<Record<keyof AuditFilterValues, string | number>>) =>
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (!('page' in patch)) next.delete('page');
          for (const [key, value] of Object.entries(patch)) {
            if (value === '' || value === 1) next.delete(key);
            else next.set(key, String(value));
          }
          return next;
        },
        { replace: true, preventScrollReset: true },
      ),
    [setParams],
  );

  /** Leaves nothing but the given filters. The search field follows the address. */
  const reset = useCallback(
    (to: Partial<Omit<AuditFilterValues, 'page' | 'q'>> = {}) =>
      update({ q: '', action: '', type: '', target: '', ...to }),
    [update],
  );

  return { values, update, search, setSearch, reset };
}
