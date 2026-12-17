/**
 * Everything a contract check needs to know about the pull request, prepared once: endpoints and
 * their users on both sides, and which of them the pull request can affect.
 */
import type { FileChange, ContractChange, ContractLink, Diagnostic, RepoModel } from '../types';
import { changesForRepo, findRepo, isRepositoryLimit } from '../checks/common';
import { repoFilesByKey, type RepoFiles } from '../graph/repoFiles';
import type { ConsumerCall } from '../types';
import { toPosix } from '../util/paths';
import { indexEndpoints, type IndexedEndpoint } from './endpoints';
import {
  callSignature,
  collectUsage,
  indexKnownUse,
  requestSignature,
  useKey,
  withoutTestReads,
  type KnownUse,
  type LinkedCall,
  type Usage,
} from './usage';

export interface ContractCheckInput {
  base: RepoModel[];
  head: RepoModel[];
  baseLinks: ContractLink[];
  headLinks: ContractLink[];
  contractChanges: ContractChange[];
  prRepoKey: string;
  baseSha: string;
  headSha: string;
  /**
   * Files changed by the pull request. They show that the code behind a response was edited even
   * when its type stayed the same or is unknown on both sides. Without them such an endpoint is
   * reported as undetermined, but never as required.
   */
  changes?: FileChange[];
}

export interface Project {
  input: ContractCheckInput;
  base: { endpoints: Map<string, IndexedEndpoint>; files: Map<string, RepoFiles> };
  head: { endpoints: Map<string, IndexedEndpoint>; files: Map<string, RepoFiles>; usage: Usage };
  changeOf: Map<string, ContractChange>;
  /** The endpoint that the same request reached before the pull request. */
  previousTargetOf(call: ConsumerCall): IndexedEndpoint | undefined;
  wasRequestedBefore(call: ConsumerCall): boolean;
  knownUse(endpointKey: string, repoKey: string): KnownUse;
  isTouched(endpoint: IndexedEndpoint): boolean;
  /** Was anything edited that the code around the endpoint can reach? */
  mayBeTouched(endpoint: IndexedEndpoint): boolean;
  isConsumerChanged(endpointKey: string, calls: readonly ConsumerCall[]): boolean;
  isUsageUnclear(call: ConsumerCall): boolean;
  /** False when extraction sees less of the repository than before, so absence proves nothing. */
  canProveRemoval(repoKey: string): boolean;
}

const NO_USE: KnownUse = {
  reads: new Set(),
  failureReads: new Set(),
  expected: [],
  untraced: new Set(),
  signatures: new Set(),
};

/** Gaps that can hide a route that still exists. */
const HIDES_ROUTES: ReadonlyArray<Diagnostic['code']> = [
  'dynamic_route',
  'parse_error',
  'file_limit',
];

