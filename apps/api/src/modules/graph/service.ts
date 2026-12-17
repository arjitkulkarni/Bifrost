import type { Types } from 'mongoose';
import type { DependencyGraph, ProjectGraphDTO } from '@bifrost/shared';
import { Component, Project, Repository, type IComponent, type IProject } from '../../db/models';
import { serviceUnavailable } from '../../lib/errors';
import { findOwnedLean } from '../../lib/tenancy';
import { toProjectGraphDTO } from './mappers';
import { readGeneration } from './store';

const MAX_READS = 5;

/** The stored dependency graph of a project, always complete and from one rebuild. */
export async function readProjectGraph(
  organizationId: Types.ObjectId,
  projectId: Types.ObjectId,
): Promise<ProjectGraphDTO> {
  const ref = { organizationId, projectId };
  for (let attempt = 1; attempt <= MAX_READS; attempt++) {
    const project = await findOwnedLean<IProject>(Project, organizationId, projectId, 'Project');
    const { graphGeneration } = project;
    const [graph, components, repository] = await Promise.all([
      readGeneration(ref, graphGeneration),
      Component.find(ref).select('nodeId name kind criticality').lean<IComponent[]>(),
      Repository.exists(ref),
    ]);
    // A rebuild deletes the old rows as soon as the new ones are current. If that happened just
    // now, some of these may be missing.
    if (await Project.exists({ _id: projectId, organizationId, graphGeneration })) {
      return toProjectGraphDTO(project, withStoredComponents(graph, components), !!repository);
    }
  }
  throw serviceUnavailable('The dependency graph is being rebuilt. Try again in a moment.');
}

/** People rename components and change their criticality between two rebuilds. */
function withStoredComponents(graph: DependencyGraph, components: IComponent[]): DependencyGraph {
  const stored = new Map(components.map((component) => [component.nodeId, component]));
  const nodes = graph.nodes.map((node) => {
    const component = stored.get(node.id);
    if (!component) return node;
    const { name: label, kind, criticality } = component;
    return { ...node, label, meta: { ...node.meta, kind, criticality } };
  });
  return { nodes, edges: graph.edges };
}
