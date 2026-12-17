import { vi } from 'vitest';
import type { AuditLogDTO } from '@bifrost/shared';
import { appendEntries, verifyChain } from '@/data/audit';
import type { AuditDraft } from '@/data/types';
import { fakeApi, ME, pageOf, renderLive } from '@/testing/live';
import AuditPage from './AuditPage';

/** Shared by the tests of the audit log. */

/** The replay is animation only, so these tests run it the way reduced motion does. */
export const reduceMotion = () =>
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (media) =>
      ({
        matches: media.includes('reduce'),
        media,
        addEventListener() {},
      }) as unknown as MediaQueryList,
  );

const ORGANISATION = ME.activeOrganizationId;

/** Decisions on one pull request after the other. Every fifth entry is somebody signing in. */
const draftOf = (n: number): AuditDraft =>
  n % 5 === 0
    ? {
        action: 'auth.login',
        actor: { type: 'user', id: ME.user.id, name: ME.user.name },
        target: { type: 'user', id: ME.user.id },
        createdAt: new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString(),
      }
    : {
        action: 'decision.recorded',
        actor: { type: 'system', id: null, name: null },
        target: { type: 'pull_request', id: `pull-${n}` },
        metadata: {
          repository: 'acme/customer-api',
          number: n,
          headSha: String(n).padStart(40, 'a'),
          decision: 'READY',
          score: 4,
        },
        createdAt: new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString(),
      };

/** The log of an organisation on a stand-in for the API, which pages, filters and checks it. */
export async function logOnApi(count: number) {
  const log = { entries: await appendEntries(ORGANISATION, [], draftsFor(1, count), Date.now) };
  const server = fakeApi({
    'GET /auth/me': ME,
    'GET /audit': ({ query }) => {
      const is = (name: string, value: string | null) =>
        !query.get(name) || query.get(name) === value;
      const words = (query.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const found = log.entries.filter((entry) => {
        const text = JSON.stringify(entry).toLowerCase();
        return (
          is('action', entry.action) &&
          is('targetType', entry.target.type) &&
          is('targetId', entry.target.id) &&
          words.every((word) => text.includes(word))
        );
      });
      const page = Number(query.get('page') ?? 1);
      const pageSize = Number(query.get('pageSize') ?? 20);
      const ordered = query.get('order') === 'asc' ? found : found.toReversed();
      // A page past the end is empty, as it is on the API.
      const items = ordered.slice((page - 1) * pageSize, page * pageSize);
      return pageOf(items, { page, pageSize, total: found.length });
    },
    'GET /audit/verify': () => verifyChain(ORGANISATION, log.entries),
  });
  return {
    server,
    log,
    /** Somebody does something while the page is open. */
    write: async (more: number) => {
      const last = log.entries.at(-1)?.seq ?? 0;
      log.entries = await appendEntries(
        ORGANISATION,
        log.entries,
        draftsFor(last + 1, last + more),
        Date.now,
      );
    },
    /** Somebody with access to the database changes an entry and leaves its hash as it is. */
    rewrite: (seq: number, patch: Partial<AuditLogDTO>) => {
      log.entries = log.entries.map((e) => (e.seq === seq ? { ...e, ...patch } : e));
    },
    remove: (seq: number) => {
      log.entries = log.entries.filter((e) => e.seq !== seq);
    },
  };
}

const draftsFor = (from: number, to: number) =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => draftOf(from + i));

const Elsewhere = () => null;

/** Opens the page of somebody who is signed in. */
export const openLive = (url = '/app/audit', options?: Parameters<typeof renderLive>[2]) =>
  renderLive(
    [
      { path: '/app/audit', Component: AuditPage },
      { path: '/app/*', Component: Elsewhere },
    ],
    url,
    options,
  );
