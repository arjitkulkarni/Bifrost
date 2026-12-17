import type { Types } from 'mongoose';
import type { DependencyGraph, GraphEdge, GraphNode as GraphNodeDTO } from '@bifrost/shared';
import {
  DependencyEdge,
  GraphNode,
  Project,
  type IDependencyEdge,
  type IGraphNode,
  type IProject,
} from '../../db/models';

/**
 * Stored graphs. Every rebuild writes its rows under a new generation and the project then points
 * to them with one update, so a reader sees the old graph or the new one and never a mixture.
 */

export interface ProjectRef {
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
}

const BATCH = 1000;
const OPTIONS = { lean: true, ordered: false } as const;

/**
 * A number above every earlier one that no other rebuild uses. Two rebuilds can start from the same
 * generation; with a plain counter their rows would end up in one graph.
 */
export function newGeneration(previous: number): number {
  return Math.max(previous + 1, Date.now() * 1000 + Math.floor(Math.random() * 1000));
}

export async function writeGeneration(
  ref: ProjectRef,
  generation: number,
  graph: DependencyGraph,
): Promise<void> {
  const owner = { ...ref, generation };
  const nodes = graph.nodes.map((node) => ({
    ...owner,
    nodeId: node.id,
    kind: node.kind,
    label: node.label,
    repoKey: node.repoKey ?? null,
    componentId: node.componentId ?? null,
    file: node.file ?? null,
    meta: node.meta ?? {},
  }));
  const edges = graph.edges.map(({ id, from, to, kind, confidence, provenance }) => ({
    ...owner,
    edgeId: id,
    from,
    to,
    kind,
    confidence,
    provenance,
  }));
  for (let i = 0; i < nodes.length; i += BATCH) {
    await GraphNode.insertMany(nodes.slice(i, i + BATCH), OPTIONS);
  }
  for (let i = 0; i < edges.length; i += BATCH) {
    await DependencyEdge.insertMany(edges.slice(i, i + BATCH), OPTIONS);
  }
}

/** Makes a generation the current one. False when the project is gone or has moved on meanwhile. */
export async function swapGeneration(
  ref: ProjectRef,
  previous: number,
  next: Pick<
    IProject,
    'graphGeneration' | 'graphGeneratedAt' | 'graphSnapshots' | 'graphLimitations'
  >,
): Promise<boolean> {
  const result = await Project.updateOne(
    { _id: ref.projectId, organizationId: ref.organizationId, graphGeneration: previous },
    { $set: next },
    // The project itself was not edited.
    { timestamps: false },
  );
  return result.matchedCount === 1;
}

export async function deleteGenerations(
  ref: ProjectRef,
  which: { only: number } | { before: number } | 'all',
): Promise<void> {
  const generation =
    which === 'all' ? {} : { generation: 'only' in which ? which.only : { $lt: which.before } };
  const filter = { ...ref, ...generation };
  await Promise.all([GraphNode.deleteMany(filter), DependencyEdge.deleteMany(filter)]);
}

const toNode = (row: IGraphNode): GraphNodeDTO => ({
  id: row.nodeId,
  kind: row.kind,
  label: row.label,
  ...(row.repoKey === null ? {} : { repoKey: row.repoKey }),
  ...(row.componentId === null ? {} : { componentId: row.componentId }),
  ...(row.file === null ? {} : { file: row.file }),
  ...(Object.keys(row.meta ?? {}).length === 0 ? {} : { meta: row.meta }),
});

const toEdge = (row: IDependencyEdge): GraphEdge => ({
  id: row.edgeId,
  from: row.from,
  to: row.to,
  kind: row.kind,
  confidence: row.confidence,
  provenance: row.provenance,
});

export async function readGeneration(
  ref: ProjectRef,
  generation: number,
): Promise<DependencyGraph> {
  const filter = { ...ref, generation };
  const [nodes, edges] = await Promise.all([
    GraphNode.find(filter).sort({ nodeId: 1 }).lean<IGraphNode[]>(),
    DependencyEdge.find(filter).sort({ edgeId: 1 }).lean<IDependencyEdge[]>(),
  ]);
  return { nodes: nodes.map(toNode), edges: edges.map(toEdge) };
}
