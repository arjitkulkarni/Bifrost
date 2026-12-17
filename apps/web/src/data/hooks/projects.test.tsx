import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentDTO } from '@bifrost/shared';
import { createQueryClient } from '@/lib/queryClient';
import { components, graph, project, repositories } from '@/testing/fixtures';
import { fakeApi, NOTHING, viewOf } from '@/testing/live';
import { isConflict } from '../errors';
import { SAMPLE_VIEW, WorkspaceViewProvider, type WorkspaceView } from '../view';
import { workspace } from '../workspace';
import * as hooks from './projects';

function render<T>(hook: () => T, view: WorkspaceView = viewOf()) {
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <WorkspaceViewProvider view={view}>{children}</WorkspaceViewProvider>
    </QueryClientProvider>
  );
  return renderHook(hook, { wrapper });
}

beforeEach(() => workspace.reset());

describe('saving a policy', () => {
  it('is refused when somebody else saved one meanwhile', async () => {
    const theirs = { ...project, policy: { ...project.policy, version: 'policy@7' } };
    const server = fakeApi({ 'GET /projects/:id': theirs, 'PATCH /projects/:id': project });
    const { result } = render(() => hooks.useUpdatePolicy());
    const draft = { ...project.policy, warnAtScore: 20 };
    const error = await act(() =>
      result.current.mutateAsync({ projectId: project.id, policy: draft }).catch((e: unknown) => e),
    );
    expect(isConflict(error)).toBe(true);
    expect((error as Error).message).toContain('saved as policy@7 while you were editing');
    expect(server.sent('PATCH /projects/:id')).toHaveLength(0);
  });

  it('gives what really changed when the policy is the one the draft started from', async () => {
    const change = {
      pullRequestId: 'pr',
      number: 2,
      title: 'Rename',
      repoFullName: 'acme/customer-api',
      from: 'BLOCKED',
      to: 'READY',
      fromScore: 44,
      toScore: 12,
    };
    const saved = { ...project, policyImpact: { changes: [change], assessed: 3 } };
    fakeApi({ 'GET /projects/:id': project, 'PATCH /projects/:id': saved });
    const { result } = render(() => hooks.useUpdatePolicy());
    const answer = await act(() =>
      result.current.mutateAsync({ projectId: project.id, policy: project.policy }),
    );
    expect(answer).toMatchObject({ changed: [change], reassessed: 3 });
  });

  it('follows the same rule in the sample', async () => {
    const { id, policy } = (await workspace.getState()).projects[0]!;
    const { result } = render(() => hooks.useUpdatePolicy(), SAMPLE_VIEW);
    const save = (warnAtScore: number) =>
      act(() =>
        result.current
          .mutateAsync({ projectId: id, policy: { ...policy, warnAtScore } })
          .catch((e: unknown) => e),
      );
    expect(isConflict(await save(policy.warnAtScore + 1))).toBe(false);
    expect(isConflict(await save(policy.warnAtScore + 2))).toBe(true);
    expect((await workspace.getState()).projects[0]!.policy.warnAtScore).toBe(
      policy.warnAtScore + 1,
    );
  });
});

describe('editing a component', () => {
  it('leaves a component of a configuration file where it belongs', async () => {
    const before = (await workspace.getState()).components.find((c) => c.source === 'config')!;
    const { result } = render(() => hooks.useUpdateComponent(), SAMPLE_VIEW);
    const answer = await act(() =>
      result.current.mutateAsync({
        projectId: before.projectId,
        id: before.id,
        patch: { criticality: 'critical' },
      }),
    );
    expect(answer).toMatchObject({ criticality: 'critical', source: 'config' });
    const after = (await workspace.getState()).components.find((c) => c.id === before.id);
    expect(after).toEqual({ ...before, criticality: 'critical' });
  });
});

describe('after a change that rebuilds the graph', () => {
  it('reads the graph and the components again as soon as there is a new one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let deleted = false;
    let looks = 0;
    const server = fakeApi({
      'GET /projects/:id/repositories': () => {
        // The second look after the change finds the new reading.
        if (!deleted || ++looks < 2) return repositories;
        return repositories.map((r) => ({ ...r, lastSyncedAt: '2026-12-17T08:00:00.000Z' }));
      },
      'GET /projects/:id/components': components,
      'GET /projects/:id/graph': graph,
      'DELETE /projects/:id/components/:component': () => {
        deleted = true;
        return NOTHING;
      },
    });
    const { result, unmount } = render(() => ({
      repositories: hooks.useRepositories(project.id),
      components: hooks.useComponents(project.id),
      graph: hooks.useProjectGraph(project.id),
      remove: hooks.useDeleteComponent(),
    }));
    await waitFor(() => expect(result.current.graph.data).toBeDefined());
    const { id } = components[0] as ComponentDTO;
    await act(() => result.current.remove.mutateAsync({ projectId: project.id, id }));
    const before = server.sent('GET /projects/:id/graph').length;
    // Far less than the 30 seconds between two ordinary looks.
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(server.sent('GET /projects/:id/graph').length).toBe(before + 1);
    expect(server.unhandled).toEqual([]);
    unmount();
    vi.useRealTimers();
  });
});
