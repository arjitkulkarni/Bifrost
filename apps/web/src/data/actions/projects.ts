import type {
  ComponentDTO,
  ComponentKind,
  Criticality,
  ProjectDTO,
  ReleaseDTO,
  ReleaseOutcome,
  RiskPolicy,
} from '@bifrost/shared';
import { derivePull, toProject, toRelease } from '../derive';
import { WorkspaceError } from '../errors';
import { randomId } from '../ids';
import { DEFAULT_POLICY, validatePolicy } from '../policy';
import type { Change } from '../store';
import type {
  PolicyUpdateResult,
  StoredProject,
  StoredPull,
  StoredRelease,
  WorkspaceState,
} from '../types';
import { audit, iso, pullLabel, requireRole, requireText, type Context } from './common';

/** Changes to projects, policies, components and release outcomes. */

function findProject(state: WorkspaceState, id: string): StoredProject {
  const project = state.projects.find((p) => p.id === id);
  if (!project)
    throw new WorkspaceError('not_found', 'This project does not exist in the workspace.');
  return project;
}

const openPulls = (state: WorkspaceState, projectId: string) =>
  Object.values(state.pulls).filter((p) => p.projectId === projectId && p.githubState === 'open');

/** Compares decisions before and after a change, and notes each difference on the pull request's timeline. */
function noteDecisionChanges(
  before: WorkspaceState,
  after: WorkspaceState,
  projectId: string,
  why: string,
  ctx: Context,
) {
  const changed: PolicyUpdateResult['changed'] = [];
  const pulls: Record<string, StoredPull> = { ...after.pulls };
  const at = iso(ctx.now);
  for (const pull of openPulls(after, projectId)) {
    // Read "before" first: the derived values are cached per pull request for one policy at a time.
    const from = derivePull(before, pull).assessment.decision;
    const { decision: to, score } = derivePull(after, pull).assessment;
    if (from === to) continue;
    changed.push({ pullRequestId: pull.id, number: pull.number, title: pull.title, from, to });
    const event = {
      at,
      type: 'reassessed',
      title: why,
      detail: `${from} became ${to} (score ${score})`,
      actor: ctx.actor.name,
    };
    pulls[pull.id] = { ...pull, assessedAt: at, updatedAt: at, events: [...pull.events, event] };
  }
  return { state: { ...after, pulls }, changed };
}

/** Decisions are derived from the current policy, so saving the policy is what recomputes them. */
export function updatePolicy(
  state: WorkspaceState,
  input: { projectId: string; policy: RiskPolicy },
  ctx: Context,
): Change<PolicyUpdateResult> {
  const project = findProject(state, input.projectId);
  requireRole(ctx.actor, 'admin', 'Changing the risk policy');
  const problems = validatePolicy(input.policy);
  if (problems.length > 0) throw new WorkspaceError('invalid', problems.join(' '));

  const revision = Number(/@(\d+)$/.exec(project.policy.version)?.[1] ?? 1) + 1;
  const policy: RiskPolicy = { ...input.policy, version: `policy@${revision}` };
  const updated: WorkspaceState = {
    ...state,
    projects: state.projects.map((p) =>
      p.id === project.id ? { ...p, policy, updatedAt: iso(ctx.now) } : p,
    ),
  };
  const noted = noteDecisionChanges(state, updated, project.id, 'Risk policy changed', ctx);
  const metadata = {
    name: project.name,
    version: policy.version,
    weights: policy.weights,
    warnAtScore: policy.warnAtScore,
    blockAtScore: policy.blockAtScore,
    gatesEnabled: policy.gates.filter((g) => g.enabled).map((g) => g.id),
    decisionsChanged: noted.changed.map((c) => c.number),
  };
  return {
    state: noted.state,
    result: {
      project: toProject(noted.state, project.id),
      changed: noted.changed,
      reassessed: openPulls(state, project.id).length,
    },
    audit: [audit(ctx, 'policy.updated', 'project', project.id, metadata)],
  };
}

