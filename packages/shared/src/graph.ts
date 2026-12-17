import type { Confidence } from './enums';

/**
 * Change Impact Graph types.
 *
 * Node ids are deterministic so the same logical entity has the same id in the base
 * and head versions of a repository. Use the helpers in `nodeId` to build them.
 */

export const NODE_KINDS = [
  'repository',
  'component',
  'module',
  'endpoint',
  'collection',
  'migration',
  'envVar',
  'testSuite',
  'environment',
] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

/**
 * Edge direction always points from the dependent to the dependency ("A imports B",
 * "consumer module consumes endpoint", "module reads collection"). Impact therefore
 * propagates against edge direction: if B changes, everything with a path *to* B is affected.
 * The exceptions are `contains` (parent → child) and `validates` (test → module), which are
 * handled explicitly by the traversal.
 */
export const EDGE_KINDS = [
  'contains',
  'imports',
  'serves',
  'consumes',
  'reads',
  'writes',
  'migrates',
  'usesEnv',
  'validates',
  'deploysTo',
] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

export interface SourceLocation {
  repoKey: string;
  file: string;
  line: number;
  column?: number;
}

export interface GraphNode {
  id: string;
  kind: NodeKind;
  label: string;
  repoKey?: string;
  /** Component node id that owns this node, when known. */
  componentId?: string;
  file?: string;
  meta?: Record<string, unknown>;
}

export interface EdgeProvenance {
  /** Name of the extractor that produced the edge, e.g. "ts-imports" or "route-consumer-match". */
  extractor: string;
  location?: SourceLocation;
  note?: string;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  kind: EdgeKind;
  confidence: Confidence;
  provenance: EdgeProvenance;
}

export interface DependencyGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export const CHANGE_REASONS = [
  'file_added',
  'file_modified',
  'file_removed',
  'contract_changed',
  'migration_added',
  'env_added',
  'env_removed',
  'schema_changed',
] as const;
export type ChangeReason = (typeof CHANGE_REASONS)[number];

export interface ChangedNode {
  nodeId: string;
  reason: ChangeReason;
  detail?: string;
}

export interface ImpactedNode {
  nodeId: string;
  /** Number of hops from the nearest changed node. 0 = the node itself changed. */
  distance: number;
  /** Node ids from the originating changed node to this node (inclusive). */
  path: string[];
  /** Edge kinds traversed along `path` (length = path.length - 1). */
  via: string[];
  /** Weakest confidence along the path. */
  confidence: Confidence;
}

export interface ImpactAnalysis {
  changed: ChangedNode[];
  impacted: ImpactedNode[];
  /** Component node ids touched directly or indirectly by the change. */
  affectedComponents: string[];
  /** Honest statements about what the analysis could not see (dynamic routes, truncation, …). */
  limitations: string[];
}

/** Deterministic node id builders. */
export const nodeId = {
  repository: (repoKey: string) => `repo:${repoKey}`,
  component: (repoKey: string, componentId: string) => `component:${repoKey}:${componentId}`,
  module: (repoKey: string, file: string) => `module:${repoKey}:${file}`,
  endpoint: (repoKey: string, method: string, path: string) =>
    `endpoint:${repoKey}:${method.toUpperCase()} ${path}`,
  collection: (name: string) => `collection:${name}`,
  migration: (repoKey: string, file: string) => `migration:${repoKey}:${file}`,
  envVar: (repoKey: string, key: string) => `env:${repoKey}:${key}`,
  testSuite: (repoKey: string, file: string) => `test:${repoKey}:${file}`,
  environment: (repoKey: string, name: string) => `environment:${repoKey}:${name}`,
};

export const edgeId = (from: string, kind: EdgeKind, to: string) => `${from}|${kind}|${to}`;
