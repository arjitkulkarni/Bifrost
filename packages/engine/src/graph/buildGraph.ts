/**
 * Builds the project-wide dependency graph from the repository models.
 *
 * Every edge points from the dependent to the dependency, including `serves`: it runs from the
 * endpoint to its handler module and to every module that shapes the response, because the
 * endpoint is what changes when one of those files does. Walking edges backwards therefore leads
 * from a service file to the endpoint, and from there to its consumers in other repositories.
 */
import {
  edgeId,
  nodeId,
  type Confidence,
  type DependencyGraph,
  type EdgeKind,
  type SourceLocation,
} from '@bifrost/shared';
import { compareText, sortedUnique, testFilesOf } from '../checks/common';
import { keyName } from '../checks/environmentKeys';
import type { ContractLink, EndpointInfo, RepoModel } from '../types';
import { toPosix } from '../util/paths';
import { GraphBuilder } from './graphBuilder';
import { collectNotices } from './limitations';
import { resolveConsumers, toContractLinks, type ConsumerResolution } from './links';
import { endpointKey } from './matchEndpoints';
import { repoFilesByKey, type RepoFiles } from './repoFiles';

export interface BuiltGraph {
  graph: DependencyGraph;
  links: ContractLink[];
}

/** Extractor name of `serves` edges to files that only shape the response of an endpoint. */
export const RESPONSE_DEPENDENCY = 'response-dependency';

interface Context {
  builder: GraphBuilder;
  files: Map<string, RepoFiles>;
}

const byFileAndLine = (
  a: { file: string; location: SourceLocation },
  b: { file: string; location: SourceLocation },
): number => compareText(a.file, b.file) || a.location.line - b.location.line;

export function buildDependencyGraph(models: RepoModel[]): BuiltGraph {
  const sorted = [...models].sort(
    (a, b) => compareText(a.repoKey, b.repoKey) || compareText(a.sha, b.sha),
  );
  const resolution = resolveConsumers(sorted);
  const ctx: Context = { builder: new GraphBuilder(), files: repoFilesByKey(sorted) };

  for (const model of sorted) addStructure(ctx, model, resolution);
  for (const model of sorted) {
    addImports(ctx, model);
    addEndpoints(ctx, model);
    addStorage(ctx, model);
    addEnvironment(ctx, model);
  }
  addConsumers(ctx, resolution, sorted);
  return { graph: ctx.builder.finish(), links: toContractLinks(resolution.matched) };
}

/** Creates the node of a file on demand and returns its id. */
function fileNode(ctx: Context, repoKey: string, file: string, isModelled = true): string {
  const files = ctx.files.get(repoKey);
  const path = toPosix(file);
  const id = files?.nodeFor(path) ?? nodeId.module(repoKey, path);
  if (ctx.builder.has(id)) return id;
  const kind = files?.kindOf(path) ?? 'module';
  const componentKey = files?.componentKeyOf(path);
  const componentId = files?.componentIdOf(path);
  ctx.builder.node({
    id,
    kind,
    label: path,
    repoKey,
    file: path,
    ...(componentId === undefined ? {} : { componentId }),
    ...(isModelled ? {} : { meta: { analysed: false } }),
  });
  const provenance = { extractor: 'repo-config', note: 'Matched by the component paths' };
  if (componentId !== undefined && componentKey !== undefined) {
    ctx.builder.node({ id: componentId, kind: 'component', label: componentKey, repoKey });
    ctx.builder.edge(componentId, 'contains', id, 'declared', provenance);
  } else {
    const note = 'No component claims this file';
    ctx.builder.edge(nodeId.repository(repoKey), 'contains', id, 'static', {
      extractor: 'repo-files',
      note,
    });
  }
  return id;
}

/**
 * Connects a file to something it depends on. Whatever a test file touches it exercises rather
 * than depends on, so all of its relations become `validates` and only select tests.
 */
function connect(
  ctx: Context,
  from: { repoKey: string; file: string },
  kind: EdgeKind,
  to: string,
  confidence: Confidence,
  provenance: { extractor: string; location?: SourceLocation; note?: string },
): void {
  const source = fileNode(ctx, from.repoKey, from.file);
  const isTest = ctx.files.get(from.repoKey)?.kindOf(from.file) === 'testSuite';
  ctx.builder.edge(source, isTest ? 'validates' : kind, to, confidence, provenance);
}

