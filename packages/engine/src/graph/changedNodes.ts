/**
 * Translates a pull request into the graph nodes it changes: files, contracts, stored schemas,
 * migrations and environment variables. A changed file without a node of its own is attributed to
 * its component, or to the repository as a last resort; only prose is left out.
 */
import { nodeId, type ChangedNode, type ChangeReason, type DependencyGraph } from '@bifrost/shared';
import { compareText, isDocumentation, listText, sortedUnique } from '../checks/common';
import { isBuiltIn, keyName } from '../checks/environmentKeys';
import type {
  ContractChange,
  DbModelInfo,
  FileChange,
  FileChangeStatus,
  RepoModel,
} from '../types';
import { toPosix } from '../util/paths';
import { repoFilesByKey, type RepoFiles } from './repoFiles';

export interface ChangedNodesInput {
  base: RepoModel[];
  head: RepoModel[];
  changes: FileChange[];
  contractChanges: ContractChange[];
  graph: DependencyGraph;
}

/** Files that configure a whole repository, so that a change to them can affect every component. */
const REPOSITORY_WIDE =
  /^(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|bun\.lockb?|tsconfig[\w.-]*\.json|bifrost\.config\.json|\.npmrc|\.nvmrc)$/;

const REASONS: Record<FileChangeStatus, ChangeReason> = {
  added: 'file_added',
  modified: 'file_modified',
  removed: 'file_removed',
  renamed: 'file_added',
};

/** Merges several details for the same node and reason into one entry. */
class Collector {
  private readonly entries = new Map<
    string,
    { nodeId: string; reason: ChangeReason; details: string[] }
  >();

  add(id: string, reason: ChangeReason, detail?: string): void {
    const key = `${reason} ${id}`;
    const entry = this.entries.get(key) ?? { nodeId: id, reason, details: [] };
    if (detail !== undefined) entry.details.push(detail);
    this.entries.set(key, entry);
  }

  finish(): ChangedNode[] {
    return [...this.entries.values()]
      .map(({ nodeId: id, reason, details }) => ({
        nodeId: id,
        reason,
        ...(details.length > 0 ? { detail: listText(sortedUnique(details)) } : {}),
      }))
      .sort((a, b) => compareText(a.nodeId, b.nodeId) || compareText(a.reason, b.reason));
  }
}

export function deriveChangedNodes(input: ChangedNodesInput): ChangedNode[] {
  const out = new Collector();
  addFiles(out, input);
  for (const change of input.contractChanges) {
    out.add(
      nodeId.endpoint(change.repoKey, change.method, change.path),
      'contract_changed',
      describeContractChange(change),
    );
  }

  const base = byKey(input.base);
  const head = byKey(input.head);
  for (const repoKey of sortedUnique([...base.keys(), ...head.keys()])) {
    const before = base.get(repoKey);
    const after = head.get(repoKey);
    // Repositories that the pull request does not touch are the same model on both sides.
    if (before === after) continue;
    addSchemaChanges(out, before?.dbModels ?? [], after?.dbModels ?? []);
    addEnvironmentChanges(out, repoKey, environmentKeys(before), environmentKeys(after));
  }
  return out.finish();
}

const byKey = (models: readonly RepoModel[]) => new Map(models.map((m) => [m.repoKey, m]));

function addFiles(out: Collector, input: ChangedNodesInput): void {
  const present = new Set(input.graph.nodes.map((n) => n.id));
  const headFiles = repoFilesByKey(input.head);
  const baseFiles = repoFilesByKey(input.base);
  const head = byKey(input.head);
  const base = byKey(input.base);
  const baseModules = new Map(input.base.map((m) => [m.repoKey, modelledFiles(m)]));

  const add = (repoKey: string, file: string, status: FileChangeStatus, detail?: string) => {
    const path = toPosix(file);
    // A removed file is only known to the base; its tests and components are looked up there.
    const files = (status === 'removed' ? baseFiles : headFiles).get(repoKey);
    const id = files?.nodeFor(path) ?? nodeId.module(repoKey, path);
    const kind = files?.kindOf(path) ?? 'module';
    if (present.has(id) || baseModules.get(repoKey)?.has(path)) {
      const isNewMigration = kind === 'migration' && REASONS[status] === 'file_added';
      out.add(id, isNewMigration ? 'migration_added' : REASONS[status], detail);
    } else {
      attribute(out, repoKey, path, status, files, head.get(repoKey) ?? base.get(repoKey));
    }
    if (kind !== 'migration') return;
    const model = (status === 'removed' ? base : head).get(repoKey);
    for (const migration of model?.migrations ?? []) {
      if (toPosix(migration.file) !== path) continue;
      for (const { collection } of migration.operations) {
        if (collection)
          out.add(nodeId.collection(collection), 'schema_changed', `migration ${path}`);
      }
    }
  };

  for (const { repoKey, path, previousPath, status } of input.changes) {
    if (status === 'renamed' && previousPath !== undefined) {
      add(repoKey, previousPath, 'removed', `renamed to ${toPosix(path)}`);
      add(repoKey, path, 'renamed', `renamed from ${toPosix(previousPath)}`);
    } else {
      add(repoKey, path, status);
    }
  }
}

