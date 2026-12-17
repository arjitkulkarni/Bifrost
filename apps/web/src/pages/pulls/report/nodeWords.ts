import {
  Box,
  Cable,
  Cloud,
  Database,
  FileCode2,
  FlaskConical,
  FolderGit2,
  KeyRound,
  Replace,
  type LucideIcon,
} from 'lucide-react';
import type {
  ChangeReason,
  Confidence,
  DependencyGraph,
  EdgeKind,
  GraphEdge,
  GraphNode,
  ImpactedNode,
  NodeKind,
} from '@bifrost/shared';

/** Plain words and icons for graph nodes, edges and confidence. */

export const KIND: Record<NodeKind, { word: string; icon: LucideIcon }> = {
  repository: { word: 'Repository', icon: FolderGit2 },
  component: { word: 'Component', icon: Box },
  module: { word: 'File', icon: FileCode2 },
  endpoint: { word: 'Endpoint', icon: Cable },
  collection: { word: 'Collection', icon: Database },
  migration: { word: 'Migration', icon: Replace },
  envVar: { word: 'Environment variable', icon: KeyRound },
  testSuite: { word: 'Test file', icon: FlaskConical },
  environment: { word: 'Environment', icon: Cloud },
};

/** Read from the dependency to the dependent: "userService.ts is imported by users.ts". */
export const PASSIVE: Record<EdgeKind, string> = {
  contains: 'is part of',
  imports: 'is imported by',
  serves: 'serves',
  consumes: 'is called by',
  reads: 'is read by',
  writes: 'is written by',
  migrates: 'is migrated by',
  usesEnv: 'is used by',
  validates: 'is tested by',
  deploysTo: 'is deployed to',
};

export const CONFIDENCE: Record<Confidence, { word: string; meaning: string }> = {
  declared: {
    word: 'Declared',
    meaning: 'Every step is written down in the project configuration.',
  },
  static: { word: 'Proven', meaning: 'Every step was found in the source code.' },
  inferred: {
    word: 'Inferred',
    meaning: 'At least one step is a match by name or pattern. Check it by hand.',
  },
};

export const REASON: Record<ChangeReason, string> = {
  file_added: 'New file',
  file_modified: 'File changed',
  file_removed: 'File removed',
  contract_changed: 'Response changed',
  migration_added: 'New migration',
  env_added: 'New variable',
  env_removed: 'Variable removed',
  schema_changed: 'Stored fields changed',
};

export const shortRepo = (repoKey: string | undefined) => repoKey?.split('/').pop() ?? '';

/** "acme/customer-api · src/routes/users.ts", whatever of it is known. */
export const whereIs = (node: GraphNode) =>
  [node.repoKey, node.file !== node.label ? node.file : null].filter(Boolean).join(' / ');

export interface PathStep {
  node: GraphNode;
  /** How this node depends on the one before it; null for the first. */
  edge: GraphEdge | null;
}

/** The chain from a changed part to an affected one, with the graph edge behind every step. */
export function pathSteps(graph: DependencyGraph, impacted: ImpactedNode): PathStep[] {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  return impacted.path.flatMap((id, i) => {
    const node = nodes.get(id);
    if (!node) return [];
    const previous = impacted.path[i - 1];
    const edge =
      graph.edges.find(
        (e) => e.kind === impacted.via[i - 1] && e.from === id && e.to === previous,
      ) ?? null;
    return [{ node, edge }];
  });
}