export function prepareProject(input: ContractCheckInput): Project {
  const { prRepoKey } = input;
  const withoutTests = withoutTestReads(input.head);
  const clean = (usage: Usage): Usage => ({
    ...usage,
    linked: usage.linked.map((l): LinkedCall => ({ ...l, call: withoutTests(l.call) })),
  });
  const baseUsage = clean(collectUsage(input.base, input.baseLinks));
  const baseEndpoints = indexEndpoints(input.base);
  const known = indexKnownUse(baseUsage.linked);
  const requestKey = (call: ConsumerCall) => JSON.stringify([call.repoKey, requestSignature(call)]);
  const previousTargets = new Map(baseUsage.linked.map((l) => [requestKey(l.call), l.endpointKey]));
  const requestedBefore = new Set(input.base.flatMap((m) => m.consumers).map(requestKey));
  const changeOf = new Map(input.contractChanges.map((c) => [c.endpointKey, c]));
  const changedFiles =
    input.changes &&
    new Set(
      changesForRepo(input.changes, prRepoKey).flatMap((c) =>
        c.previousPath === undefined ? [c.path] : [c.path, c.previousPath],
      ),
    );

  const routeFiles = new Set(
    (findRepo(input.head, prRepoKey)?.endpoints ?? []).map((e) => toPosix(e.handlerFile)),
  );
  let surroundings: Array<(file: string) => Set<string>> | undefined;
  const knownUse: Project['knownUse'] = (key, repoKey) => known.get(useKey(key, repoKey)) ?? NO_USE;

  return {
    input,
    base: { endpoints: baseEndpoints, files: repoFilesByKey(input.base) },
    head: {
      endpoints: indexEndpoints(input.head),
      files: repoFilesByKey(input.head),
      usage: clean(collectUsage(input.head, input.headLinks)),
    },
    changeOf,
    previousTargetOf: (call) => {
      const key = previousTargets.get(requestKey(call));
      return key === undefined ? undefined : baseEndpoints.get(key);
    },
    wasRequestedBefore: (call) => requestedBefore.has(requestKey(call)),
    knownUse,
    isTouched: ({ key, info, files }) => {
      if (info.repoKey !== prRepoKey) return false;
      if (changeOf.has(key)) return true;
      const all = [...files, ...(baseEndpoints.get(key)?.files ?? [])];
      return changedFiles !== undefined && all.some((file) => changedFiles.has(file));
    },
    mayBeTouched: ({ info }) => {
      if (info.repoKey !== prRepoKey) return false;
      if (changedFiles === undefined) return true;
      surroundings ??= [input.base, input.head].map((m) => filesAround(findRepo(m, prRepoKey)));
      const own = toPosix(info.handlerFile);
      // Another route file answers other requests.
      const isOther = (file: string) => file !== own && routeFiles.has(file);
      return surroundings.some((around) =>
        [...around(own)].some((file) => changedFiles.has(file) && !isOther(file)),
      );
    },
    isConsumerChanged: (key, calls) => {
      const own = calls.filter((c) => c.repoKey === prRepoKey);
      const { signatures } = knownUse(key, prRepoKey);
      const isEdited = (file: string) => changedFiles?.has(toPosix(file)) ?? false;
      return own.some(
        (c) =>
          isEdited(c.file) ||
          [...c.reads, ...(c.failureReads ?? [])].some(
            (r) => r.location.repoKey === prRepoKey && isEdited(r.location.file),
          ) ||
          !signatures.has(callSignature(c)),
      );
    },
    isUsageUnclear: usageGaps(input.head),
    canProveRemoval: (repoKey) => {
      const count = (models: readonly RepoModel[], code: Diagnostic['code']) =>
        findRepo(models, repoKey)?.diagnostics.filter((d) => d.code === code).length ?? 0;
      return (
        HIDES_ROUTES.every((code) => count(input.head, code) <= count(input.base, code)) &&
        !lostFiles(findRepo(input.base, repoKey), findRepo(input.head, repoKey), changedFiles)
      );
    },
  };
}

/**
 * The files an endpoint can depend on when its own imports do not show it, as with a dependency
 * container: everything that the files importing the handler import themselves.
 */
function filesAround(repo: RepoModel | undefined): (file: string) => Set<string> {
  const imports = new Map<string, string[]>();
  const importers = new Map<string, string[]>();
  const add = (edges: Map<string, string[]>, from: string, to: string) => {
    const list = edges.get(from);
    if (list) list.push(to);
    else edges.set(from, [to]);
  };
  for (const { file, imports: refs, isTest } of repo?.modules ?? []) {
    if (isTest) continue;
    for (const { resolvedFile } of refs) {
      if (resolvedFile === undefined) continue;
      add(imports, toPosix(file), toPosix(resolvedFile));
      add(importers, toPosix(resolvedFile), toPosix(file));
    }
  }
  const reach = (from: Iterable<string>, edges: ReadonlyMap<string, readonly string[]>) => {
    const seen = new Set(from);
    for (const file of seen) for (const next of edges.get(file) ?? []) seen.add(next);
    return seen;
  };
  return (file) => reach(reach([file], importers), imports);
}

/**
 * Did a size limit drop files that the base still had? A repository at the limit loses its last
 * file whenever a pull request adds one, and the routes in it must not be reported as removed.
 */
function lostFiles(
  base: RepoModel | undefined,
  head: RepoModel | undefined,
  changedFiles: ReadonlySet<string> | undefined,
): boolean {
  if (!base || !head || !head.diagnostics.some(isRepositoryLimit)) return false;
  const present = new Set(head.modules.map((m) => toPosix(m.file)));
  return base.modules
    .map((m) => toPosix(m.file))
    .some((file) => !present.has(file) && !changedFiles?.has(file));
}

/**
 * Diagnostics name the line where following the response stopped. A call without any read is
 * treated as unclear if its file has such a gap anywhere, because the gap may well be the reason.
 */
function usageGaps(models: readonly RepoModel[]): (call: ConsumerCall) => boolean {
  const files = new Set<string>();
  const lines = new Set<string>();
  for (const d of models.flatMap((m) => m.diagnostics)) {
    if (d.code !== 'unknown_consumer_type' || !d.location) continue;
    const file = JSON.stringify([d.location.repoKey, toPosix(d.location.file)]);
    files.add(file);
    lines.add(`${file}:${d.location.line}`);
  }
  return (call) => {
    const file = JSON.stringify([call.repoKey, toPosix(call.file)]);
    return call.reads.length === 0 ? files.has(file) : lines.has(`${file}:${call.location.line}`);
  };
}
