import type { DependencyGraph, GraphNode, ImpactAnalysis } from '@bifrost/shared';

/**
 * The part of the dependency graph that a report shows: what changed, what it reaches, and how.
 * The whole graph of a project can have tens of thousands of nodes and says nothing about the rest.
 */

const MAX_NODES = 400;

export interface ImpactGraph {
  graph: DependencyGraph;
  limitations: string[];
}

/**
 * `before` is the graph without the pull request. Files and endpoints that it removes exist only
 * there, and they are often what the report is about.
 */
export function impactGraphOf(
  impact: ImpactAnalysis,
  head: DependencyGraph,
  before: DependencyGraph,
): ImpactGraph {
  const current = new Set(head.nodes.map((node) => node.id));
  const isGone = (id: string) => !current.has(id);
  const nodes = new Map<string, GraphNode>(
    [
      ...before.nodes.map((node) => ({ ...node, meta: { ...node.meta, removed: true } })),
      ...head.nodes,
    ].map((node) => [node.id, node]),
  );

  // Nearest first, so that a cut takes away what is furthest from the change. Every node comes
  // with its whole path, because one without a connection would look like a mistake.
  const wanted = new Set<string>();
  const leftOut = new Set<string>();
  const show = (id: string, path: readonly string[]) => {
    const added = new Set([...path, id].filter((step) => nodes.has(step) && !wanted.has(step)));
    if (wanted.size + added.size > MAX_NODES) leftOut.add(id);
    else for (const step of added) wanted.add(step);
  };
  for (const { nodeId } of impact.changed) show(nodeId, []);
  for (const { nodeId, path } of [...impact.impacted].sort((a, b) => a.distance - b.distance)) {
    show(nodeId, path);
  }

  const edges = [
    ...head.edges,
    // What was connected before and is not any more has no place here, unless an end is gone.
    ...before.edges.filter((edge) => isGone(edge.from) || isGone(edge.to)),
  ].filter((edge) => wanted.has(edge.from) && wanted.has(edge.to));
  return {
    graph: { nodes: [...wanted].map((id) => nodes.get(id)!), edges },
    limitations:
      leftOut.size > 0
        ? [
            `The graph of this report shows the ${wanted.size} parts nearest to the change. ${leftOut.size} more are affected. They are not in the picture, but they count for the decision`,
          ]
        : [],
  };
}
