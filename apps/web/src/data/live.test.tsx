import type { ReactNode } from 'react';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditLogDTO, PullRequestReportDTO, RepositoryDTO } from '@bifrost/shared';
import { createQueryClient } from '@/lib/queryClient';
import { openReports } from '@/pages/pulls/testing';
import { fail, fakeApi, ME, pageOf, UNREACHABLE, viewOf } from '@/testing/live';
import * as hooks from './hooks';
import { isExplanationPending, toReport } from './live/report';
import type { PullRequestReport } from './types';
import { useUnansweredRefresh } from './unanswered';
import { WorkspaceViewProvider } from './view';
import { workspace } from './workspace';

/** The same hooks as in hooks.test.tsx, reading from the API instead of the sample. */

let client: QueryClient;
beforeEach(() => {
  client = createQueryClient();
});

function render<T>(hook: () => T, me = ME) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <WorkspaceViewProvider view={viewOf(me)}>{children}</WorkspaceViewProvider>
    </QueryClientProvider>
  );
  return renderHook(hook, { wrapper });
}

/** The report of the sample's #184 in the shape of the API. */
let blocked: PullRequestReportDTO;
beforeAll(async () => {
  await workspace.reset();
  const report: Partial<PullRequestReport> = { ...(await openReports()).get(184)! };
  for (const key of ['progress', 'provisional', 'waiting', 'suggestedFix', 'overriddenEvidenceIds'])
    delete report[key as keyof PullRequestReport];
  blocked = report as PullRequestReportDTO;
});

type Pull = PullRequestReportDTO['pullRequest'];
const inState = (
  pipelineState: Pull['pipelineState'],
  { pull, ...patch }: Partial<PullRequestReportDTO> & { pull?: Partial<Pull> } = {},
): PullRequestReportDTO => ({
  ...blocked,
  ...patch,
  pullRequest: { ...blocked.pullRequest, pipelineState, ...pull },
});

describe('a report from the API', () => {
  it('has no run and nothing to wait for once it is decided', () => {
    expect(toReport(blocked)).toMatchObject({
      progress: null,
      provisional: false,
      waiting: [],
      suggestedFix: null,
    });
  });

  it('lists the checks that are still out while a new commit is checked', () => {
    const [first, ...rest] = blocked.evidence;
    const [run] = blocked.validationRuns;
    const report = toReport(
      inState('validating', {
        risk: null,
        evidence: [first!],
        validationRuns: [{ ...run!, status: 'running', checksCompleted: 1 }],
      }),
    );
    expect(report.progress).toMatchObject({ stage: 'checking', done: 1, stalled: false });
    expect(report.waiting.map((c) => c.checkId).sort()).toEqual(rest.map((e) => e.key).sort());
  });

  it('does not take the run of the commit before for the one that is being read', () => {
    const { progress } = toReport(
      inState('analysing', { risk: null, evidence: [], pull: { headSha: 'f'.repeat(40) } }),
    );
    expect(progress).toMatchObject({ stage: 'reading', done: 0, planned: null, runner: null });
  });

  it('says when a run has been waiting for too long', () => {
    const waitingSince = (ms: number) =>
      toReport(
        inState('received', { pull: { updatedAt: new Date(Date.now() - ms).toISOString() } }),
      ).progress?.stalled;
    expect(waitingSince(5_000)).toBe(false);
    expect(waitingSince(5 * 60_000)).toBe(true);
  });

  it('is never running when the pull request is closed', () => {
    const closed = inState('validating', { pull: { githubState: 'closed' } });
    expect(toReport(closed).progress).toBeNull();
  });

  it('expects an explanation for two minutes after the decision', () => {
    const decidedAgo = (ms: number) =>
      isExplanationPending(
        toReport({
          ...blocked,
          ai: null,
          risk: { ...blocked.risk!, createdAt: new Date(Date.now() - ms).toISOString() },
        }),
      );
    expect(decidedAgo(10_000)).toBe(true);
    expect(decidedAgo(10 * 60_000)).toBe(false);
  });
});

