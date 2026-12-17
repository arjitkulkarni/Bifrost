import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  AnalysisCandidateDTO,
  ComponentDTO,
  ComponentKind,
  ConnectRepositoryInput,
  Criticality,
  DecisionInputDTO,
  LocalRepositoryDTO,
  ProjectDTO,
  ProjectGraphDTO,
  RepositoryDTO,
  RiskPolicy,
  UpdatedProjectDTO,
} from '@bifrost/shared';
import { api } from '@/lib/api';
import {
  createProject,
  updateComponent,
  updatePolicy,
  type ComponentPatch,
} from '../actions/projects';
import { decisionInputs } from '../decisionInputs';
import { toProject, toRepository } from '../derive';
import { WorkspaceError } from '../errors';
import { setUpExample, type ExampleSetup } from '../live/example';
import { expectRebuild, isRebuildExpected, synchronise } from '../live/sync';
import { projectGraph } from '../queries';
import { rootKey, useChange, useRead } from '../source';
import type { PolicyUpdateResult, WorkspaceState } from '../types';
import { useWorkspaceView } from '../view';
import { workspace } from '../workspace';

/** Projects, repositories, components, the dependency graph and the risk policy. */

const projectPath = (id: string) => `/projects/${encodeURIComponent(id)}`;
const repositoriesPath = (projectId: string) => `${projectPath(projectId)}/repositories`;
const componentsPath = (projectId: string) => `${projectPath(projectId)}/components`;

function projectOf(state: WorkspaceState, id: string): ProjectDTO {
  if (!state.projects.some((p) => p.id === id))
    throw new WorkspaceError('not_found', 'This project does not exist in the workspace.');
  return toProject(state, id);
}

// ── projects ──

export const useProjects = () =>
  useRead<ProjectDTO[]>(['projects'], {
    sample: (s) => s.projects.map((p) => toProject(s, p.id)),
    live: (signal) => api.get('/projects', { signal }),
  });

export const useProject = (id: string | null | undefined) =>
  useRead<ProjectDTO>(
    ['project', id],
    {
      sample: (s) => projectOf(s, id!),
      live: (signal) => api.get(projectPath(id!), { signal }),
    },
    { enabled: Boolean(id) },
  );

/** mutate({ name, description? }) */
export const useCreateProject = () =>
  useChange({
    sample: createProject,
    live: (v: { name: string; description?: string }) => api.post<ProjectDTO>('/projects', v),
  });

/** Live only. mutate({ projectId, name?, description? }) */
export const useUpdateProject = () =>
  useChange({
    live: ({ projectId, ...patch }: { projectId: string; name?: string; description?: string }) =>
      api.patch<UpdatedProjectDTO>(projectPath(projectId), patch),
  });

/** Live only. mutate(projectId). Removes everything that belongs to the project. */
export const useDeleteProject = () =>
  useChange({ live: (projectId: string) => api.del(projectPath(projectId)) });

// ── risk policy ──

/**
 * A draft carries the version it was started from. When somebody saved another one since, storing
 * the draft would undo their change without anybody noticing, so it is refused.
 */
function assertStartedFrom(current: RiskPolicy, draft: RiskPolicy): void {
  if (current.version === draft.version) return;
  throw new WorkspaceError(
    'conflict',
    `The policy was saved as ${current.version} while you were editing ${draft.version}. Compare the two, then decide which one to keep.`,
  );
}

/** mutate({ projectId, policy }). `policy.version` names the version that the draft is based on. */
export const useUpdatePolicy = () =>
  useChange<{ projectId: string; policy: RiskPolicy }, PolicyUpdateResult>({
    sample: (state, v, ctx) => {
      assertStartedFrom(projectOf(state, v.projectId).policy, v.policy);
      return updatePolicy(state, v, ctx);
    },
    live: async ({ projectId, policy }) => {
      // The API replaces whatever is stored, so the version is compared here, right before saving.
      const { policy: current } = await api.get<ProjectDTO>(projectPath(projectId));
      assertStartedFrom(current, policy);
      const { policyImpact, ...project } = await api.patch<UpdatedProjectDTO>(
        projectPath(projectId),
        { policy },
      );
      return {
        project,
        changed: policyImpact?.changes ?? [],
        reassessed: policyImpact?.assessed ?? 0,
      };
    },
  });

