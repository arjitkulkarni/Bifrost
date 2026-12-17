/**
 * What the impact analysis says about components: who owns an affected node, and how the change
 * reached each component.
 *
 * The risk engine receives node ids, not the graph, so ownership is established from three facts
 * only: the component id itself, a `contains` step on an impact path, or the node's repository
 * having exactly one affected component. The third fact is only an assumption, because the node may
 * belong to no component at all (a script outside every component path, for example). It is good
 * enough to blame a component for a failure, but never to credit it with a pass. With several
 * candidates ownership stays open, and callers must treat it as open instead of picking one.
 */
import type { ImpactAnalysis, ImpactedNode } from '@bifrost/shared';
import { compareText, uniqueSorted } from './evidence';

/** Edges that group or observe code. Crossing one does not mean that anything depends on the change. */
const NON_DEPENDENCY_EDGES: ReadonlySet<string> = new Set(['contains', 'validates']);

const REPOSITORY_SCOPED = [
  'component',
  'module',
  'endpoint',
  'migration',
  'env',
  'test',
  'environment',
];
const OWNED_BY_COMPONENTS = ['module', 'endpoint', 'migration', 'env'];
/** That a variable is set or that a migration looks fine shows nothing about the code around it. */
const SPEAKS_FOR_COMPONENT: ReadonlySet<string> = new Set(['component', 'module', 'endpoint']);

export interface ComponentReach {
  componentId: string;
  /**
   * dependency: affected code in it depends on the change.
   * direct: the only affected code in it is code the pull request edited.
   * unclear: affected through a dependency as far as we can tell, but not provably.
   */
  kind: 'dependency' | 'direct' | 'unclear';
}

export interface Reach {
  /** Affected component ids, unique and sorted. */
  components: string[];
  hasImpact: boolean;
  byComponent: ComponentReach[];
  /** Repositories reached beyond the ones that were edited. */
  crossedRepositories: string[];
  ownershipOf(nodeId: string): Ownership;
}

export interface Ownership {
  /** Affected components that may own the node: several when open, none if the node is unrelated. */
  candidates: string[];
  /** True when the single candidate is established by the impact analysis and not assumed. */
  isProven: boolean;
}

const kindOf = (nodeId: string): string => nodeId.slice(0, Math.max(0, nodeId.indexOf(':')));

/** True for nodes whose check result says something about the component that owns them. */
export const speaksForComponent = (nodeId: string): boolean =>
  SPEAKS_FOR_COMPONENT.has(kindOf(nodeId));

/** Repository key inside a node id such as `module:acme/api:src/x.ts`, or undefined (collections). */
export function repositoryOf(nodeId: string): string | undefined {
  const kindEnd = nodeId.indexOf(':');
  if (kindEnd < 0) return undefined;
  const kind = nodeId.slice(0, kindEnd);
  if (kind === 'repo') return nodeId.slice(kindEnd + 1) || undefined;
  if (!REPOSITORY_SCOPED.includes(kind)) return undefined;
  const repoEnd = nodeId.indexOf(':', kindEnd + 1);
  return repoEnd < 0 ? undefined : nodeId.slice(kindEnd + 1, repoEnd) || undefined;
}

/** `component:acme/web:storefront` → "storefront (acme/web)". */
export function componentLabel(componentId: string): string {
  const repo = repositoryOf(componentId);
  if (repo === undefined || !componentId.startsWith('component:')) return componentId;
  return `${componentId.slice('component:'.length + repo.length + 1)} (${repo})`;
}

/** Dependency steps between the change and the node; 0 means the code itself was edited. */
function dependencySteps(node: ImpactedNode): number {
  if (node.via.length === 0) return node.distance;
  return node.via.filter((kind) => !NON_DEPENDENCY_EDGES.has(kind)).length;
}

export function analyseReach(impact: ImpactAnalysis): Reach {
  const impacted = [...impact.impacted].sort((a, b) => compareText(a.nodeId, b.nodeId));
  const components = uniqueSorted(impact.affectedComponents);
  const ownershipOf = ownerLookup(impact, impacted, components);

  const seen = new Set<string>();
  const dependent = new Set<string>();
  const possiblyDependent = new Set<string>();
  const edited = new Set(impact.changed.map((c) => repositoryOf(c.nodeId)));
  const reached = new Set(components.map(repositoryOf));

  for (const node of impacted) {
    const owners = ownershipOf(node.nodeId).candidates;
    const viaDependency = dependencySteps(node) > 0;
    const repo = repositoryOf(node.nodeId);
    // A test selected for the change is neither: it was not edited and nothing in it can break.
    if (viaDependency) reached.add(repo);
    else if (node.distance === 0) edited.add(repo);
    for (const owner of owners) {
      if (owners.length === 1) seen.add(owner);
      if (viaDependency) (owners.length === 1 ? dependent : possiblyDependent).add(owner);
    }
  }

  const reachOf = (id: string): ComponentReach['kind'] => {
    if (dependent.has(id)) return 'dependency';
    // "Only edited" lowers the score, so it has to be established rather than assumed.
    return possiblyDependent.has(id) || !seen.has(id) ? 'unclear' : 'direct';
  };

  return {
    components,
    hasImpact: impacted.length > 0 || components.length > 0,
    byComponent: components.map((componentId) => ({ componentId, kind: reachOf(componentId) })),
    crossedRepositories: crossed(reached, edited),
    ownershipOf,
  };
}

function crossed(reached: Set<string | undefined>, edited: Set<string | undefined>): string[] {
  const known = (set: Set<string | undefined>) => [...set].filter((r) => r !== undefined);
  const origins = new Set(known(edited));
  const others = uniqueSorted(known(reached).filter((r) => !origins.has(r)));
  // Without a known origin one of the repositories must be it; the rest were crossed into.
  return origins.size > 0 ? others : others.slice(1);
}

function ownerLookup(
  impact: ImpactAnalysis,
  impacted: readonly ImpactedNode[],
  components: readonly string[],
): Reach['ownershipOf'] {
  const isComponent = new Set(components);
  const affected = new Set(impact.changed.map((c) => c.nodeId));
  const proven = new Map<string, string>();
  for (const node of impacted) {
    affected.add(node.nodeId);
    node.via.forEach((kind, step) => {
      const child = node.path[step];
      const parent = node.path[step + 1];
      if (kind !== 'contains' || child === undefined || parent === undefined) return;
      if (isComponent.has(parent) && !proven.has(child)) proven.set(child, parent);
    });
  }

  const byRepository = new Map<string, string[]>();
  for (const id of components) {
    const repo = repositoryOf(id);
    if (repo !== undefined) byRepository.set(repo, [...(byRepository.get(repo) ?? []), id]);
  }

  return (id) => {
    const owner = isComponent.has(id) ? id : proven.get(id);
    if (owner !== undefined) return { candidates: [owner], isProven: true };
    const repo = repositoryOf(id);
    const mayBeOwned = affected.has(id) && OWNED_BY_COMPONENTS.includes(kindOf(id));
    const candidates = mayBeOwned && repo !== undefined ? byRepository.get(repo) : undefined;
    return { candidates: candidates ?? [], isProven: false };
  };
}
