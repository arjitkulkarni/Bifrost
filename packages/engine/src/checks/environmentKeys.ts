import type { SourceLocation } from '@bifrost/shared';
import type { ChangeAnalysisInput, EnvRef, RepoModel } from '../types';
import { compareLocations, compareText, isTestFile, testFilesOf } from './common';

/**
 * Which environment variables does a pull request start to rely on or stop to provide, and which
 * environments do we know the variable names of? Keys come from analysed code, so they only ever go
 * into Map and Set.
 */

export interface ChangedKey {
  name: string;
  reason: 'newly_referenced' | 'newly_required' | 'no_longer_declared' | 'newly_absent';
  /** What the head manifest says about the key. */
  declaration: 'required' | 'optional' | 'none';
  /** Uses in production code at head, sorted. Empty when the key is only declared. */
  references: SourceLocation[];
}

export interface KnownEnvironment {
  name: string;
  keys: ReadonlySet<string>;
  source: 'provider' | 'manifest';
}

/** Set by the bundler, so they exist without being defined in any environment. */
const IMPORT_META_BUILT_INS = new Set(['MODE', 'DEV', 'PROD', 'BASE_URL', 'SSR']);

/**
 * Someone may paste `KEY=value` into a manifest. Keep the name; the value must never get further.
 * Everything that turns a declared or referenced key into output has to go through this.
 */
export const keyName = (raw: string): string => raw.split('=', 1)[0]!.trim();

export const isBuiltIn = (ref: EnvRef): boolean =>
  ref.key === 'NODE_ENV' || (ref.kind === 'import.meta.env' && IMPORT_META_BUILT_INS.has(ref.key));

/** Production uses by key. Variables that only tests read do not have to exist in an environment. */
function referencesByKey(repo: RepoModel | undefined): Map<string, SourceLocation[]> {
  const found = new Map<string, SourceLocation[]>();
  if (!repo) return found;
  const tests = testFilesOf(repo);
  for (const ref of repo.envRefs) {
    const name = keyName(ref.key);
    if (!name || isBuiltIn(ref) || isTestFile(repo, tests, ref.file)) continue;
    const locations = found.get(name);
    if (locations) locations.push(ref.location);
    else found.set(name, [ref.location]);
  }
  for (const locations of found.values()) locations.sort(compareLocations);
  return found;
}

const manifestOf = (repo: RepoModel | undefined) => ({
  required: new Set((repo?.config?.env.required ?? []).map(keyName).filter(Boolean)),
  optional: new Set((repo?.config?.env.optional ?? []).map(keyName).filter(Boolean)),
});

export function changedKeys(base: RepoModel | undefined, head: RepoModel): ChangedKey[] {
  const before = referencesByKey(base);
  const after = referencesByKey(head);
  const oldManifest = manifestOf(base);
  const manifest = manifestOf(head);
  const declaration = (name: string): ChangedKey['declaration'] =>
    manifest.required.has(name) ? 'required' : manifest.optional.has(name) ? 'optional' : 'none';

  const keys = new Map<string, ChangedKey>();
  for (const [name, references] of after) {
    const wasDeclared = oldManifest.required.has(name) || oldManifest.optional.has(name);
    const lostDeclaration = wasDeclared && declaration(name) === 'none';
    if (before.has(name) && !lostDeclaration) continue;
    const reason = before.has(name) ? 'no_longer_declared' : 'newly_referenced';
    keys.set(name, { name, reason, declaration: declaration(name), references });
  }
  for (const name of manifest.required) {
    if (oldManifest.required.has(name) || keys.has(name) || name === 'NODE_ENV') continue;
    const references = after.get(name) ?? [];
    keys.set(name, { name, reason: 'newly_required', declaration: 'required', references });
  }
  for (const name of newlyAbsent(base, head, manifest.required)) {
    if (keys.has(name) || name === 'NODE_ENV') continue;
    const references = after.get(name) ?? [];
    keys.set(name, { name, reason: 'newly_absent', declaration: 'required', references });
  }
  return [...keys.values()].sort((a, b) => compareText(a.name, b.name));
}

/**
 * Required names that an environment of the manifest lacks at head but not at base: the name was
 * taken off its list, or the environment is new. A gap that was there before is not reported.
 */
function newlyAbsent(
  base: RepoModel | undefined,
  head: RepoModel,
  required: ReadonlySet<string>,
): string[] {
  const before = new Map(environmentLists(base));
  return environmentLists(head).flatMap(([environment, keys]) => {
    const old = before.get(environment);
    return [...required].filter((name) => !keys.has(name) && (!old || old.has(name)));
  });
}

const environmentLists = (repo: RepoModel | undefined): Array<[string, Set<string>]> =>
  Object.entries(repo?.config?.env.environments ?? {}).map(([name, keys]) => [
    name,
    new Set(keys.map(keyName)),
  ]);

/**
 * Environments whose variable names are known. A provider's list wins over the manifest's for the
 * same environment, because it describes what is really set.
 */
export function knownEnvironments(
  head: RepoModel,
  environmentKeys: ChangeAnalysisInput['environmentKeys'],
): KnownEnvironment[] {
  const known = new Map<string, KnownEnvironment>();
  const add = (
    lists: Record<string, string[]> | undefined,
    source: KnownEnvironment['source'],
  ): void => {
    for (const [name, keys] of Object.entries(lists ?? {})) {
      known.set(name, { name, keys: new Set(keys.map(keyName)), source });
    }
  };
  add(head.config?.env.environments, 'manifest');
  // `repoKey` is caller data too: an own-property check keeps `__proto__` from resolving to anything.
  if (environmentKeys && Object.hasOwn(environmentKeys, head.repoKey)) {
    add(environmentKeys[head.repoKey], 'provider');
  }
  return [...known.values()].sort((a, b) => compareText(a.name, b.name));
}