/** What every open decision of a project is calculated from, to try out a policy or criticality. */
export const useDecisionInputs = (projectId: string | null | undefined) =>
  useRead<DecisionInputDTO[]>(
    ['decision-inputs', projectId],
    {
      sample: (s) => decisionInputs(s, projectId!),
      live: (signal) => api.get(`${projectPath(projectId!)}/decision-inputs`, { signal }),
    },
    { enabled: Boolean(projectId) },
  );

/**
 * The same inputs and the policy as they are at the moment of the call. For an "Undo" in a toast,
 * which outlives the page it came from: what that page had loaded would be out of date by then.
 */
export function useFreshDecisionInputs() {
  const view = useWorkspaceView();
  return async (projectId: string): Promise<{ policy: RiskPolicy; inputs: DecisionInputDTO[] }> => {
    if (view.kind === 'live') {
      const [project, inputs] = await Promise.all([
        api.get<ProjectDTO>(projectPath(projectId)),
        api.get<DecisionInputDTO[]>(`${projectPath(projectId)}/decision-inputs`),
      ]);
      return { policy: project.policy, inputs };
    }
    const state = await workspace.getState();
    return {
      policy: projectOf(state, projectId).policy,
      inputs: decisionInputs(state, projectId),
    };
  };
}

// ── repositories ──

/** Connected, and its first reading is neither done nor failed. */
export const isBeingRead = (r: RepositoryDTO): boolean => r.lastSyncedAt === null && !r.syncError;

export function useRepositories(projectId: string | null | undefined) {
  const query = useRead<RepositoryDTO[]>(
    ['repositories', projectId],
    {
      sample: (s) =>
        s.repositories.filter((r) => r.projectId === projectId).map((r) => toRepository(s, r)),
      live: (signal) => api.get(repositoriesPath(projectId!), { signal }),
    },
    {
      enabled: Boolean(projectId),
      poll: (repositories = []) =>
        repositories.some(isBeingRead) || isRebuildExpected(projectId!, repositories)
          ? 2_000
          : 30_000,
    },
  );
  useRefreshAfterSync(query.data);
  return query;
}

/** A finished synchronisation brings a new graph and new components, which are separate reads. */
function useRefreshAfterSync(repositories: RepositoryDTO[] | undefined): void {
  const client = useQueryClient();
  const view = useWorkspaceView();
  const synced = repositories?.map((r) => `${r.id}@${r.lastSyncedAt ?? ''}`).join();
  const before = useRef(synced);
  useEffect(() => {
    const changed = before.current !== undefined && synced !== before.current;
    before.current = synced;
    if (!changed || view.kind !== 'live') return;
    for (const name of ['graph', 'components', 'project', 'projects', 'decision-inputs'])
      void client.invalidateQueries({ queryKey: [...rootKey(view), name] });
  }, [client, synced, view]);
}

/**
 * A live change after which the API rebuilds the graph by itself. The repositories are then read
 * more often, and the graph and the components as soon as there is a new one.
 */
function useRebuildingChange<V extends { projectId: string }, T>(
  live: (variables: V) => Promise<T>,
) {
  const remember = useRememberReadings();
  return useChange<V, T>({
    live: async (variables) => {
      const rebuilds = remember(variables.projectId);
      const result = await live(variables);
      rebuilds();
      return result;
    },
  });
}

/** Call it before the change, and what it returns after the change, if that rebuilds the graph. */
function useRememberReadings() {
  const client = useQueryClient();
  const view = useWorkspaceView();
  return (projectId: string) => {
    const key = [...rootKey(view), 'repositories', projectId];
    const before = client.getQueryData<RepositoryDTO[]>(key);
    return () => expectRebuild(projectId, before);
  };
}

/** Live only. mutate({ projectId, repository: { provider, fullName, ... } }) */
export const useConnectRepository = () =>
  useRebuildingChange((v: { projectId: string; repository: ConnectRepositoryInput }) =>
    api.post<RepositoryDTO>(repositoriesPath(v.projectId), v.repository),
  );

/** Live only. mutate({ projectId, repositoryId }) */
export const useDisconnectRepository = () =>
  useRebuildingChange((v: { projectId: string; repositoryId: string }) =>
    api.del(`${repositoriesPath(v.projectId)}/${v.repositoryId}`),
  );