function modelledFiles(model: RepoModel): Set<string> {
  const files = [...model.modules, ...model.tests, ...model.migrations].map((m) => toPosix(m.file));
  return new Set(files);
}

/** For files without a node: styles, documentation, lockfiles, configuration. */
function attribute(
  out: Collector,
  repoKey: string,
  path: string,
  status: FileChangeStatus,
  files: RepoFiles | undefined,
  model: RepoModel | undefined,
): void {
  if (isDocumentation(path)) return;
  const component = files?.componentIdOf(path);
  const components = model?.config?.components ?? [];
  if (component !== undefined) {
    out.add(component, REASONS[status], path);
  } else if (REPOSITORY_WIDE.test(path) && components.length > 0) {
    for (const c of components) out.add(nodeId.component(repoKey, c.id), REASONS[status], path);
  } else {
    out.add(nodeId.repository(repoKey), REASONS[status], path);
  }
}

function describeContractChange(change: ContractChange): string {
  if (change.change !== 'modified') return `endpoint ${change.change}`;
  const parts: string[] = [];
  if (change.removedFields.length > 0) parts.push(`removed ${listText(change.removedFields)}`);
  if (change.addedFields.length > 0) parts.push(`added ${listText(change.addedFields)}`);
  if (change.typeChanges.length > 0) {
    parts.push(
      `changed the type of ${listText(sortedUnique(change.typeChanges.map((t) => t.field)))}`,
    );
  }
  return parts.join('; ') || 'response changed';
}

function addSchemaChanges(out: Collector, before: DbModelInfo[], after: DbModelInfo[]): void {
  const base = describeSchemas(before);
  const head = describeSchemas(after);
  for (const collection of sortedUnique([...base.keys(), ...head.keys()])) {
    const old = base.get(collection) ?? new Map<string, string>();
    const now = head.get(collection) ?? new Map<string, string>();
    const parts = [
      ...[...old.keys()].filter((f) => !now.has(f)).map((f) => `${f} removed`),
      ...[...now.keys()].filter((f) => !old.has(f)).map((f) => `${f} added`),
      ...[...now]
        .filter(([f, type]) => old.has(f) && old.get(f) !== type)
        .map(([f]) => `${f} changed`),
    ];
    for (const part of parts) out.add(nodeId.collection(collection), 'schema_changed', part);
  }
}

/** collection → "Model.field" → description of the field. */
function describeSchemas(models: readonly DbModelInfo[]): Map<string, Map<string, string>> {
  const schemas = new Map<string, Map<string, string>>();
  for (const m of models) {
    const fields = schemas.get(m.collection) ?? new Map<string, string>();
    fields.set(m.name, 'model');
    for (const name of Object.keys(m.fields)) {
      const field = m.fields[name]!;
      fields.set(`${m.name}.${name}`, `${field.type}${field.required ? '' : '?'}`);
    }
    schemas.set(m.collection, fields);
  }
  return schemas;
}

/** Without the names that the runtime or the bundler always sets: no environment defines those. */
function environmentKeys(model: RepoModel | undefined): Set<string> {
  const names = [
    ...(model?.envRefs ?? []).filter((r) => !isBuiltIn(r)).map((r) => r.key),
    ...(model?.config?.env.required ?? []),
    ...(model?.config?.env.optional ?? []),
  ].map(keyName);
  return new Set(names.filter((name) => name !== '' && name !== 'NODE_ENV'));
}

function addEnvironmentChanges(
  out: Collector,
  repoKey: string,
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
): void {
  for (const key of after) if (!before.has(key)) out.add(nodeId.envVar(repoKey, key), 'env_added');
  for (const key of before)
    if (!after.has(key)) out.add(nodeId.envVar(repoKey, key), 'env_removed');
}
