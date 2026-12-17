import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditLogDTO } from '@bifrost/shared';
import { fakeApi, pageOf } from '@/testing/live';
import { findEntry, loadChain } from './chain';

const entryOf = (seq: number) => ({ seq, hash: `hash-${seq}` }) as AuditLogDTO;
const upTo = (count: number) => Array.from({ length: count }, (_, i) => entryOf(i + 1));

/** Pages a log the way the API does: newest first, or oldest first when it is asked to. */
function apiWith(initial: AuditLogDTO[]) {
  const log = { entries: initial };
  const server = fakeApi({
    'GET /audit': ({ query }) => {
      const [page, pageSize] = [Number(query.get('page')), Number(query.get('pageSize'))];
      const all = query.get('order') === 'asc' ? log.entries : log.entries.toReversed();
      const items = all.slice((page - 1) * pageSize, page * pageSize);
      return pageOf(items, { page, pageSize, total: all.length });
    },
  });
  return { server, log };
}
const seqs = (entries: readonly AuditLogDTO[]) => entries.map((entry) => entry.seq);
const pagesRead = (server: ReturnType<typeof fakeApi>) =>
  server.calls.map((call) => Number(call.query.get('page')));

afterEach(() => void vi.unstubAllGlobals());

describe('loadChain', () => {
  it('loads the newest thousand of a long log and says how many come before', async () => {
    const { server } = apiWith(upTo(2543));
    const chain = await loadChain('o1');
    expect(chain.entries).toHaveLength(1000);
    expect(chain.entries[0]!.seq).toBe(1544);
    expect(chain.entries.at(-1)!.seq).toBe(2543);
    expect(chain.earlier).toBe(1543);
    expect(pagesRead(server)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('does not count removed entries as entries that were not loaded', async () => {
    apiWith(upTo(8).slice(3));
    // Everything has been read and it starts at 4: three are gone, and the check has to see that.
    expect(await loadChain('o1')).toMatchObject({ earlier: 0 });
  });

  it('only fetches what was written since the last time', async () => {
    const { server, log } = apiWith(upTo(340));
    const known = await loadChain('o1');
    expect(pagesRead(server)).toEqual([1, 2, 3, 4]);
    server.calls.length = 0;

    expect(await loadChain('o1', { known })).toBe(known);
    expect(pagesRead(server)).toEqual([1]);

    log.entries = upTo(343);
    const next = await loadChain('o1', { known });
    expect(pagesRead(server)).toEqual([1, 1]);
    expect(seqs(next.entries)).toEqual(seqs(upTo(343)));
  });

  it('reads on until the new part meets the known one', async () => {
    const { server, log } = apiWith(upTo(120));
    const known = await loadChain('o1');
    server.calls.length = 0;
    log.entries = upTo(350);
    const next = await loadChain('o1', { known });
    expect(pagesRead(server)).toEqual([1, 2, 3]);
    expect(seqs(next.entries)).toEqual(seqs(upTo(350)));
  });

  it('starts again when the newest known entry is not the same any more', async () => {
    const { log } = apiWith(upTo(5));
    const known = await loadChain('o1');
    log.entries = upTo(5).map((entry) => ({ ...entry, hash: `other-${entry.seq}` }));
    const next = await loadChain('o1', { known });
    expect(next.entries[0]!.hash).toBe('other-1');
  });

  it('is not confused by an entry that is written between two requests', async () => {
    const { log } = apiWith(upTo(150));
    const server = fakeApi({
      'GET /audit': ({ query }) => {
        const page = Number(query.get('page'));
        const items = log.entries.toReversed().slice((page - 1) * 100, page * 100);
        const answer = pageOf(items, { page, pageSize: 100, total: log.entries.length });
        if (page === 1) log.entries = upTo(151);
        return answer;
      },
    });
    const chain = await loadChain('o1');
    expect(server.unhandled).toEqual([]);
    expect(seqs(chain.entries)).toEqual(seqs(upTo(150)));
  });

  it('reads at least as many as are on screen', async () => {
    apiWith(upTo(2000));
    const chain = await loadChain('o1', { atLeast: 1150 });
    expect(chain.entries.length).toBeGreaterThanOrEqual(1150);
  });
});

describe('findEntry', () => {
  it('finds an old entry with one request', async () => {
    const { server } = apiWith(upTo(1200));
    expect((await findEntry(137))?.seq).toBe(137);
    expect(pagesRead(server)).toEqual([2]);
  });

  it('finds it further to the front when entries before it are missing', async () => {
    const { server } = apiWith(upTo(500).filter((entry) => entry.seq > 160));
    expect((await findEntry(205))?.seq).toBe(205);
    expect(pagesRead(server)).toEqual([3, 2, 1]);
  });

  it('says when there is none with this number', async () => {
    apiWith(upTo(30).filter((entry) => entry.seq !== 12));
    expect(await findEntry(12)).toBeNull();
    expect(await findEntry(4711)).toBeNull();
  });
});
