import type { DependencyGraph, GraphEdge, GraphNode } from '@bifrost/shared';

/**
 * Keeps a repository in the graph while it cannot be read.
 *
 * Without it, an expired token or an outage of GitHub would make the repository and everything that
 * depends on it disappear. Its part is taken from the previous graph instead, and the project says
 * in its limitations that this part is old.
 */
export function carryOver(
  next: DependencyGraph,
  previous: DependencyGraph,
  unreadable: ReadonlySet<string>,
): { graph: DependencyGraph; carried: Set<string> } {
  const known = new Map(previous.nodes.map((node) => [node.id, node]));
  const nodes = new Map(next.nodes.map((node) => [node.id, node]));
  const edges = new Map(next.edges.map((edge) => [edge.id, edge]));
  const carried = new Set<string>();
  const isOld = (node: GraphNode | undefined): node is GraphNode =>
    node?.repoKey !== undefined && unreadable.has(node.repoKey);

  for (const node of previous.nodes) {
    if (!isOld(node)) continue;
    if (!nodes.has(node.id)) nodes.set(node.id, node);
    carried.add(node.repoKey!);
  }
  for (const edge of previous.edges) {
    const [from, to] = [known.get(edge.from), known.get(edge.to)];
    if (!isOld(from) && !isOld(to)) continue;
    // Collections belong to no repository, so nobody else may have brought them along.
    for (const end of [from, to]) {
      if (end && end.repoKey === undefined && !nodes.has(end.id)) nodes.set(end.id, end);
    }
    // The other end may have disappeared from a repository that was read.
    if (nodes.has(edge.from) && nodes.has(edge.to) && !edges.has(edge.id)) {
      edges.set(edge.id, edge);
    }
  }
  const byId = (a: GraphNode | GraphEdge, b: GraphNode | GraphEdge) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return {
    graph: { nodes: [...nodes.values()].sort(byId), edges: [...edges.values()].sort(byId) },
    carried,
  };
}
