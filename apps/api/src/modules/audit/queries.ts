import type { PipelineStage, Types } from 'mongoose';
import type { z } from 'zod';
import type { AuditLogDTO, Paginated, listAuditQuerySchema } from '@bifrost/shared';
import { AuditLog, type IAuditLog } from '../../db/models';
import { serviceUnavailable } from '../../lib/errors';
import { pageParams, paginated } from '../../lib/http';
import { toAuditLogDTO } from './mappers';
import { searchStages, searchWords } from './search';

export type ListAuditQuery = z.infer<typeof listAuditQuerySchema>;

/** A text search reads every entry of the organisation, so it may not go on for ever. */
const SEARCH_TIMEOUT_MS = 10_000;
const MAX_TIME_EXPIRED = 50;

/** The log of one organisation, newest entry first unless the query asks for the other order. */
export async function listAudit(
  organizationId: Types.ObjectId,
  query: ListAuditQuery,
): Promise<Paginated<AuditLogDTO>> {
  const filter = {
    organizationId,
    ...(query.action ? { action: query.action } : {}),
    ...(query.targetType ? { 'target.type': query.targetType } : {}),
    ...(query.targetId ? { 'target.id': query.targetId } : {}),
  };
  const { skip, limit } = pageParams(query, {}, 'seq');
  // Entries are numbered in the order in which they were written, so this is also the order in time.
  const sort = { seq: query.order === 'asc' ? 1 : -1 } as const;
  const words = searchWords(query.q);
  const { entries, total } = words.length
    ? await search([{ $match: filter }, { $sort: sort }, ...searchStages(words)], skip, limit)
    : await browse(filter, sort, skip, limit);
  return paginated(entries.map(toAuditLogDTO), total, query);
}

interface Page {
  entries: IAuditLog[];
  total: number;
}

async function browse(
  filter: Record<string, unknown>,
  sort: { seq: 1 | -1 },
  skip: number,
  limit: number,
): Promise<Page> {
  const [entries, total] = await Promise.all([
    AuditLog.find(filter).sort(sort).skip(skip).limit(limit).lean<IAuditLog[]>(),
    AuditLog.countDocuments(filter),
  ]);
  return { entries, total };
}

async function search(stages: PipelineStage[], skip: number, limit: number): Promise<Page> {
  try {
    const [found] = await AuditLog.aggregate<{ entries: IAuditLog[]; counted: { n: number }[] }>([
      ...stages,
      { $facet: { entries: [{ $skip: skip }, { $limit: limit }], counted: [{ $count: 'n' }] } },
    ]).option({ maxTimeMS: SEARCH_TIMEOUT_MS });
    return { entries: found?.entries ?? [], total: found?.counted[0]?.n ?? 0 };
  } catch (err) {
    if ((err as { code?: unknown }).code !== MAX_TIME_EXPIRED) throw err;
    throw serviceUnavailable(
      'The search took too long. Choose an action or a target as well, so that fewer entries have to be read.',
    );
  }
}