export function createProject(
  state: WorkspaceState,
  input: { name: string; description?: string },
  ctx: Context,
): Change<ProjectDTO> {
  requireRole(ctx.actor, 'admin', 'Creating a project');
  const name = requireText(input.name, 'The project name', 2, 100);
  const slug =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'project';
  if (state.projects.some((p) => p.slug === slug)) {
    throw new WorkspaceError(
      'conflict',
      `A project called "${name}" already exists. Choose another name.`,
    );
  }
  const project: StoredProject = {
    id: randomId(),
    name,
    slug,
    description: (input.description ?? '').trim().slice(0, 1_000),
    policy: DEFAULT_POLICY,
    createdAt: iso(ctx.now),
    updatedAt: iso(ctx.now),
  };
  const emptyGraph = {
    graph: { nodes: [], edges: [] },
    generatedAt: null,
    snapshots: {},
    limitations: ['No repository is connected yet, so there is nothing to map.'],
  };
  const next: WorkspaceState = {
    ...state,
    projects: [...state.projects, project],
    graphs: { ...state.graphs, [project.id]: emptyGraph },
  };
  return {
    state: next,
    result: toProject(next, project.id),
    audit: [audit(ctx, 'project.created', 'project', project.id, { name })],
  };
}

export interface ComponentPatch {
  name?: string;
  kind?: ComponentKind;
  paths?: string[];
  criticality?: Criticality;
}

/** Criticality feeds the dependency factor, so open pull requests are assessed again. */
export function updateComponent(
  state: WorkspaceState,
  input: { id: string; patch: ComponentPatch },
  ctx: Context,
): Change<ComponentDTO> {
  const component = state.components.find((c) => c.id === input.id);
  if (!component)
    throw new WorkspaceError('not_found', 'This component does not exist in the workspace.');
  requireRole(ctx.actor, 'admin', 'Editing a component');
  const { patch } = input;
  const paths = patch.paths?.map((p) => p.trim()).filter(Boolean);
  if (paths?.length === 0)
    throw new WorkspaceError('invalid', 'A component needs at least one path.');
  const next: ComponentDTO = {
    ...component,
    ...(patch.name !== undefined
      ? { name: requireText(patch.name, 'The component name', 1, 120) }
      : {}),
    ...(patch.kind ? { kind: patch.kind } : {}),
    ...(paths ? { paths } : {}),
    ...(patch.criticality ? { criticality: patch.criticality } : {}),
    source: 'manual',
  };

  let updated: WorkspaceState = {
    ...state,
    components: state.components.map((c) => (c.id === next.id ? next : c)),
  };
  const stored = state.graphs[component.projectId];
  if (stored && next.name !== component.name) {
    const nodes = stored.graph.nodes.map((n) =>
      n.id === next.nodeId ? { ...n, label: next.name } : n,
    );
    updated = {
      ...updated,
      graphs: {
        ...state.graphs,
        [component.projectId]: { ...stored, graph: { ...stored.graph, nodes } },
      },
    };
  }
  const noted = noteDecisionChanges(
    state,
    updated,
    component.projectId,
    `${next.name} was edited`,
    ctx,
  );
  const metadata = {
    component: component.componentKey,
    repository: component.repoKey,
    criticality: next.criticality,
    changed: Object.keys(patch),
  };
  return {
    state: noted.state,
    result: next,
    audit: [audit(ctx, 'component.updated', 'component', component.id, metadata)],
  };
}

const OUTCOMES: readonly ReleaseOutcome[] = ['healthy', 'degraded', 'incident', 'rolled_back'];

export interface OutcomeInput {
  id: string;
  outcome: ReleaseOutcome;
  note?: string;
  incidentUrl?: string;
}

export function recordOutcome(
  state: WorkspaceState,
  input: OutcomeInput,
  ctx: Context,
): Change<ReleaseDTO> {
  const release = state.releases.find((r) => r.id === input.id);
  if (!release)
    throw new WorkspaceError('not_found', 'This release does not exist in the workspace.');
  requireRole(ctx.actor, 'reviewer', 'Recording an outcome');
  if (!OUTCOMES.includes(input.outcome)) {
    throw new WorkspaceError('invalid', 'Choose healthy, degraded, incident or rolled back.');
  }
  const incidentUrl = input.incidentUrl?.trim() || null;
  if (incidentUrl && !/^https?:\/\/\S+$/.test(incidentUrl)) {
    throw new WorkspaceError('invalid', 'The incident link has to start with http:// or https://.');
  }
  const next: StoredRelease = {
    ...release,
    outcome: input.outcome,
    outcomeNote: (input.note ?? '').trim().slice(0, 2_000),
    incidentUrl,
    outcomeRecordedAt: iso(ctx.now),
  };
  const nextState = {
    ...state,
    releases: state.releases.map((r) => (r.id === next.id ? next : r)),
  };
  const metadata = {
    ...pullLabel(state.pulls[release.pullRequestId]!),
    outcome: next.outcome,
    previous: release.outcome,
  };
  return {
    state: nextState,
    result: toRelease(nextState, next),
    audit: [audit(ctx, 'release.outcome_recorded', 'release', release.id, metadata)],
  };
}
