import type { SourceLocation } from '@bifrost/shared';
import type { DbAccess, DbModelInfo, RepoModel } from '../types';
import { toPosix } from '../util/paths';
import { compareLocations, compareText, isTestFile, testFilesOf } from './common';
import { fieldDependsOn, sameName } from './migrationOperations';

/**
 * Where does head code use a collection or field? Only statically visible uses count as proof.
 * Migrations are history and tests are not production code, so neither is a reference.
 */

export interface StorageReference {
  kind: 'read' | 'write' | 'model';
  location: SourceLocation;
  /** Field as written in the code, for field-level references. */
  field?: string;
  /** Mongoose model and the type it declares for the field. */
  modelName?: string;
  declaredType?: string;
  /**
   * `inferred` for other repositories: they are matched by collection name, which assumes that
   * both repositories use the same database.
   */
  confidence: 'static' | 'inferred';
}

export interface ReferenceSearch {
  references: StorageReference[];
  /** Accesses to the collection whose fields are not visible, e.g. `User.find()`. */
  wholeDocumentAccesses: number;
}

export interface ReferenceIndex {
  collection(name: string, sql: boolean): ReferenceSearch;
  field(collection: string, field: string, sql: boolean): ReferenceSearch;
}

interface Entry<T> {
  repoKey: string;
  value: T;
}

export function indexReferences(head: readonly RepoModel[], prRepoKey: string): ReferenceIndex {
  const prRepo = head.find((m) => m.repoKey === prRepoKey);
  const accesses: Array<Entry<DbAccess>> = [];
  const models: Array<Entry<DbModelInfo>> = [];

  for (const repo of head) {
    // A repository configured for another kind of database cannot share these collections.
    if (repo !== prRepo && repo.config && prRepo?.config) {
      if (repo.config.database.kind !== prRepo.config.database.kind) continue;
    }
    const tests = testFilesOf(repo);
    const migrations = new Set(repo.migrations.map((m) => toPosix(m.file)));
    const dir = repo.config ? toPosix(repo.config.database.migrationsDir).replace(/\/+$/, '') : '';
    const isProductionCode = (file: string) => {
      const path = toPosix(file);
      if (migrations.has(path) || (dir !== '' && path.startsWith(`${dir}/`))) return false;
      return !isTestFile(repo, tests, path);
    };
    for (const value of repo.dbAccesses) {
      if (isProductionCode(value.file)) accesses.push({ repoKey: repo.repoKey, value });
    }
    for (const value of repo.dbModels) {
      if (isProductionCode(value.file)) models.push({ repoKey: repo.repoKey, value });
    }
  }

  const confidence = (repoKey: string) => (repoKey === prRepoKey ? 'static' : 'inferred');
  const cache = new Map<string, { accesses: typeof accesses; models: typeof models }>();
  const inCollection = (name: string, sql: boolean) => {
    const key = `${sql ? 'sql' : 'mongo'}:${name}`;
    let found = cache.get(key);
    if (!found) {
      found = {
        accesses: accesses.filter((a) => sameName(a.value.collection, name, sql)),
        models: models.filter((m) => sameName(m.value.collection, name, sql)),
      };
      cache.set(key, found);
    }
    return found;
  };

  return {
    collection(name, sql) {
      const found = inCollection(name, sql);
      const references: StorageReference[] = [
        ...found.accesses.map(({ repoKey, value }) => ({
          kind: value.mode,
          location: value.location,
          confidence: confidence(repoKey) as StorageReference['confidence'],
        })),
        ...found.models.map(({ repoKey, value }) => ({
          kind: 'model' as const,
          location: value.location,
          modelName: value.name,
          confidence: confidence(repoKey) as StorageReference['confidence'],
        })),
      ];
      return { references: sortReferences(references), wholeDocumentAccesses: 0 };
    },
    field(collection, field, sql) {
      const found = inCollection(collection, sql);
      const references: StorageReference[] = [];
      let wholeDocumentAccesses = 0;
      for (const { repoKey, value } of found.accesses) {
        if (value.fields.length === 0) wholeDocumentAccesses++;
        for (const used of value.fields) {
          if (!fieldDependsOn(used, field, sql)) continue;
          references.push({
            kind: value.mode,
            location: value.location,
            field: used,
            confidence: confidence(repoKey),
          });
        }
      }
      for (const { repoKey, value } of found.models) {
        for (const [declared, info] of Object.entries(value.fields)) {
          if (!fieldDependsOn(declared, field, sql)) continue;
          references.push({
            kind: 'model',
            location: value.location,
            field: declared,
            modelName: value.name,
            declaredType: info.type,
            confidence: confidence(repoKey),
          });
        }
      }
      return { references: sortReferences(references), wholeDocumentAccesses };
    },
  };
}

/** Strongest proof first: same repository, then code that reads or writes, then declarations. */
function sortReferences(references: StorageReference[]): StorageReference[] {
  const rank = (r: StorageReference) =>
    (r.confidence === 'static' ? 0 : 2) + (r.kind === 'model' ? 1 : 0);
  return references.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      compareLocations(a.location, b.location) ||
      compareText(a.kind, b.kind) ||
      compareText(a.field ?? '', b.field ?? ''),
  );
}
