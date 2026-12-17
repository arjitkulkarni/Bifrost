import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RepositoryDTO } from '@bifrost/shared';
import { fakeApi } from '@/testing/live';
import { repositories } from '@/testing/fixtures';
import { expectRebuild, isRebuildExpected, synchronise } from './sync';

const [api, web] = repositories as [RepositoryDTO, RepositoryDTO];
const LATER = '2026-12-16T09:00:00.000Z';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('waiting for a synchronisation', () => {
  /** A project whose repository and graph change with the given number of looks at the list. */
  function project(states: { repository: RepositoryDTO | null; builtAt: string }[]) {
    let looks = 0;
    const now = () => states[Math.min(looks, states.length) - 1] ?? states[0]!;
    const server = fakeApi({
      'GET /projects/p1/repositories': () => {
        looks += 1;
        const { repository } = now();
        return repository ? [repository, web] : [web];
      },
      'GET /projects/p1/graph': () => ({ generatedAt: now().builtAt }),
      'POST /projects/p1/repositories/:id/sync': null,
    });
    return server;
  }
  const run = async () => {
    const outcome = synchronise('p1', api.id);
    await vi.advanceTimersByTimeAsync(60_000);
    return outcome;
  };

  it('resolves with the repository as soon as it has been read', async () => {
    const server = project([
      { repository: api, builtAt: 'a' },
      { repository: api, builtAt: 'a' },
      { repository: { ...api, lastSyncedAt: LATER }, builtAt: 'b' },
    ]);
    expect(await run()).toMatchObject({ lastSyncedAt: LATER, finished: true });
    expect(server.sent('POST /projects/p1/repositories/:id/sync')).toHaveLength(1);
    // The graph can be large and is not needed to see this.
    expect(server.sent('GET /projects/p1/graph')).toHaveLength(0);
  });

  it('notices that a repository failed again for the same reason', async () => {
    const broken = { ...api, syncError: 'The folder is gone.' };
    const server = project([
      { repository: broken, builtAt: 'a' },
      { repository: broken, builtAt: 'a' },
      { repository: broken, builtAt: 'b' },
    ]);
    expect(await run()).toMatchObject({ syncError: 'The folder is gone.', finished: true });
    expect(server.sent('GET /projects/p1/repositories').length).toBeLessThan(6);
  });

  it('says so when it stops waiting before the end', async () => {
    project([{ repository: api, builtAt: 'a' }]);
    expect(await run()).toMatchObject({ lastSyncedAt: api.lastSyncedAt, finished: false });
  });

  it('gives nothing when the repository was disconnected meanwhile', async () => {
    project([
      { repository: api, builtAt: 'a' },
      { repository: null, builtAt: 'a' },
    ]);
    expect(await run()).toBeNull();
  });
});

describe('waiting for a new graph after a change', () => {
  it('ends soon after the first new reading, because another rebuild may follow', () => {
    expectRebuild('p1', [api, web]);
    expect(isRebuildExpected('p1', [api, web])).toBe(true);
    const read = [{ ...api, lastSyncedAt: LATER }, web];
    expect(isRebuildExpected('p1', read)).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(isRebuildExpected('p1', read)).toBe(false);
    expect(isRebuildExpected('p1', [api, web])).toBe(false);
  });

  it('ends after a minute when nothing happens, and knows other projects apart', () => {
    expectRebuild('p1', [api]);
    expect(isRebuildExpected('p2', [api])).toBe(false);
    vi.advanceTimersByTime(59_000);
    expect(isRebuildExpected('p1', [api])).toBe(true);
    vi.advanceTimersByTime(2_000);
    expect(isRebuildExpected('p1', [api])).toBe(false);
  });
});