describe('reads', () => {
  it('ask the API with the filters as they are, leaving out the empty ones', async () => {
    const server = fakeApi({ 'GET /pull-requests': pageOf([blocked.pullRequest]) });
    const { result } = render(() =>
      hooks.usePullRequests({ q: '', decision: 'BLOCKED', state: null, page: 2 }),
    );
    await waitFor(() => expect(result.current.data?.items).toHaveLength(1));
    expect(server.calls[0]!.query.toString()).toBe('decision=BLOCKED&page=2');
  });

  it('follow a run until it is decided, without being asked', async () => {
    const id = blocked.pullRequest.id;
    const server = fakeApi({ 'GET /pull-requests/:id': inState('validating', { risk: null }) });
    const { result } = render(() => hooks.usePullRequest(id));
    await waitFor(() => expect(result.current.data?.progress?.stage).toBe('checking'));
    server.set({ 'GET /pull-requests/:id': blocked });
    await waitFor(() => expect(result.current.data?.progress).toBeNull());
    expect(result.current.data!.risk!.decision).toBe('BLOCKED');
  });

  it('keep the last answer when the API stops answering, and say that it may be old', async () => {
    const server = fakeApi({ 'GET /projects': [] });
    const { result } = render(() => ({
      projects: hooks.useProjects(),
      unanswered: useUnansweredRefresh(),
    }));
    await waitFor(() => expect(result.current.projects.data).toEqual([]));
    expect(result.current.unanswered).toBe(false);

    server.set({ 'GET /projects': UNREACHABLE });
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(result.current.unanswered).toBe(true));
    expect(result.current.projects).toMatchObject({ isError: false, data: [] });

    server.set({ 'GET /projects': [] });
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(result.current.unanswered).toBe(false));
  });

  it('do replace a page by the error when the thing is gone', async () => {
    const server = fakeApi({ 'GET /projects/:id': { id: 'p1', name: 'Storefront' } });
    const { result } = render(() => hooks.useProject('p1'));
    await waitFor(() => expect(result.current.data?.name).toBe('Storefront'));
    server.set({ 'GET /projects/:id': fail(404, 'not_found', 'Project not found') });
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(hooks.isNotFound(result.current.error)).toBe(true);
  });

  it('never show one organisation what another one has loaded', async () => {
    const server = fakeApi({ 'GET /projects': [{ id: 'p1', name: 'Ours' }] });
    const ours = render(() => hooks.useProjects());
    await waitFor(() => expect(ours.result.current.data).toHaveLength(1));
    server.set({ 'GET /projects': () => new Promise(() => {}) });
    const theirs = render(() => hooks.useProjects(), {
      ...ME,
      activeOrganizationId: 'other',
      memberships: [{ ...ME.memberships[0]!, organizationId: 'other' }],
    });
    expect(theirs.result.current.data).toBeUndefined();
  });

  it('put the audit log together from its pages, oldest entry first', async () => {
    const entry = (seq: number) => ({ seq }) as AuditLogDTO;
    fakeApi({
      'GET /audit': ({ query }) => {
        const page = Number(query.get('page'));
        const newest = 250 - (page - 1) * 100;
        const items = Array.from({ length: Math.min(100, newest) }, (_, i) => entry(newest - i));
        return pageOf(items, { page, pageSize: 100, total: 250 });
      },
    });
    const { result } = render(() => hooks.useAuditChain());
    await waitFor(() => expect(result.current.data?.entries).toHaveLength(250));
    expect(result.current.data!.entries.map((e) => e.seq)).toEqual(
      Array.from({ length: 250 }, (_, i) => i + 1),
    );
    expect(result.current.data).toMatchObject({ earlier: 0, original: null });
  });

  it('stay idle for what only the sample has, and the other way round', async () => {
    const server = fakeApi();
    const live = render(() => hooks.useAuditLog({}, { enabled: false }));
    const sample = renderHook(() => hooks.useIntegrations(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await act(async () => {});
    expect(live.result.current.fetchStatus).toBe('idle');
    expect(sample.result.current.fetchStatus).toBe('idle');
    expect(server.calls).toHaveLength(0);
  });
});

