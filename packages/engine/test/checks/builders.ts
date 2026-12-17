import {
  edgeId,
  nodeId,
  parseRepoConfig,
  type BifrostRepoConfig,
  type BifrostRepoConfigInput,
  type DependencyGraph,
  type EdgeKind,
  type EvidenceDraft,
  type GraphNode,
  type ImpactAnalysis,
  type NodeKind,
} from '@bifrost/shared';
import type {
  DbAccess,
  DbModelInfo,
  EnvRef,
  FileChange,
  FileChangeStatus,
  MigrationInfo,
  MigrationOperation,
  ModuleInfo,
  RepoModel,
} from '../../src/types';

/** Hand-built models for the check and planner tests: no extraction, no graph building. */

export const API = 'acme/customer-api';
export const WEB = 'acme/customer-web';
export const BASE_SHA = 'base000';
export const HEAD_SHA = 'head111';

export function config(input: Partial<BifrostRepoConfigInput> = {}): BifrostRepoConfig {
  const parsed = parseRepoConfig({
    components: [{ id: 'api', name: 'Customer API', kind: 'backend', paths: ['src/**'] }],
    ...input,
  });
  if (!parsed.ok) throw new Error(parsed.issues.join('; '));
  return parsed.config;
}

export function repo(overrides: Partial<RepoModel> = {}): RepoModel {
  return {
    repoKey: API,
    sha: HEAD_SHA,
    config: config(),
    modules: [],
    endpoints: [],
    consumers: [],
    envRefs: [],
    dbModels: [],
    dbAccesses: [],
    migrations: [],
    tests: [],
    diagnostics: [],
    ...overrides,
  };
}

export const change = (
  path: string,
  status: FileChangeStatus = 'modified',
  extra: Partial<FileChange> = {},
): FileChange => ({ repoKey: API, path, status, ...extra });

export const op = (
  kind: MigrationOperation['kind'],
  fields: Partial<MigrationOperation> = {},
): MigrationOperation => ({
  kind,
  collection: 'users',
  destructive: /drop|rename|alter|changeType/i.test(kind) && kind !== 'dropIndex',
  line: 5,
  ...fields,
});

export function migration(
  file: string,
  operations: MigrationOperation[],
  overrides: Partial<MigrationInfo> = {},
): MigrationInfo {
  return {
    repoKey: API,
    file,
    location: { repoKey: API, file, line: 1 },
    operations,
    hasDown: true,
    ...overrides,
  };
}

export const access = (
  file: string,
  line: number,
  fields: string[],
  overrides: Partial<DbAccess> = {},
): DbAccess => {
  const repoKey = overrides.repoKey ?? API;
  return {
    collection: 'users',
    repoKey,
    file,
    location: { repoKey, file, line },
    mode: 'read',
    fields,
    ...overrides,
  };
};

type FieldSpec = string | { type: string; required: boolean };

export function model(
  fields: Record<string, FieldSpec>,
  overrides: Partial<DbModelInfo> = {},
): DbModelInfo {
  const repoKey = overrides.repoKey ?? API;
  const file = overrides.file ?? 'src/models/User.ts';
  return {
    name: 'User',
    collection: 'users',
    repoKey,
    file,
    location: { repoKey, file, line: 10 },
    fields: Object.fromEntries(
      Object.entries(fields).map(([name, spec]) => [
        name,
        typeof spec === 'string' ? { type: spec, required: false } : spec,
      ]),
    ),
    ...overrides,
  };
}

export const required = (type: string) => ({ type, required: true });

export const envRef = (
  key: string,
  file = 'src/config.ts',
  line = 3,
  kind: EnvRef['kind'] = 'process.env',
): EnvRef => ({ key, repoKey: API, file, location: { repoKey: API, file, line }, kind });

export const moduleInfo = (file: string, overrides: Partial<ModuleInfo> = {}): ModuleInfo => ({
  repoKey: API,
  file,
  imports: [],
  exports: [],
  isTest: false,
  ...overrides,
});

// ── Graph ──────────────────────────────────────────────────────────────

export const node = (id: string, kind: NodeKind, extra: Partial<GraphNode> = {}): GraphNode => ({
  id,
  kind,
  label: id,
  ...extra,
});

/** Module node owned by a component, keyed by repository and file. */
export const moduleNode = (repoKey: string, file: string, componentId?: string): GraphNode =>
  node(nodeId.module(repoKey, file), 'module', {
    repoKey,
    file,
    ...(componentId ? { componentId: nodeId.component(repoKey, componentId) } : {}),
  });

export const componentNode = (repoKey: string, id: string, label = id): GraphNode =>
  node(nodeId.component(repoKey, id), 'component', { repoKey, label });

export function graph(
  nodes: GraphNode[],
  edges: Array<[from: string, kind: EdgeKind, to: string]> = [],
): DependencyGraph {
  return {
    nodes,
    edges: edges.map(([from, kind, to]) => ({
      id: edgeId(from, kind, to),
      from,
      to,
      kind,
      confidence: 'static',
      provenance: { extractor: 'test' },
    })),
  };
}

export function impact(input: {
  changed?: string[];
  impacted?: string[];
  components?: string[];
}): ImpactAnalysis {
  const changed = input.changed ?? [];
  const ids = [...new Set([...changed, ...(input.impacted ?? [])])];
  return {
    changed: changed.map((id) => ({ nodeId: id, reason: 'file_modified' })),
    impacted: ids.map((id) => ({
      nodeId: id,
      distance: changed.includes(id) ? 0 : 1,
      path: changed.includes(id) ? [id] : [changed[0] ?? id, id],
      via: changed.includes(id) ? [] : ['imports'],
      confidence: 'static',
    })),
    affectedComponents: input.components ?? [],
    limitations: [],
  };
}

export const evidence = (overrides: Partial<EvidenceDraft> = {}): EvidenceDraft => ({
  key: 'contract:test',
  category: 'api_contract',
  checkName: 'Contract',
  status: 'passed',
  severity: 'info',
  required: true,
  title: 'Contract holds',
  summary: 'Contract holds',
  executor: 'static',
  details: {},
  relatedNodeIds: [],
  ...overrides,
});

/** Recursively freezes a value, so a check that mutates its input throws instead of passing unnoticed. */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}
