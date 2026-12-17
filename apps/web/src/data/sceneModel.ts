import type {
  ComponentDTO,
  DependencyGraph,
  EvidenceRecordDTO,
  GraphNode,
  ImpactAnalysis,
  NodeKind,
} from '@bifrost/shared';
import { parseComponentId } from './ids';

/**
 * Turns a dependency graph into nodes and edges for the 3D scene: data on the left, then service
 * code, endpoints and client code. Types are structural, so this file does not import the scene.
 */

export type SceneStatus = 'changed' | 'failed' | 'warning' | 'passed' | 'unknown' | 'idle';
export interface SceneModelNode {
  id: string;
  label: string;
  sublabel?: string;
  layer: number;
  kind: string;
  status?: SceneStatus;
}

/** Components, repositories and environments group other nodes; drawing them would only add clutter. */
const DRAWN: ReadonlySet<NodeKind> = new Set<NodeKind>([
  'module',
  'endpoint',
  'collection',
  'migration',
  'envVar',
  'testSuite',
]);

const isClient = (n: GraphNode, components: readonly ComponentDTO[]) =>
  components.find((c) => c.nodeId === n.componentId)?.kind === 'frontend';

function layerOf(
  n: GraphNode,
  components: readonly ComponentDTO[],
  callers: ReadonlySet<string>,
): number {
  if (n.kind === 'collection' || n.kind === 'migration' || n.kind === 'envVar')
    return isClient(n, components) ? 3 : 0;
  if (n.kind === 'endpoint') return 2;
  if (isClient(n, components)) return callers.has(n.id) ? 3 : 4;
  // A worker that calls another service sits with the consumers of that service.
  return callers.has(n.id) ? 3 : 1;
}

/** Worst result first: one failure on a node matters more than any number of passes. */
function statusFrom(evidence: readonly EvidenceRecordDTO[], id: string): SceneStatus | null {
  const about = evidence
    .filter((e) => e.category !== 'impact' && e.relatedNodeIds.includes(id))
    .map((e) => e.status);
  if (about.length === 0) return null;
  if (about.includes('failed')) return 'failed';
  if (about.includes('warning')) return 'warning';
  if (about.includes('not_run') || about.includes('unknown')) return 'unknown';
  return about.includes('passed') ? 'passed' : 'unknown';
}

export interface SceneModelOptions {
  components?: readonly ComponentDTO[];
  /** With an impact analysis, changed nodes are marked and unreached nodes stay idle. */
  impact?: ImpactAnalysis | null;
  evidence?: readonly EvidenceRecordDTO[];
}

export function toSceneModel(
  graph: DependencyGraph,
  { components = [], impact, evidence = [] }: SceneModelOptions = {},
) {
  const changed = new Set(impact?.changed.map((c) => c.nodeId));
  const reached = new Set(impact?.impacted.map((n) => n.nodeId));
  const callers = new Set(graph.edges.filter((e) => e.kind === 'consumes').map((e) => e.from));
  const nodes = graph.nodes
    .filter((n) => DRAWN.has(n.kind))
    .map<SceneModelNode>((n) => {
      const proven = statusFrom(evidence, n.id);
      const status: SceneStatus = !impact
        ? 'idle'
        : proven === 'failed'
          ? 'failed'
          : changed.has(n.id)
            ? 'changed'
            : reached.has(n.id)
              ? (proven ?? 'unknown')
              : 'idle';
      return {
        id: n.id,
        label: n.label,
        sublabel:
          n.repoKey?.split('/').pop() ??
          (n.componentId ? parseComponentId(n.componentId).repoKey : undefined),
        layer: layerOf(n, components, callers),
        kind: n.kind,
        status,
      };
    });
  const ids = new Set(nodes.map((n) => n.id));
  const edges = graph.edges
    .filter((e) => e.kind !== 'contains' && ids.has(e.from) && ids.has(e.to))
    .map((e) => ({ from: e.from, to: e.to }));
  return { nodes, edges };
}