describe('changes', () => {
  afterEach(() => vi.useRealTimers());

  it('are sent to the API, and everything on screen is read again', async () => {
    const projects: object[] = [];
    const server = fakeApi({
      'GET /projects': () => [...projects],
      'POST /projects': ({ body }) => {
        projects.push({ id: 'p1', ...(body as object) });
        return projects[0];
      },
    });
    const { result } = render(() => ({
      list: hooks.useProjects(),
      create: hooks.useCreateProject(),
    }));
    await waitFor(() => expect(result.current.list.data).toEqual([]));
    await act(() => result.current.create.mutateAsync({ name: 'Storefront' }));
    expect(server.sent('POST /projects')[0]!.body).toEqual({ name: 'Storefront' });
    // Already read when the promise resolves, so a dialog that closes then shows the result.
    expect(server.sent('GET /projects')).toHaveLength(2);
    await waitFor(() =>
      expect(result.current.list.data).toEqual([{ id: 'p1', name: 'Storefront' }]),
    );
  });

  it('read everything again when the screen turned out to be behind', async () => {
    const id = blocked.pullRequest.id;
    const server = fakeApi({
      'GET /pull-requests/:id': blocked,
      'POST /pull-requests/:id/approvals': fail(409, 'conflict', 'The branch has a new commit'),
    });
    const { result } = render(() => ({
      report: hooks.usePullRequest(id),
      approve: hooks.useCreateApproval(id),
    }));
    await waitFor(() => expect(result.current.report.data).toBeDefined());
    const input = { action: 'approve', comment: '', headSha: 'a'.repeat(40) } as const;
    await act(() =>
      expect(result.current.approve.mutateAsync(input)).rejects.toThrow('a new commit'),
    );
    await waitFor(() => expect(server.sent('GET /pull-requests/:id')).toHaveLength(2));
  });

  it('read everything again when a change of several steps stopped halfway', async () => {
    const projects: object[] = [];
    fakeApi({
      'GET /projects': () => [...projects],
      'POST /projects': ({ body }) => {
        projects.push({ id: 'p1', ...(body as object) });
        return projects[0];
      },
      'GET /projects/p1/repositories': fail(503, 'unavailable', 'Try again shortly.'),
    });
    const { result } = render(() => ({
      list: hooks.useProjects(),
      setUp: hooks.useSetUpExample(),
    }));
    await waitFor(() => expect(result.current.list.data).toEqual([]));
    await act(() =>
      expect(result.current.setUp.mutateAsync({ repositories: [] })).rejects.toThrow('Try again'),
    );
    await waitFor(() => expect(result.current.list.data).toHaveLength(1));
  });

  it('that only the sample can do are refused with a sentence', async () => {
    fakeApi();
    const { result } = render(() => hooks.useApplyFix('1'));
    await act(() => expect(result.current.mutateAsync()).rejects.toThrow('Only the sample'));
  });

  it('wait for a synchronisation to finish', async () => {
    const repository = { id: 'r1', lastSyncedAt: '2026-12-15T10:00:00.000Z' } as RepositoryDTO;
    let reads = 0;
    fakeApi({
      'GET /projects/:id/repositories': () => [
        ++reads < 3 ? repository : { ...repository, lastSyncedAt: '2026-12-15T10:05:00.000Z' },
      ],
      'POST /projects/:id/repositories/:repositoryId/sync': null,
    });
    const { result } = render(() => hooks.useSyncRepository());
    await act(async () => {
      const synced = await result.current.mutateAsync({ projectId: 'p1', repositoryId: 'r1' });
      expect(synced?.lastSyncedAt).toBe('2026-12-15T10:05:00.000Z');
    });
  });
});
