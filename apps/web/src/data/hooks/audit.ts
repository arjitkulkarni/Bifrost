import { useCallback } from 'react';
import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import type {
  AuditLogDTO,
  AuditVerifyDTO,
  Paginated,
  ProjectDTO,
  RepositoryDTO,
} from '@bifrost/shared';
import { api } from '@/lib/api';
import { restoreAudit, tamperAudit } from '../actions/tamper';
import { verifyChain } from '../audit';
import { findEntry, loadChain } from '../live/chain';
import { listAudit } from '../queries';
import { rootKey, useChange, useRead } from '../source';
import type { AuditChain, AuditFilters, WorkspaceState } from '../types';
import { useWorkspaceView } from '../view';
import { simulateLatency, workspace } from '../workspace';

/** The audit log. In a live workspace the API only answers these for admins and owners. */

interface AuditReadOptions {
  enabled?: boolean;
}

/** The list and the chain are read at the same pace, so that they end at the same entry. */
const POLL_MS = 20_000;

/** Newest first. */
export const useAuditLog = (
  filters: AuditFilters = {},
  { enabled = true }: AuditReadOptions = {},
) =>
  useRead<Paginated<AuditLogDTO>>(
    ['audit', filters],
    {
      sample: (s) => listAudit(s, filters),
      live: (signal) => api.get('/audit', { query: { ...filters }, signal }),
    },
    {
      enabled,
      keepPrevious: true,
      // A search reads every entry the organisation has. Once is enough.
      poll: () => (filters.q ? false : POLL_MS),
    },
  );

/**
 * One entry by its number, or null when there is none. For entries that lie before the part of the
 * chain that useAuditChain loads.
 */
export const useAuditEntry = (seq: number, { enabled = true }: AuditReadOptions = {}) =>
  useRead<AuditLogDTO | null>(
    ['audit-entry', seq],
    {
      sample: ({ audit }) => audit.find((entry) => entry.seq === seq) ?? null,
      live: (signal) => findEntry(seq, signal),
    },
    { enabled },
  );

const CHAIN = 'audit-chain';

const sampleChain = ({ organization, audit, tampered }: WorkspaceState): AuditChain => ({
  organizationId: organization.id,
  entries: audit,
  earlier: 0,
  original: tampered,
});

/** The entries in the order they were written, for checking and drawing them as a chain. */
export const useAuditChain = ({ enabled = true }: AuditReadOptions = {}) => {
  const view = useWorkspaceView();
  const client = useQueryClient();
  return useRead<AuditChain>(
    [CHAIN],
    {
      sample: sampleChain,
      live: (signal) =>
        loadChain(view.kind === 'live' ? view.organizationId : '', {
          signal,
          known: client.getQueryData<AuditChain>([...rootKey(view), CHAIN]),
        }),
    },
    { enabled, poll: () => POLL_MS },
  );
};

/**
 * Reads the chain again from the start, for a check. What is on screen may be minutes old, and
 * checking that would say nothing about what is stored now.
 */
export function useReadAuditChain(): () => Promise<AuditChain> {
  const view = useWorkspaceView();
  const client = useQueryClient();
  return useCallback(async () => {
    if (view.kind !== 'live') return sampleChain(await workspace.getState());
    const key = [...rootKey(view), CHAIN];
    const atLeast = client.getQueryData<AuditChain>(key)?.entries.length;
    const chain = await loadChain(view.organizationId, { atLeast });
    client.setQueryData(key, chain);
    // The list below the chain must not go on showing what an entry said before.
    void client.invalidateQueries({ queryKey: [...rootKey(view), 'audit'] });
    return chain;
  }, [client, view]);
}

/** mutate(). Recomputes every hash of the chain: in this browser for the sample, else on the API. */
export function useVerifyAudit(): UseMutationResult<AuditVerifyDTO, Error, void> {
  const view = useWorkspaceView();
  return useMutation<AuditVerifyDTO, Error, void>({
    mutationFn: async () => {
      if (view.kind === 'live') return api.get('/audit/verify');
      await simulateLatency();
      const state = await workspace.getState();
      return verifyChain(state.organization.id, state.audit);
    },
  });
}

/** How an entry names a repository: by its id, or only by its name when it is about a component. */
export type RepositoryRef = { id: string } | { name: string };

/**
 * The project a repository belongs to, or null when it is not connected any more. An entry names the
 * repository only, and the page about it is the one of its project.
 */
export const useProjectOfRepository = (ref: RepositoryRef | null) => {
  const isIt = (r: Pick<RepositoryDTO, 'id' | 'fullName' | 'repoKey'>) =>
    ref !== null && ('id' in ref ? r.id === ref.id : [r.fullName, r.repoKey].includes(ref.name));
  return useRead<string | null>(
    ['project-of-repository', ref],
    {
      sample: (s) => s.repositories.find(isIt)?.projectId ?? null,
      live: async (signal) => {
        const projects = await api.get<ProjectDTO[]>('/projects', { signal });
        const found = await Promise.all(
          projects.map(async ({ id }) => {
            const path = `/projects/${encodeURIComponent(id)}/repositories`;
            return (await api.get<RepositoryDTO[]>(path, { signal })).some(isIt) ? id : null;
          }),
        );
        return found.find((id) => id !== null) ?? null;
      },
    },
    { enabled: ref !== null },
  );
};

/**
 * Sample only. mutate() alters the latest BLOCKED decision; mutate({ seq }) alters a chosen entry.
 * Resolves with the altered entry.
 */
export const useTamperAudit = () =>
  useChange<{ seq?: number } | void, AuditLogDTO>({ sample: (s, v) => tamperAudit(s, v?.seq) });
/** Sample only. mutate(). Puts the original entry back. */
export const useRestoreAudit = () => useChange({ sample: (s, _: void) => restoreAudit(s) });