/**
 * Live only. mutate({ projectId, repositoryId }). Reads the default branches again and rebuilds the
 * graph. Resolves when that is done, or after a while with `finished: false` when it takes longer.
 */
export const useSyncRepository = () =>
  useChange({
    live: (v: { projectId: string; repositoryId: string }) =>
      synchronise(v.projectId, v.repositoryId),
  });

/** Live only, for admins. Repositories on the API's computer, when the server offers any. */
export const useLocalRepositories = ({ enabled = true }: { enabled?: boolean } = {}) =>
  useRead<LocalRepositoryDTO[]>(
    ['local-repositories'],
    { live: (signal) => api.get('/integrations/local-repositories', { signal }) },
    { enabled },
  );

/**
 * Live only. mutate({ repositories, onStep? }) creates a project, connects the repositories and
 * analyses their branches. Resolves with { projectId } as soon as the analyses have started. After
 * a failure the same call goes on where it stopped.
 */
export const useSetUpExample = () =>
  useChange({ live: (v: ExampleSetup) => setUpExample(v), inSteps: true });

/** Live only. Open pull requests (GitHub) or branches (local) that can be analysed by hand. */
export const useAnalysisCandidates = (
  projectId: string | null | undefined,
  repositoryId: string | null | undefined,
) =>
  useRead<AnalysisCandidateDTO[]>(
    ['candidates', projectId, repositoryId],
    {
      live: (signal) =>
        api.get(`${repositoriesPath(projectId!)}/${repositoryId}/candidates`, { signal }),
    },
    { enabled: Boolean(projectId && repositoryId) },
  );

// ── components and the graph ──

export const useComponents = (projectId: string | null | undefined) =>
  useRead<ComponentDTO[]>(
    ['components', projectId],
    {
      sample: (s) => s.components.filter((c) => c.projectId === projectId),
      live: (signal) => api.get(componentsPath(projectId!), { signal }),
    },
    { enabled: Boolean(projectId) },
  );

/** mutate({ projectId, id, patch: { name?, kind?, paths?, criticality? } }) */
export function useUpdateComponent() {
  const remember = useRememberReadings();
  return useChange({
    sample: (state, v: { projectId: string; id: string; patch: ComponentPatch }, ctx) => {
      const change = updateComponent(state, v, ctx);
      // A component of a configuration file stays one when only its criticality is set here.
      const source = state.components.find((c) => c.id === v.id)!.source;
      const keep = (c: ComponentDTO) => (c.id === v.id ? { ...c, source } : c);
      return {
        ...change,
        state: { ...change.state, components: change.state.components.map(keep) },
        result: keep(change.result),
      };
    },
    live: async ({ projectId, id, patch }) => {
      const rebuilds = remember(projectId);
      const component = await api.patch<ComponentDTO>(`${componentsPath(projectId)}/${id}`, patch);
      // Criticality is an input of the score and not of the graph.
      if (Object.keys(patch).some((field) => field !== 'criticality')) rebuilds();
      return component;
    },
  });
}

export interface ComponentInput {
  repositoryId: string;
  componentKey: string;
  name: string;
  kind: ComponentKind;
  paths: string[];
  criticality: Criticality;
}

/** Live only. mutate({ projectId, component }) */
export const useCreateComponent = () =>
  useRebuildingChange((v: { projectId: string; component: ComponentInput }) =>
    api.post<ComponentDTO>(componentsPath(v.projectId), v.component),
  );

/** Live only, and only for components that were added by hand. mutate({ projectId, id }) */
export const useDeleteComponent = () =>
  useRebuildingChange((v: { projectId: string; id: string }) =>
    api.del(`${componentsPath(v.projectId)}/${v.id}`),
  );

export const useProjectGraph = (projectId: string | null | undefined) =>
  useRead<ProjectGraphDTO>(
    ['graph', projectId],
    {
      sample: (s) => projectGraph(s, projectId!),
      live: (signal) => api.get(`${projectPath(projectId!)}/graph`, { signal }),
    },
    {
      enabled: Boolean(projectId),
      // A project without repositories has no graph to wait for, so looking slows down.
      poll: (graph, answers) =>
        graph?.generatedAt === null ? (answers < 15 ? 4_000 : 30_000) : false,
    },
  );
