import { nodeId, type DependencyGraph, type ImpactAnalysis, type NodeKind } from '@bifrost/shared';
import type { FileChange, RepoModel } from '../types';
import { changesForRepo, compareText, isDocumentation, sortedUnique } from '../checks/common';
import { componentKeyForFile } from '../util/paths';

/** Node kinds whose id ends in a file path, so that a removed file can still be assigned by path. */
const FILE_KINDS: ReadonlySet<NodeKind | null> = new Set(['module', 'testSuite', 'migration']);

/**
 * What does the change reach? Resolves the node ids of an impact analysis to repositories and
 * components, so the planner can tell the pull request's own code from code it only affects.
 */

export interface AffectedNode {
  id: string;
  kind: NodeKind | null;
  repoKey?: string;
  componentId?: string;
}

export interface AffectedComponent {
  nodeId: string;
  repoKey: string;
  name: string;
}

export interface AffectedScope {
  nodes: AffectedNode[];
  components: AffectedComponent[];
  /** Changed files of the PR repository that no component claims and that are not plain documentation. */
  unownedFiles: string[];
  /** True for nodes the change touches itself, false for everything it only reaches. */
  isChanged(id: string): boolean;
  /** Resolve any node id the same way, e.g. the ones evidence is related to. */
  resolve(id: string): AffectedNode;
}

/** Id prefixes as built by `nodeId` in @bifrost/shared. */
const KIND_BY_PREFIX = new Map<string, NodeKind>([
  ['repo', 'repository'],
  ['component', 'component'],
  ['module', 'module'],
  ['endpoint', 'endpoint'],
  ['collection', 'collection'],
  ['migration', 'migration'],
  ['env', 'envVar'],
  ['test', 'testSuite'],
  ['environment', 'environment'],
]);

export function affectedScope(input: {
  head: readonly RepoModel[];
  impact: ImpactAnalysis;
  graph: DependencyGraph;
  changes: readonly FileChange[];
  prRepoKey: string;
}): AffectedScope {
  const { head, impact, graph, prRepoKey } = input;
  const repoKeys = head.map((m) => m.repoKey).sort((a, b) => b.length - a.length);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  const componentIds = new Set(impact.affectedComponents);
  const unownedFiles: string[] = [];
  const prRepo = head.find((m) => m.repoKey === prRepoKey);
  for (const change of changesForRepo(input.changes, prRepoKey)) {
    // Stylesheets, manifests and the like have no graph node but still belong to a component.
    if (isDocumentation(change.path)) continue;
    const owner = componentKeyForFile(prRepo?.config ?? null, change.path);
    if (owner !== undefined) componentIds.add(nodeId.component(prRepoKey, owner));
    else unownedFiles.push(change.path);
  }

  const configs = new Map(head.map((m) => [m.repoKey, m.config]));
  /** Removed files and endpoints are absent from the head graph, so their id has to speak for them. */
  const resolve = (id: string): AffectedNode => {
    const node = byId.get(id);
    const prefix = id.slice(0, Math.max(0, id.indexOf(':')));
    const rest = id.slice(prefix.length + 1);
    const repoKey =
      node?.repoKey ?? repoKeys.find((key) => rest === key || rest.startsWith(`${key}:`));
    const kind = node?.kind ?? KIND_BY_PREFIX.get(prefix) ?? null;
    const owner =
      !node && repoKey !== undefined && FILE_KINDS.has(kind)
        ? componentKeyForFile(configs.get(repoKey) ?? null, rest.slice(repoKey.length + 1))
        : undefined;
    const componentId = owner === undefined ? node?.componentId : nodeId.component(repoKey!, owner);
    return {
      id,
      kind,
      ...(repoKey === undefined ? {} : { repoKey }),
      ...(componentId === undefined ? {} : { componentId }),
    };
  };

  const changedIds = new Set(impact.changed.map((c) => c.nodeId));
  const ids = sortedUnique([
    ...changedIds,
    ...impact.impacted.map((n) => n.nodeId),
    ...componentIds,
  ]);
  const nodes = ids.map(resolve);
  const names = componentNames(head);
  const components = nodes.flatMap((n): AffectedComponent[] => {
    if (n.kind !== 'component' || n.repoKey === undefined || !componentIds.has(n.id)) return [];
    const name = names.get(n.id) ?? byId.get(n.id)?.label ?? n.id.split(':').pop()!;
    return [{ nodeId: n.id, repoKey: n.repoKey, name }];
  });
  return {
    nodes,
    components,
    unownedFiles: sortedUnique(unownedFiles),
    isChanged: (id) => changedIds.has(id),
    resolve,
  };
}

function componentNames(head: readonly RepoModel[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const repo of head) {
    for (const c of repo.config?.components ?? []) {
      names.set(nodeId.component(repo.repoKey, c.id), c.name);
    }
  }
  return names;
}

/** Affected nodes grouped by the other repositories they belong to, sorted by repository. */
export function otherRepositories(
  scope: AffectedScope,
  prRepoKey: string,
): Array<{ repoKey: string; nodes: AffectedNode[] }> {
  const byRepo = new Map<string, AffectedNode[]>();
  for (const node of scope.nodes) {
    if (node.repoKey === undefined || node.repoKey === prRepoKey) continue;
    const nodes = byRepo.get(node.repoKey);
    if (nodes) nodes.push(node);
    else byRepo.set(node.repoKey, [node]);
  }
  return [...byRepo]
    .map(([repoKey, nodes]) => ({ repoKey, nodes }))
    .sort((a, b) => compareText(a.repoKey, b.repoKey));
}
