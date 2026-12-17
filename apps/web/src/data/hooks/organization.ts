import { useMutation, useQuery, type UseMutationResult } from '@tanstack/react-query';
import type {
  IntegrationDTO,
  JobsHealthDTO,
  MemberDTO,
  MetaDTO,
  OrganizationDTO,
  ProjectDTO,
  RepositoryDTO,
  Role,
} from '@bifrost/shared';
import { api } from '@/lib/api';
import {
  addMember,
  changeMemberRole,
  removeMember,
  updateOrganization,
  type OrganizationPatch,
} from '../actions/organization';
import { WorkspaceError } from '../errors';
import { useChange, useRead } from '../source';
import { useWorkspaceView } from '../view';
import { workspace } from '../workspace';

/** The organisation: settings, members, connected services, background jobs, and the server. */

export const useOrganization = () =>
  useRead<OrganizationDTO>(['organization'], {
    sample: (s) => s.organization,
    live: (signal) => api.get('/org', { signal }),
  });

/** mutate({ name?, aiEnabled?, aiModel?, dataRetentionDays? }) */
export const useUpdateOrganization = () =>
  useChange<OrganizationPatch, OrganizationDTO>({
    sample: updateOrganization,
    live: (v) => api.patch('/org', v),
  });

// ── members ──

const memberPath = (userId: string) => `/org/members/${encodeURIComponent(userId)}`;

export const useMembers = () =>
  useRead<MemberDTO[]>(['members'], {
    sample: (s) => s.members,
    live: (signal) => api.get('/org/members', { signal }),
  });

/** mutate({ email, role, name? }). A live workspace takes people who have an account already. */
export const useAddMember = () =>
  useChange<{ email: string; role: Role; name?: string }, MemberDTO>({
    sample: addMember,
    live: ({ email, role }) => api.post('/org/members', { email, role }),
  });

/** mutate({ userId, role }) */
export const useChangeMemberRole = () =>
  useChange<{ userId: string; role: Role }, MemberDTO>({
    sample: changeMemberRole,
    live: ({ userId, role }) => api.patch(memberPath(userId), { role }),
  });

/** mutate(userId) */
export const useRemoveMember = () =>
  useChange<string, unknown>({
    sample: removeMember,
    live: (userId) => api.del(memberPath(userId)),
  });

/**
 * Live only. mutate() ends the membership of the person who is signed in. The API ends their
 * session with it, so nothing is read again here: the caller has to sign out.
 */
export function useLeaveOrganization(): UseMutationResult<void, Error, void> {
  const view = useWorkspaceView();
  return useMutation<void, Error, void>({
    mutationFn: async () => {
      if (view.kind !== 'live')
        throw new WorkspaceError('invalid', 'The sample workspace cannot be left.');
      await api.del(memberPath(view.actor.id));
    },
    retry: false,
  });
}

// ── connected services, live only ──

/** GitHub or Vercel was too slow to confirm a token. The API goes on asking behind the scenes. */
function isUnconfirmed({ provider, status, details }: IntegrationDTO): boolean {
  if (provider === 'xai') return false;
  if (status === 'env') return details.checkedAt === null;
  return status !== 'not_connected' && Array.isArray(details.notes) && details.notes.length > 0;
}

export const useIntegrations = () =>
  useRead<IntegrationDTO[]>(
    ['integrations'],
    { live: (signal) => api.get('/integrations', { signal }) },
    { poll: (integrations) => (integrations?.some(isUnconfirmed) ? 15_000 : false) },
  );

/** Live only. The repositories of every project. One that is part of two projects comes twice. */
export const useAllRepositories = ({ enabled = true }: { enabled?: boolean } = {}) =>
  useRead<RepositoryDTO[]>(
    ['all-repositories'],
    {
      live: async (signal) => {
        const projects = await api.get<ProjectDTO[]>('/projects', { signal });
        const lists = projects.map(({ id }) =>
          api.get<RepositoryDTO[]>(`/projects/${encodeURIComponent(id)}/repositories`, { signal }),
        );
        return (await Promise.all(lists)).flat();
      },
    },
    { enabled },
  );

/** mutate({ token }). The token is checked against GitHub, stored encrypted and never shown again. */
export const useConnectGithub = () =>
  useChange({
    live: (v: { token: string }) => api.put<IntegrationDTO>('/integrations/github', v),
  });

export interface VercelInput {
  /** Leave it out to keep the token that is in use and change only the rest. */
  token?: string;
  teamId?: string;
  /** "owner/name" to the id or name of a Vercel project. Replaces the list that was there. */
  projects: Record<string, string>;
}

/** mutate({ token?, teamId?, projects }) */
export const useConnectVercel = () =>
  useChange({ live: (v: VercelInput) => api.put<IntegrationDTO>('/integrations/vercel', v) });

/** mutate('github' | 'vercel'). Deletes the stored token. */
export const useDisconnectIntegration = () =>
  useChange({
    live: (provider: 'github' | 'vercel') => api.del(`/integrations/${provider}`),
  });

// ── background work and the server ──

/** Live only, for admins. */
export const useJobsHealth = ({ enabled = true }: { enabled?: boolean } = {}) =>
  useRead<JobsHealthDTO>(
    ['jobs-health'],
    { live: (signal) => api.get('/jobs/health', { signal }) },
    { enabled, poll: () => 10_000 },
  );

/**
 * Live only, for admins. mutate() restarts work that was lost together with a process, ends
 * overdue runs, deletes what is older than the organisation keeps, and starts whatever is waiting.
 */
export const useSweepJobs = () =>
  useChange({ live: (_: void) => api.post<JobsHealthDTO>('/jobs/sweep') });

/**
 * What this server can do, for example whether it may read repositories from its own disk. Public,
 * so it also answers without an account; which tokens may be used depends on the organisation.
 */
export function useServerMeta() {
  const view = useWorkspaceView();
  return useQuery({
    queryKey: ['api-meta', view.kind === 'live' ? view.organizationId : null],
    queryFn: ({ signal }) => api.get<MetaDTO>('/meta', { signal }),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** Sample only. mutate(). Drops every change and starts again from fresh sample data. */
export function useResetWorkspace(): UseMutationResult<void, Error, void> {
  return useMutation<void, Error, void>({ mutationFn: () => workspace.reset() });
}
