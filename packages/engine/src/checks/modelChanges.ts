import type { DbModelInfo, MigrationOperation, RepoModel } from '../types';
import { compareText } from './common';
import { fieldWrittenBy, typeFamily } from './migrationOperations';

/**
 * Compares Mongoose models base -> head and finds schema changes that existing documents do not
 * satisfy on their own: they were written under the old schema and only a migration rewrites them.
 */

export interface ModelRisk {
  kind: 'possible_rename' | 'now_required' | 'new_required' | 'type_changed' | 'collection_changed';
  message: string;
  /** The fields concerned; for a possible rename the old name first, then the new candidates. */
  fields: string[];
}

export interface ModelChange {
  head?: DbModelInfo;
  base?: DbModelInfo;
  collection: string;
  addedFields: string[];
  removedFields: string[];
  risks: ModelRisk[];
}

const compareModels = (a: DbModelInfo, b: DbModelInfo): number =>
  compareText(a.collection, b.collection) ||
  compareText(a.name, b.name) ||
  compareText(a.file, b.file);

export function diffModels(base: RepoModel, head: RepoModel): ModelChange[] {
  const changes: ModelChange[] = [];
  const { pairs, added, removed } = pairModels(base.dbModels, head.dbModels);
  for (const [before, after] of pairs) {
    const change = diffModel(before, after);
    if (change) changes.push(change);
  }
  for (const model of added) {
    const { collection } = model;
    const addedFields = Object.keys(model.fields).sort(compareText);
    changes.push({ head: model, collection, addedFields, removedFields: [], risks: [] });
  }
  for (const model of removed) {
    const { collection } = model;
    const removedFields = Object.keys(model.fields).sort(compareText);
    changes.push({ base: model, collection, addedFields: [], removedFields, risks: [] });
  }
  return changes.sort((a, b) => compareModels((a.head ?? a.base)!, (b.head ?? b.base)!));
}

/** Most specific identity first, so two services that both define `User` are not mixed up. */
const IDENTITIES: ReadonlyArray<(m: DbModelInfo) => string> = [
  (m) => JSON.stringify([m.file, m.name]),
  (m) => JSON.stringify([m.name, m.collection]),
  (m) => m.name,
  (m) => m.collection,
];

function pairModels(base: readonly DbModelInfo[], head: readonly DbModelInfo[]) {
  let removed = [...base].sort(compareModels);
  let added = [...head].sort(compareModels);
  const pairs: Array<[DbModelInfo, DbModelInfo]> = [];
  for (const identity of IDENTITIES) {
    const waiting = new Map<string, DbModelInfo[]>();
    for (const model of removed) {
      const key = identity(model);
      waiting.set(key, [...(waiting.get(key) ?? []), model]);
    }
    const matched = new Set<DbModelInfo>();
    added = added.filter((after) => {
      const before = waiting.get(identity(after))?.shift();
      if (!before) return true;
      pairs.push([before, after]);
      matched.add(before);
      return false;
    });
    removed = removed.filter((m) => !matched.has(m));
  }
  return { pairs, added, removed };
}