function addStructure(ctx: Context, model: RepoModel, resolution: ConsumerResolution): void {
  const { repoKey, config } = model;
  const isOwn = (call: { repoKey: string }) => call.repoKey === repoKey;
  const repository = ctx.builder.node({
    id: nodeId.repository(repoKey),
    kind: 'repository',
    label: repoKey,
    repoKey,
    meta: {
      sha: model.sha,
      notices: collectNotices(model, {
        unmatched: resolution.unmatched.filter(isOwn).length,
        ambiguous: resolution.ambiguous.filter((a) => isOwn(a.call)).length,
      }),
    },
  });

  for (const component of config?.components ?? []) {
    const id = ctx.builder.node({
      id: nodeId.component(repoKey, component.id),
      kind: 'component',
      label: component.name,
      repoKey,
      meta: { key: component.id, kind: component.kind, criticality: component.criticality },
    });
    ctx.builder.edge(repository, 'contains', id, 'declared', { extractor: 'repo-config' });
  }
  for (const name of Object.keys(config?.env.environments ?? {})) {
    const id = ctx.builder.node({
      id: nodeId.environment(repoKey, name),
      kind: 'environment',
      label: name,
      repoKey,
    });
    ctx.builder.edge(repository, 'deploysTo', id, 'declared', { extractor: 'repo-config' });
  }
  for (const m of model.modules) fileNode(ctx, repoKey, m.file);
  for (const t of model.tests) fileNode(ctx, repoKey, t.file);
}

function addImports(ctx: Context, model: RepoModel): void {
  const { repoKey } = model;
  const known = new Set([
    ...model.modules.map((m) => toPosix(m.file)),
    ...model.migrations.map((m) => toPosix(m.file)),
    ...testFilesOf(model),
  ]);
  const target = (file: string) => fileNode(ctx, repoKey, file, known.has(toPosix(file)));

  for (const m of model.modules) {
    const imports = [...m.imports].sort(
      (a, b) => a.line - b.line || compareText(a.specifier, b.specifier),
    );
    for (const { resolvedFile, line, specifier } of imports) {
      if (resolvedFile === undefined) continue;
      connect(ctx, { repoKey, file: m.file }, 'imports', target(resolvedFile), 'static', {
        extractor: 'ts-imports',
        location: { repoKey, file: toPosix(m.file), line },
        note: `import '${specifier}'`,
      });
    }
  }
  for (const t of model.tests) {
    for (const file of sortedUnique(t.importedFiles)) {
      connect(ctx, { repoKey, file: t.file }, 'imports', target(file), 'static', {
        extractor: 'test-imports',
      });
    }
  }
}

function addEndpoints(ctx: Context, model: RepoModel): void {
  const { repoKey } = model;
  const endpoints = [...model.endpoints].sort(
    (a, b) =>
      compareText(endpointKey(a), endpointKey(b)) ||
      compareText(a.handlerFile, b.handlerFile) ||
      a.location.line - b.location.line,
  );
  const handlers = new Set<string>();
  for (const e of endpoints) {
    const id = endpointNode(ctx, e);
    const handler = fileNode(ctx, repoKey, e.handlerFile);
    handlers.add(edgeId(id, 'serves', handler));
    ctx.builder.edge(id, 'serves', handler, 'static', {
      extractor: 'route-handler',
      location: e.location,
    });
  }
  for (const e of endpoints) {
    const id = endpointNode(ctx, e);
    const confidence: Confidence = e.responseSource === 'declared' ? 'declared' : 'static';
    for (const file of sortedUnique(e.responseDependsOn)) {
      const source = fileNode(ctx, repoKey, file);
      // A handler also shapes its own response. With a declared response that edge would be the
      // stronger one and replace the edge that marks the file as a router (see impact.ts).
      if (handlers.has(edgeId(id, 'serves', source))) continue;
      ctx.builder.edge(id, 'serves', source, confidence, {
        extractor: RESPONSE_DEPENDENCY,
        note: 'This file contributes to the response',
      });
    }
  }
}

function endpointNode(ctx: Context, e: EndpointInfo): string {
  const files = ctx.files.get(e.repoKey);
  const componentKey = e.componentKey ?? files?.componentKeyOf(e.handlerFile);
  const componentId =
    componentKey === undefined ? undefined : nodeId.component(e.repoKey, componentKey);
  const id = ctx.builder.node({
    id: nodeId.endpoint(e.repoKey, e.method, e.path),
    kind: 'endpoint',
    label: `${e.method} ${e.path}`,
    repoKey: e.repoKey,
    ...(componentId === undefined ? {} : { componentId }),
    file: toPosix(e.handlerFile),
    meta: {
      method: e.method,
      path: e.path,
      rawPath: e.rawPath,
      line: e.location.line,
      responseSource: e.responseSource,
    },
  });
  if (componentId !== undefined && componentKey !== undefined) {
    ctx.builder.node({
      id: componentId,
      kind: 'component',
      label: componentKey,
      repoKey: e.repoKey,
    });
    ctx.builder.edge(componentId, 'contains', id, 'declared', { extractor: 'repo-config' });
  }
  return id;
}

