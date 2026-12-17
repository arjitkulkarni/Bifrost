import type {
  ChangedNode,
  Confidence,
  DependencyGraph,
  EdgeKind,
  GraphEdge,
  ImpactAnalysis,
  ImpactedNode,
} from '@bifrost/shared';

/**
 * Impact analysis over the sample graphs: a breadth-first walk against edge direction, because
 * edges point from the dependent to the dependency. Two kinds are handled separately, as
 * described in packages/shared/src/graph.ts:
 *   contains   a touched part marks its component as affected, and the walk stops there
 *   validates  the tests of a touched module are selected, and the walk stops there
 */

const CONFIDENCE_RANK: Record<Confidence, number> = { declared: 2, static: 1, inferred: 0 };
const weakest = (a: Confidence, b: Confidence): Confidence =>
  CONFIDENCE_RANK[b] < CONFIDENCE_RANK[a] ? b : a;

interface Step {
  next: string;
  edge: GraphEdge;
  /** The walk does not continue through this node. */
  leaf: boolean;
}

function stepsByNode(graph: DependencyGraph): Map<string, Step[]> {
  const steps = new Map<string, Step[]>();
  const componentIds = new Set(graph.nodes.filter((n) => n.kind === 'component').map((n) => n.id));
  for (const edge of graph.edges) {
    // Repositories contain components, but "the repository is affected" tells a reader nothing.
    if (edge.kind === 'contains' && !componentIds.has(edge.from)) continue;
    const leaf = edge.kind === 'contains' || edge.kind === 'validates';
    const list = steps.get(edge.to) ?? [];
    list.push({ next: edge.from, edge, leaf });
    steps.set(edge.to, list);
  }
  for (const list of steps.values()) list.sort((a, b) => a.next.localeCompare(b.next));
  return steps;
}

export function computeImpact(
  graph: DependencyGraph,
  changed: readonly ChangedNode[],
  limitations: readonly string[] = [],
): ImpactAnalysis {
  const steps = stepsByNode(graph);
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const found = new Map<string, ImpactedNode>();
  const queue: string[] = [];
  for (const c of changed) {
    if (found.has(c.nodeId) || !nodes.has(c.nodeId)) continue;
    found.set(c.nodeId, {
      nodeId: c.nodeId,
      distance: 0,
      path: [c.nodeId],
      via: [],
      confidence: 'declared',
    });
    queue.push(c.nodeId);
  }
  while (queue.length > 0) {
    const current = found.get(queue.shift()!)!;
    for (const { next, edge, leaf } of steps.get(current.nodeId) ?? []) {
      if (found.has(next)) continue;
      found.set(next, {
        nodeId: next,
        distance: current.distance + 1,
        path: [...current.path, next],
        via: [...current.via, edge.kind satisfies EdgeKind],
        confidence: weakest(current.confidence, edge.confidence),
      });
      if (!leaf) queue.push(next);
    }
  }
  const impacted = [...found.values()].sort(
    (a, b) => a.distance - b.distance || a.nodeId.localeCompare(b.nodeId),
  );
  const affected = new Set<string>();
  for (const { nodeId } of impacted) {
    const node = nodes.get(nodeId)!;
    if (node.kind === 'component') affected.add(node.id);
    else if (node.componentId) affected.add(node.componentId);
  }
  return {
    changed: [...changed],
    impacted,
    affectedComponents: [...affected].sort(),
    limitations: [...limitations],
  };
}

/** The part of the graph a reviewer needs to see: changed and impacted nodes, and the edges between them. */
export function impactSubgraph(graph: DependencyGraph, impact: ImpactAnalysis): DependencyGraph {
  const ids = new Set(impact.impacted.map((n) => n.nodeId));
  return {
    nodes: graph.nodes.filter((n) => ids.has(n.id)),
    edges: graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
  };
}
