import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '@/lib/queryClient';
import * as hooks from './hooks';
import type { PullRequestFilters } from './types';
import { workspace } from './workspace';

const RENAME = hooks.CANONICAL_PULL_REQUEST_ID;

function providers() {
  const client = createQueryClient();
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}
const render = <T,>(hook: () => T) => renderHook(hook, { wrapper: providers() });

beforeEach(() => workspace.reset());
afterEach(() => hooks.setActingUser(null));

describe('reads', () => {
  it('filter, sort and page pull requests', async () => {
    const { result, rerender } = renderHook(
      (filters: PullRequestFilters) => hooks.usePullRequests(filters),
      { wrapper: providers(), initialProps: { pageSize: 5 } as PullRequestFilters },
    );
    await waitFor(() => expect(result.current.data?.items).toHaveLength(5));
    const { total, totalPages } = result.current.data!;
    expect(totalPages).toBe(Math.ceil(total / 5));

    rerender({ decision: 'BLOCKED', state: 'open', sort: 'riskScore' });
    await waitFor(() => expect(result.current.data!.total).toBeLessThan(total));
    const { items } = result.current.data!;
    const scores = items.map((p) => p.riskScore!);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(items.every((p) => p.decision === 'BLOCKED' && p.githubState === 'open')).toBe(true);

    // Empty strings and null are how unset search params arrive.
    rerender({ q: '#184 fullname', state: '', projectId: null });
    await waitFor(() => expect(result.current.data!.items.map((p) => p.id)).toEqual([RENAME]));
    rerender({ page: 999 });
    await waitFor(() => expect(result.current.data!.total).toBe(total));
    expect(result.current.data!.page).toBe(result.current.data!.totalPages);
  });

  it('build a full report with a hash over its inputs', async () => {
    const { result } = render(() => hooks.usePullRequest(RENAME));
    await waitFor(() => expect(result.current.data).toBeDefined());
    const report = result.current.data!;
    expect(report.pullRequest).toMatchObject({
      number: 184,
      decision: 'BLOCKED',
      repoFullName: 'acme/customer-api',
    });
    expect(report.risk!.inputHash).toMatch(/^[a-f0-9]{64}$/);
    expect(report.suggestedFix?.title).toBe('Keep name as a deprecated alias');
    expect(report.impactGraph!.nodes.length).toBeGreaterThan(5);
    const times = report.timeline.map((t) => Date.parse(t.at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it('reject an unknown id at once', async () => {
    const { result } = render(() => hooks.usePullRequest('missing'));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({ code: 'not_found' });
  });
});

describe('changes', () => {
  it('a fix plays out on screen and ends READY, in the report and in the list', async () => {
    const { result } = render(() => ({
      report: hooks.usePullRequest(RENAME),
      list: hooks.usePullRequests({ q: '#184' }),
      fix: hooks.useApplyFix(RENAME),
    }));
    await waitFor(() => expect(result.current.report.data).toBeDefined());
    const { headSha } = result.current.report.data!.pullRequest;
    await act(() => result.current.fix.mutateAsync());
    await waitFor(() =>
      expect(result.current.report.data!.pullRequest).toMatchObject({
        decision: 'READY',
        pipelineState: 'reported',
      }),
    );
    expect(result.current.report.data!.pullRequest.headSha).not.toBe(headSha);
    expect(result.current.report.data!.suggestedFix).toBeNull();
    await waitFor(() => expect(result.current.list.data!.items[0]!.decision).toBe('READY'));
  });

  it('are recorded as the signed-in user, whose role applies', async () => {
    const { result } = render(() => ({
      actor: hooks.useActingUser(),
      report: hooks.usePullRequest(RENAME),
      audit: hooks.useAuditLog({ pageSize: 1 }),
      approve: hooks.useCreateApproval(RENAME),
    }));
    await waitFor(() => expect(result.current.report.data).toBeDefined());
    expect(result.current.actor.sample).toBe(true);
    const { headSha } = result.current.report.data!.pullRequest;
    const override = { action: 'override_approve', comment: 'Checked by hand', headSha } as const;
    const submit = () => act(() => result.current.approve.mutateAsync(override));

    act(() => hooks.setActingUser({ id: 'u1', name: 'Alex Moreau', role: 'viewer' }));
    await expect(submit()).rejects.toThrow('Your role is viewer');
    act(() => hooks.setActingUser({ id: 'u1', name: 'Alex Moreau', role: 'owner' }));
    await submit();
    await waitFor(() =>
      expect(result.current.report.data!.approvals[0]!.user.name).toBe('Alex Moreau'),
    );
    await waitFor(() =>
      expect(result.current.audit.data!.items[0]).toMatchObject({
        action: 'approval.recorded',
        actor: { name: 'Alex Moreau' },
      }),
    );
  });

  it('tampering breaks verification and restoring repairs it', async () => {
    const { result } = render(() => ({
      verify: hooks.useVerifyAudit(),
      tamper: hooks.useTamperAudit(),
      restore: hooks.useRestoreAudit(),
      chain: hooks.useAuditChain(),
    }));
    const verify = () => act(() => result.current.verify.mutateAsync());
    expect((await verify()).valid).toBe(true);
    const { seq } = await act(() => result.current.tamper.mutateAsync());
    await waitFor(() => expect(result.current.chain.data!.original!.seq).toBe(seq));
    expect(await verify()).toMatchObject({ valid: false, firstBrokenSeq: seq });
    await act(() => result.current.restore.mutateAsync());
    expect((await verify()).valid).toBe(true);
  });

  it('cover members and organisation settings', async () => {
    const { result } = render(() => ({
      members: hooks.useMembers(),
      add: hooks.useAddMember(),
      change: hooks.useChangeMemberRole(),
      remove: hooks.useRemoveMember(),
      organization: hooks.useOrganization(),
      update: hooks.useUpdateOrganization(),
    }));
    const email = 'alex.moreau@example.com';
    const member = await act(() => result.current.add.mutateAsync({ email, role: 'viewer' }));
    const { userId } = member;
    expect(member.name).toBe('Alex Moreau');
    await expect(
      act(() => result.current.add.mutateAsync({ email, role: 'viewer' })),
    ).rejects.toThrow('already a member');
    await act(() => result.current.change.mutateAsync({ userId, role: 'reviewer' }));
    await waitFor(() =>
      expect(result.current.members.data!.find((m) => m.userId === userId)?.role).toBe('reviewer'),
    );
    await act(() => result.current.remove.mutateAsync(userId));
    const owner = result.current.members.data!.find((m) => m.role === 'owner')!;
    await expect(act(() => result.current.remove.mutateAsync(owner.userId))).rejects.toThrow(
      'owner cannot be removed',
    );

    await act(() => result.current.update.mutateAsync({ dataRetentionDays: 90 }));
    await waitFor(() =>
      expect(result.current.organization.data!.settings.dataRetentionDays).toBe(90),
    );
    await expect(
      act(() => result.current.update.mutateAsync({ dataRetentionDays: 2 })),
    ).rejects.toThrow('from 7 to 3,650');
  });

  it('cover webhooks and API keys', async () => {
    const { result } = render(() => ({
      create: hooks.useCreateWebhook(),
      update: hooks.useUpdateWebhook(),
      test: hooks.useTestWebhook(),
      remove: hooks.useDeleteWebhook(),
      webhooks: hooks.useWebhooks(),
      keys: hooks.useApiKeys(),
      createKey: hooks.useCreateApiKey(),
      revokeKey: hooks.useRevokeApiKey(),
    }));
    const input = {
      name: 'Chat',
      url: 'https://chat.example.com/x',
      events: ['release.created' as const],
    };
    const { resource, secret } = await act(() => result.current.create.mutateAsync(input));
    expect(secret).toContain('sample');
    await act(() =>
      result.current.update.mutateAsync({ id: resource.id, patch: { active: false } }),
    );
    const test = await act(() => result.current.test.mutateAsync(resource.id));
    expect(test).toMatchObject({ simulated: true, envelope: { type: 'release.created' } });
    expect(test.headers['X-Bifrost-Signature']).toMatch(/^sha256=[a-f0-9]{64}$/);
    // A test that was never sent must not look like a delivery.
    await waitFor(() =>
      expect(result.current.webhooks.data!.find((w) => w.id === resource.id)).toMatchObject({
        active: false,
        lastDeliveryAt: null,
        lastDeliveryStatus: null,
      }),
    );
    await act(() => result.current.remove.mutateAsync(resource.id));
    await expect(
      act(() => result.current.create.mutateAsync({ ...input, url: 'nope' })),
    ).rejects.toThrow('full URL');

    const key = await act(() =>
      result.current.createKey.mutateAsync({ name: 'CI', scopes: ['analytics:read'] }),
    );
    expect(key.secret.startsWith(key.resource.prefix)).toBe(true);
    await act(() => result.current.revokeKey.mutateAsync(key.resource.id));
    await waitFor(() =>
      expect(result.current.keys.data!.some((k) => k.id === key.resource.id)).toBe(false),
    );
  });

  it('cover releases, components and projects', async () => {
    const { result } = render(() => {
      const report = hooks.usePullRequest(RENAME);
      return {
        pending: hooks.useReleases({ outcome: 'pending' }),
        record: hooks.useRecordOutcome(),
        components: hooks.useComponents(report.data?.pullRequest.projectId),
        updateComponent: hooks.useUpdateComponent(),
        report,
        projects: hooks.useProjects(),
        createProject: hooks.useCreateProject(),
      };
    });
    await waitFor(() => {
      const { pending, components, report } = result.current;
      // A query only re-renders for what was read from it, so all three are read every time.
      const loaded = [pending.data, components.data, report.data];
      expect(loaded).not.toContain(undefined);
    });
    const { id } = result.current.pending.data!.items[0]!;
    await act(() => result.current.record.mutateAsync({ id, outcome: 'healthy', note: 'Quiet' }));
    await waitFor(() =>
      expect(result.current.pending.data!.items.some((r) => r.id === id)).toBe(false),
    );

    const score = result.current.report.data!.risk!.score;
    const web = result.current.components.data!.find((c) => c.componentKey === 'web')!;
    await act(() =>
      result.current.updateComponent.mutateAsync({
        projectId: web.projectId,
        id: web.id,
        patch: { criticality: 'critical' },
      }),
    );
    await waitFor(() => expect(result.current.report.data!.risk!.score).toBeGreaterThan(score));

    await act(() => result.current.createProject.mutateAsync({ name: 'Search' }));
    await waitFor(() => expect(result.current.projects.data).toHaveLength(4));
    await expect(
      act(() => result.current.createProject.mutateAsync({ name: 'Customer platform' })),
    ).rejects.toThrow('already exists');
  });
});
