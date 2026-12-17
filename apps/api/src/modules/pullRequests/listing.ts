import { Types, type Model, type QueryFilter } from 'mongoose';
import type { Paginated, PaginationQuery } from '@bifrost/shared';
import { Project } from '../../db/models';
import { notFound } from '../../lib/errors';
import { pageParams, paginated } from '../../lib/http';

/** What the paginated lists of pull requests, evidence and releases have in common. */

/** Public sort name → stored field. Without a prototype, a name like "constructor" finds nothing. */
export const sortFields = (fields: Record<string, string>): Record<string, string> =>
  Object.assign(Object.create(null) as Record<string, string>, fields);

export interface PageRequest<T> {
  filter: QueryFilter<T>;
  query: PaginationQuery;
  sorts: Record<string, string>;
  /** Name of the sort to use when none or an unknown one was asked for. */
  fallback: string;
}

/**
 * One page of documents. A page past the end gives the last page, because such a number usually
 * comes from a bookmark of a list that has become shorter.
 */
export async function findPage<T>(
  model: Model<T>,
  { filter, query, sorts, fallback }: PageRequest<T>,
): Promise<Paginated<T>> {
  const load = (page: number): Promise<T[]> => {
    const { skip, limit, sort } = pageParams({ ...query, page }, sorts, fallback);
    return model.find(filter).sort(sort).skip(skip).limit(limit).lean<T[]>().exec();
  };
  const [items, total] = await Promise.all([load(query.page), model.countDocuments(filter).exec()]);
  const last = Math.max(1, Math.ceil(total / query.pageSize));
  return query.page <= last
    ? paginated(items, total, query)
    : paginated(await load(last), total, { ...query, page: last });
}

export const mapPage = <T, D>(page: Paginated<T>, toDTO: (item: T) => D): Paginated<D> => ({
  ...page,
  items: page.items.map(toDTO),
});

/** A project of another organisation is a 404, like everywhere else, and not an empty list. */
export async function projectFilter(
  organizationId: Types.ObjectId,
  projectId: string | undefined,
): Promise<{ projectId?: Types.ObjectId }> {
  if (!projectId) return {};
  const id = new Types.ObjectId(projectId);
  if (!(await Project.exists({ _id: id, organizationId }))) throw notFound('Project');
  return { projectId: id };
}

/** An aggregation expression that gives text. */
export type TextExpression = string | Record<string, unknown>;

export const hashNumber = (field: string): TextExpression => ({
  $concat: ['#', { $toString: field }],
});

const escapeRegex = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/**
 * Every word has to appear somewhere in the given fields, in any order and any case. The words come
 * from a person, so they are escaped and compared as plain text. Control characters separate words:
 * the database rejects a pattern that contains a zero byte.
 */
export function textFilter(
  q: string | undefined,
  fields: readonly TextExpression[],
): Record<string, unknown> {
  const words = (q ?? '').split(/[\s\p{Cc}]+/u).filter(Boolean);
  if (words.length === 0) return {};
  const text = {
    $concat: fields.flatMap((field, i) => [...(i > 0 ? [' '] : []), { $ifNull: [field, ''] }]),
  };
  return {
    $expr: {
      $and: words.map((word) => ({
        $regexMatch: { input: text, regex: { $literal: escapeRegex(word) }, options: 'i' },
      })),
    },
  };
}
