import type { Paginated, PaginationQuery } from '@bifrost/shared';

/** Build skip/limit/sort for a paginated list. `allowedSorts` maps public sort names to fields. */
export function pageParams(
  query: PaginationQuery,
  allowedSorts: Record<string, string>,
  fallback: string,
) {
  const field = (query.sort && allowedSorts[query.sort]) || allowedSorts[fallback] || fallback;
  return {
    skip: (query.page - 1) * query.pageSize,
    limit: query.pageSize,
    sort: {
      [field]: query.order === 'asc' ? 1 : -1,
      _id: query.order === 'asc' ? 1 : -1,
    } as Record<string, 1 | -1>,
  };
}

export function paginated<T>(items: T[], total: number, query: PaginationQuery): Paginated<T> {
  return {
    items,
    page: query.page,
    pageSize: query.pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}
