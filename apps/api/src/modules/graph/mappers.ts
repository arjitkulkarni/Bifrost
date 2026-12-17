import type { DependencyGraph, ProjectGraphDTO } from '@bifrost/shared';
import type { IProject } from '../../db/models';
import { iso } from '../../lib/validation';

export const NO_REPOSITORIES = 'No repository is connected yet, so there is nothing to map.';
const NOT_BUILT =
  'The graph has not been built yet. It appears after the first synchronisation of the repositories.';

export function toProjectGraphDTO(
  project: Pick<IProject, 'graphGeneratedAt' | 'graphSnapshots' | 'graphLimitations'>,
  graph: DependencyGraph,
  hasRepositories: boolean,
): ProjectGraphDTO {
  const byKind: Record<string, number> = {};
  for (const node of graph.nodes) byKind[node.kind] = (byKind[node.kind] ?? 0) + 1;
  return {
    graph,
    generatedAt: iso(project.graphGeneratedAt),
    snapshots: project.graphSnapshots ?? {},
    stats: {
      nodes: graph.nodes.length,
      edges: graph.edges.length,
      byKind,
      inferredEdges: graph.edges.filter((edge) => edge.confidence === 'inferred').length,
    },
    limitations: project.graphGeneratedAt
      ? project.graphLimitations
      : [hasRepositories ? NOT_BUILT : NO_REPOSITORIES],
  };
}
