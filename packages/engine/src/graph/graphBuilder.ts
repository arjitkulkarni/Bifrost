/**
 * Collects nodes and edges. The same relation found twice stays one edge with the strongest proof,
 * and the finished graph is sorted, so it does not depend on the order in which facts arrive.
 */
import {
  edgeId,
  type Confidence,
  type DependencyGraph,
  type EdgeKind,
  type EdgeProvenance,
  type GraphEdge,
  type GraphNode,
} from '@bifrost/shared';
import { compareText } from '../checks/common';

/** Higher is stronger. */
export const CONFIDENCE_RANK: Record<Confidence, number> = { declared: 2, static: 1, inferred: 0 };

export class GraphBuilder {
  private readonly nodes = new Map<string, GraphNode>();
  private readonly edges = new Map<string, GraphEdge>();

  /** Keeps the first description of a node; callers add the most informative one first. */
  node(node: GraphNode): string {
    if (!this.nodes.has(node.id)) this.nodes.set(node.id, node);
    return node.id;
  }

  has(id: string): boolean {
    return this.nodes.has(id);
  }

  edge(
    from: string,
    kind: EdgeKind,
    to: string,
    confidence: Confidence,
    provenance: EdgeProvenance,
  ): void {
    if (from === to) return;
    const id = edgeId(from, kind, to);
    const known = this.edges.get(id);
    if (known && CONFIDENCE_RANK[known.confidence] >= CONFIDENCE_RANK[confidence]) return;
    this.edges.set(id, { id, from, to, kind, confidence, provenance });
  }

  finish(): DependencyGraph {
    const byId = (a: { id: string }, b: { id: string }) => compareText(a.id, b.id);
    return {
      nodes: [...this.nodes.values()].sort(byId),
      edges: [...this.edges.values()].sort(byId),
    };
  }
}
