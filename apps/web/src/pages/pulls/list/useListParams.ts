import { useSearchParams } from 'react-router';
import type { Decision, PrGithubState } from '@bifrost/shared';
import { useParamState } from '@/components/ui';
import type { PullRequestFilters } from '@/data/types';
import { useSearchText } from '../../projects/useSearchText';
import { useProjectParam } from '../../releases/ProjectFilter';

export const STATES = ['open', 'merged', 'closed', 'all'] as const;
export const DECISIONS = [
  'BLOCKED',
  'INCOMPLETE',
  'READY_WITH_WARNINGS',
  'READY',
] as const satisfies readonly Decision[];
const SORTS = ['updated', 'risk', 'number'] as const;
const ORDERS = ['desc', 'asc'] as const;

export type SortKey = (typeof SORTS)[number];
export type Order = (typeof ORDERS)[number];

const SORT_FIELD: Record<SortKey, NonNullable<PullRequestFilters['sort']>> = {
  updated: 'updatedAt',
  risk: 'riskScore',
  number: 'number',
};

export const PAGE_SIZE = 15;

/** Everything the list shows is in the URL, so a filtered list can be bookmarked and shared. */
export function useListParams() {
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useSearchText('q', ['page']);
  const project = useProjectParam();
  const [decision] = useParamState<Decision | 'any'>('decision', [...DECISIONS, 'any'], 'any');
  const [state] = useParamState<(typeof STATES)[number]>('state', STATES, 'open');
  const [sort] = useParamState<SortKey>('sort', SORTS, 'updated');
  const [order] = useParamState<Order>('order', ORDERS, 'desc');
  const [page] = useParamState<string>('page', null, '1');

  /** Sets parameters; null removes one. Any change except the page itself starts at page 1. */
  const update = (changes: Record<string, string | null>) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (!('page' in changes)) next.delete('page');
        for (const [name, value] of Object.entries(changes)) {
          if (value) next.set(name, value);
          else next.delete(name);
        }
        return next;
      },
      { replace: true, preventScrollReset: !('page' in changes) },
    );

  const filters: PullRequestFilters = {
    // The URL follows the search box a moment later, so the list is not asked for on every key.
    q: params.get('q'),
    projectId: project,
    decision: decision === 'any' ? null : decision,
    state: state === 'all' ? null : (state as PrGithubState),
    sort: SORT_FIELD[sort],
    order,
    page: Number(page) || 1,
    pageSize: PAGE_SIZE,
  };

  return {
    search,
    project,
    decision,
    state,
    sort,
    order,
    filters,
    /** `state` has a default that hides rows, so it only counts when it was changed. */
    filtered: Boolean(search || project || decision !== 'any' || state !== 'open'),
    setSearch,
    setProject: (id: string) => update({ project: id }),
    setDecision: (next: string) => update({ decision: next === 'any' ? null : next }),
    setState: (next: string) => update({ state: next === 'open' ? null : next }),
    setPage: (next: number) => update({ page: next === 1 ? null : String(next) }),
    setSort: (key: SortKey, direction: Order) =>
      update({
        sort: key === 'updated' ? null : key,
        order: direction === 'desc' ? null : direction,
      }),
    /** Clicking the sorted column turns it round; a new column starts with the highest. */
    toggleSort: (key: SortKey) =>
      update({
        sort: key === 'updated' ? null : key,
        order: sort === key && order === 'desc' ? 'asc' : null,
      }),
    clear: () => {
      setSearch('');
      setParams(
        (current) => {
          const next = new URLSearchParams();
          for (const name of ['sort', 'order']) {
            const value = current.get(name);
            if (value) next.set(name, value);
          }
          return next;
        },
        { replace: true, preventScrollReset: true },
      );
    },
  };
}

export type ListParams = ReturnType<typeof useListParams>;
