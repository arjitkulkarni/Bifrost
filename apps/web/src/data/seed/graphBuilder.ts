import type {
  ComponentKind,
  Confidence,
  Criticality,
  DependencyGraph,
  EdgeKind,
  GraphEdge,
  GraphNode,
} from '@bifrost/shared';
import { edgeId, nodeId, parseComponentId } from '../ids';

/**
 * A small builder so that the sample graphs read like an inventory and not like JSON.
 *
 * Every edge points from the dependent to the dependency, as the shared contract requires:
 *   endpoint  -serves->    module       the response depends on the code that produces it
 *   module    -consumes->  endpoint     the client depends on the endpoint it calls
 *   collection -migrates-> migration    the stored shape depends on the migration
 */

export interface ComponentSpec {
  id: string;
  repoKey: string;
  key: string;
  name: string;
  kind: ComponentKind;
  criticality: Criticality;
  paths: string[];
}

interface EdgeOptions {
  confidence?: Confidence;
  extractor?: string;
  file?: string;
  line?: number;
  note?: string;
}

const EXTRACTORS: Record<EdgeKind, string> = {
  contains: 'repo-config',
  imports: 'ts-imports',
  serves: 'express-routes',
  consumes: 'route-consumer-match',
  reads: 'mongoose-queries',
  writes: 'mongoose-queries',
  migrates: 'migrate-mongo',
  usesEnv: 'env-references',
  validates: 'test-imports',
  deploysTo: 'repo-config',
};

const baseName = (file: string) => file.split('/').pop() ?? file;

export function graphBuilder() {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const components: ComponentSpec[] = [];

  const add = (node: GraphNode) => {
    nodes.set(node.id, node);
    return node.id;
  };

  const link = (from: string, kind: EdgeKind, to: string, options: EdgeOptions = {}) => {
    const source = nodes.get(from);
    if (!source || !nodes.has(to)) throw new Error(`Unknown node in edge ${from} -${kind}-> ${to}`);
    const declared = kind === 'contains' || kind === 'deploysTo';
    const file = options.file ?? source.file;
    edges.set(edgeId(from, kind, to), {
      id: edgeId(from, kind, to),
      from,
      to,
      kind,
      confidence: options.confidence ?? (declared ? 'declared' : 'static'),
      provenance: {
        extractor: options.extractor ?? EXTRACTORS[kind],
        ...(source.repoKey && file && options.line
          ? { location: { repoKey: source.repoKey, file, line: options.line } }
          : {}),
        ...(options.note ? { note: options.note } : {}),
      },
    });
  };

  /** Adds a node owned by a component, with the matching `contains` edge. */
  const owned = (componentId: string, node: Omit<GraphNode, 'repoKey' | 'componentId'>) => {
    add({ ...node, repoKey: parseComponentId(componentId).repoKey, componentId });
    link(componentId, 'contains', node.id);
    return node.id;
  };

  return {
    link,
    repository: (repoKey: string) =>
      add({ id: nodeId.repository(repoKey), kind: 'repository', label: repoKey, repoKey }),
    component(
      repoKey: string,
      key: string,
      name: string,
      kind: ComponentKind,
      criticality: Criticality,
      paths: string[],
    ) {
      const id = nodeId.component(repoKey, key);
      components.push({ id, repoKey, key, name, kind, criticality, paths });
      add({
        id,
        kind: 'component',
        label: name,
        repoKey,
        componentId: id,
        meta: { componentKind: kind },
      });
      link(nodeId.repository(repoKey), 'contains', id);
      return id;
    },
    module: (componentId: string, file: string) =>
      owned(componentId, {
        id: nodeId.module(parseComponentId(componentId).repoKey, file),
        kind: 'module',
        label: baseName(file),
        file,
      }),
    endpoint(
      componentId: string,
      method: string,
      path: string,
      servedBy: Array<[moduleId: string, line: number]>,
    ) {
      const { repoKey } = parseComponentId(componentId);
      const id = owned(componentId, {
        id: nodeId.endpoint(repoKey, method, path),
        kind: 'endpoint',
        label: `${method} ${path}`,
      });
      for (const [moduleId, line] of servedBy)
        link(id, 'serves', moduleId, { file: nodes.get(moduleId)?.file, line });
      return id;
    },
    collection: (componentId: string, name: string) =>
      owned(componentId, { id: nodeId.collection(name), kind: 'collection', label: name }),
    migration(componentId: string, file: string, collectionId: string) {
      const id = owned(componentId, {
        id: nodeId.migration(parseComponentId(componentId).repoKey, file),
        kind: 'migration',
        label: baseName(file),
        file,
      });
      link(collectionId, 'migrates', id, { file, line: 8 });
      return id;
    },
    envVar(componentId: string, key: string, usedBy: Array<[moduleId: string, line: number]>) {
      const id = owned(componentId, {
        id: nodeId.envVar(parseComponentId(componentId).repoKey, key),
        kind: 'envVar',
        label: key,
      });
      for (const [moduleId, line] of usedBy) link(moduleId, 'usesEnv', id, { line });
      return id;
    },
    testSuite(componentId: string, file: string, validates: string[]) {
      const id = owned(componentId, {
        id: nodeId.testSuite(parseComponentId(componentId).repoKey, file),
        kind: 'testSuite',
        label: baseName(file),
        file,
      });
      for (const moduleId of validates) link(id, 'validates', moduleId, { line: 3 });
      return id;
    },
    environment(repoKey: string, name: string, componentIds: string[]) {
      const id = add({
        id: nodeId.environment(repoKey, name),
        kind: 'environment',
        label: `${repoKey.split('/')[1]} ${name}`,
        repoKey,
      });
      for (const c of componentIds) link(c, 'deploysTo', id);
      return id;
    },
    build(): { graph: DependencyGraph; components: ComponentSpec[] } {
      return { graph: { nodes: [...nodes.values()], edges: [...edges.values()] }, components };
    },
  };
}
