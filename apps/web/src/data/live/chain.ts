import type { AuditLogDTO, Paginated } from '@bifrost/shared';
import { api } from '@/lib/api';
import type { AuditChain } from '../types';

const PAGE = 100;
/** Enough to look at. The whole chain is checked on the server, however long it is. */
const MAX_PAGES = 10;

export interface LoadChainOptions {
  signal?: AbortSignal;
  /**
   * The chain as it was read before. Only what was written since then is fetched and added to it,
   * which is enough to keep a page up to date. Leave it out for a check: what the browser remembers
   * says nothing about what is stored now.
   */
  known?: AuditChain;
  /** Read at least this many entries, so that a chain on screen does not get shorter. */
  atLeast?: number;
}

/**
 * The newest part of the chain, oldest entry first. The API pages from the newest entry on, and a
 * new one can be written between two requests, which moves everything by a row. Keying by sequence
 * number makes that harmless.
 */
export async function loadChain(
  organizationId: string,
  { signal, known, atLeast = 0 }: LoadChainOptions = {},
): Promise<AuditChain> {
  const bySeq = new Map<number, AuditLogDTO>();
  for (let page = 1; ; page++) {
    const answer = await api.get<Paginated<AuditLogDTO>>('/audit', {
      query: { page, pageSize: PAGE },
      signal,
    });
    for (const entry of answer.items) bySeq.set(entry.seq, entry);
    const continued = known && continueChain(known, bySeq);
    if (continued) return continued;
    const isComplete = page >= answer.totalPages;
    if (!isComplete && (page < MAX_PAGES || bySeq.size < atLeast)) continue;

    const entries = inOrder(bySeq);
    return {
      organizationId,
      entries,
      // Once everything has been read, a chain that starts at entry 4 has lost three entries, and
      // the check has to say so. Taking them for entries that were not loaded would hide it.
      earlier: isComplete ? 0 : (entries[0]?.seq ?? 1) - 1,
      original: null,
    };
  }
}

const inOrder = (bySeq: ReadonlyMap<number, AuditLogDTO>) =>
  [...bySeq.values()].sort((a, b) => a.seq - b.seq);

/** Null while the two parts do not meet, or when the newest known entry is no longer what it was. */
function continueChain(
  known: AuditChain,
  read: ReadonlyMap<number, AuditLogDTO>,
): AuditChain | null {
  const last = known.entries.at(-1);
  if (!last || read.get(last.seq)?.hash !== last.hash) return null;
  const newer = inOrder(read).filter((entry) => entry.seq > last.seq);
  return newer.length ? { ...known, entries: [...known.entries, ...newer] } : known;
}

/**
 * One entry by its number, or null when there is none. The API has no such request, but entries are
 * numbered from 1 in the order they were written, so from the oldest on, entry n is in place n. It
 * is further to the front when entries before it are missing, which is what the search allows for.
 */
export async function findEntry(seq: number, signal?: AbortSignal): Promise<AuditLogDTO | null> {
  let page = Math.ceil(seq / PAGE);
  while (page >= 1) {
    const { items, totalPages } = await api.get<Paginated<AuditLogDTO>>('/audit', {
      query: { order: 'asc', page, pageSize: PAGE },
      signal,
    });
    const found = items.find((entry) => entry.seq === seq);
    if (found) return found;
    const oldest = items[0];
    if (oldest && oldest.seq < seq) return null;
    page = Math.min(page - 1, totalPages);
  }
  return null;
}