function diffModel(base: DbModelInfo, head: DbModelInfo): ModelChange | null {
  // Field names come from analysed source, so `constructor` and `__proto__` must stay plain keys.
  const before = new Map(Object.entries(base.fields));
  const after = new Map(Object.entries(head.fields));
  const addedFields = [...after.keys()].filter((f) => !before.has(f)).sort(compareText);
  const removedFields = [...before.keys()].filter((f) => !after.has(f)).sort(compareText);
  const risks: ModelRisk[] = [];

  if (base.collection !== head.collection) {
    risks.push({
      kind: 'collection_changed',
      message: `The model now uses the collection ${head.collection} instead of ${base.collection}; existing documents stay in ${base.collection}`,
      fields: [],
    });
  }
  const renames = possibleRenames(removedFields, addedFields, before, after);
  for (const from of removedFields) {
    const candidates = renames.get(from);
    if (!candidates) continue;
    risks.push({
      kind: 'possible_rename',
      message: `${from} is gone and ${candidates.join(' or ')} has the same type, which looks like a rename; existing documents still store ${from}`,
      fields: [from, ...candidates],
    });
  }
  const renameTargets = new Set([...renames.values()].flat());
  for (const field of [...after.keys()].sort(compareText)) {
    const now = after.get(field)!;
    const was = before.get(field);
    if (!was) {
      if (!now.required || renameTargets.has(field)) continue;
      risks.push({
        kind: 'new_required',
        message: `${field} is new and required; existing documents do not have it`,
        fields: [field],
      });
      continue;
    }
    if (now.required && !was.required) {
      risks.push({
        kind: 'now_required',
        message: `${field} is now required; existing documents may not have it`,
        fields: [field],
      });
    }
    if (!isSameType(was.type, now.type)) {
      risks.push({
        kind: 'type_changed',
        message: `${field} changes type from ${was.type} to ${now.type}; existing documents keep the old type`,
        fields: [field],
      });
    }
  }
  // A field that only becomes optional changes nothing for stored documents, but it is a change.
  const relaxed = [...after].some(
    ([f, info]) => before.get(f)?.required === true && !info.required,
  );
  if (risks.length + addedFields.length + removedFields.length === 0 && !relaxed) return null;
  return { base, head, collection: head.collection, addedFields, removedFields, risks };
}

/**
 * Same heuristic as contract renames: a removed and an added sibling with the same type. Similar
 * names are matched first (name -> fullName), so a field explained by one rename is not blamed on
 * a second, unrelated removal.
 */
function possibleRenames(
  removed: readonly string[],
  added: readonly string[],
  before: ReadonlyMap<string, { type: string }>,
  after: ReadonlyMap<string, { type: string }>,
): Map<string, string[]> {
  const parent = (field: string) => field.slice(0, field.lastIndexOf('.') + 1);
  const leaf = (field: string) => field.slice(field.lastIndexOf('.') + 1).toLowerCase();
  const fits = (from: string, to: string) =>
    parent(to) === parent(from) && isSameType(before.get(from)!.type, after.get(to)!.type);

  const renames = new Map<string, string[]>();
  for (const from of removed) {
    const similar = added.filter(
      (to) => fits(from, to) && (leaf(to).includes(leaf(from)) || leaf(from).includes(leaf(to))),
    );
    if (similar.length > 0) renames.set(from, similar);
  }
  const explained = new Set([...renames.values()].flat());
  for (const from of removed) {
    if (renames.has(from)) continue;
    const candidates = added.filter((to) => !explained.has(to) && fits(from, to));
    if (candidates.length > 0) renames.set(from, candidates);
  }
  return renames;
}

function isSameType(a: string, b: string): boolean {
  if (a === b) return true;
  const family = typeFamily(a);
  return family !== null && family === typeFamily(b);
}

export type RiskCoverage = 'covered' | 'not_visible' | 'none';

/** Does a migration in this PR handle the schema change, as far as its operations show? */
export function riskCoverage(
  risk: ModelRisk,
  change: ModelChange,
  operations: readonly MigrationOperation[],
): RiskCoverage {
  const collections = new Set([change.collection, change.base?.collection ?? change.collection]);
  // Stored documents fit the new schema once they have a value under the name that it expects.
  // Removing the old name, or renaming in the wrong direction, does not get them there.
  const expected = risk.kind === 'possible_rename' ? risk.fields.slice(1) : risk.fields;
  let hidden = false;
  for (const op of operations) {
    const here = op.collection !== undefined && collections.has(op.collection);
    if (risk.kind === 'collection_changed') {
      const movesDocuments = op.kind === 'renameCollection' && op.to === change.collection;
      if (here && movesDocuments) return 'covered';
    } else if (here) {
      const written = fieldWrittenBy(op);
      if (written !== undefined && expected.includes(written)) return 'covered';
    }
    // Data updates often hide their fields behind a pipeline or a callback.
    const opaque = op.kind === 'unknown' && (here || op.collection === undefined);
    if (opaque || (here && op.kind === 'updateData' && op.field === undefined)) hidden = true;
  }
  return hidden ? 'not_visible' : 'none';
}