function addStorage(ctx: Context, model: RepoModel): void {
  const { repoKey } = model;
  const collection = (name: string) =>
    // Collections have no repository: two repositories naming the same one share its data.
    ctx.builder.node({ id: nodeId.collection(name), kind: 'collection', label: name });

  for (const m of [...model.dbModels].sort(byFileAndLine)) {
    connect(ctx, m, 'reads', collection(m.collection), 'static', {
      extractor: 'mongoose-model',
      location: m.location,
      note: `Model ${m.name} describes the documents`,
    });
  }
  for (const a of [...model.dbAccesses].sort(byFileAndLine)) {
    const isMigration = ctx.files.get(repoKey)?.kindOf(a.file) === 'migration';
    const kind = isMigration ? 'migrates' : a.mode === 'write' ? 'writes' : 'reads';
    connect(ctx, a, kind, collection(a.collection), 'static', {
      extractor: 'db-access',
      location: a.location,
    });
  }
  for (const m of [...model.migrations].sort(byFileAndLine)) {
    fileNode(ctx, repoKey, m.file);
    for (const op of [...m.operations].sort(
      (a, b) => a.line - b.line || compareText(a.kind, b.kind),
    )) {
      if (!op.collection) continue;
      connect(ctx, m, 'migrates', collection(op.collection), 'static', {
        extractor: 'migration-operations',
        location: { repoKey, file: toPosix(m.file), line: op.line },
        note: op.kind,
      });
    }
  }
}

function addEnvironment(ctx: Context, model: RepoModel): void {
  const { repoKey, config } = model;
  const namesIn = (keys: string[] = []) => new Set(keys.map(keyName).filter(Boolean));
  const required = namesIn(config?.env.required);
  const optional = namesIn(config?.env.optional);
  const envNode = (key: string) =>
    ctx.builder.node({
      id: nodeId.envVar(repoKey, key),
      kind: 'envVar',
      label: key,
      repoKey,
      meta: {
        manifest: required.has(key) ? 'required' : optional.has(key) ? 'optional' : 'undeclared',
      },
    });

  for (const key of [...required, ...optional]) envNode(key);
  for (const ref of [...model.envRefs].sort(byFileAndLine)) {
    connect(ctx, ref, 'usesEnv', envNode(keyName(ref.key)), 'static', {
      extractor: 'env-reference',
      location: ref.location,
    });
  }
}

function addConsumers(
  ctx: Context,
  resolution: ConsumerResolution,
  models: readonly RepoModel[],
): void {
  const tests = new Map(models.map((m) => [m.repoKey, testFilesOf(m)]));
  for (const { call, endpoint, confidence } of [...resolution.matched, ...resolution.fromTests]) {
    const to = nodeId.endpoint(endpoint.repoKey, endpoint.method, endpoint.path);
    const provenance = {
      extractor: 'route-consumer-match',
      location: call.location,
      ...(confidence === 'inferred' ? { note: 'Matched by path; the base URL is not known' } : {}),
    };
    connect(ctx, call, 'consumes', to, confidence, provenance);
    // The file that reads a field breaks with it, even when it imports only the type.
    for (const read of call.reads) {
      const file = toPosix(read.location.file);
      if (file === toPosix(call.file) || tests.get(read.location.repoKey)?.has(file)) continue;
      connect(ctx, { repoKey: read.location.repoKey, file }, 'consumes', to, confidence, {
        extractor: 'response-field-read',
        location: read.location,
        note: `Reads ${read.path.join('.')} of the response`,
      });
    }
  }
  for (const { call, candidates } of resolution.ambiguous) {
    const note =
      candidates.length > 1
        ? `One of ${candidates.length} endpoints that this URL could reach`
        : 'The URL does not show that this endpoint is the one being called';
    for (const e of candidates) {
      const to = nodeId.endpoint(e.repoKey, e.method, e.path);
      const provenance = { extractor: 'route-consumer-match', location: call.location, note };
      connect(ctx, call, 'consumes', to, 'inferred', provenance);
    }
  }
}
