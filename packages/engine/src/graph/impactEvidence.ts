/**
 * The evidence record of the impact analysis: was the whole change traced, and where does it lead?
 *
 * It never claims that anything works, only how far the dependency map can be trusted for this
 * pull request. `passed` therefore means that every changed file is on the map and that no gap was
 * found next to it. A gap in the changed code itself is a warning, because then all other checks
 * may have missed something too. A gap elsewhere only leaves part of the reach unknown.
 */
import {
  nodeId,
  type DependencyGraph,
  type EvidenceDraft,
  type ImpactAnalysis,
} from '@bifrost/shared';
import {
  compareLocations,
  compareText,
  isDocumentation,
  isRepositoryLimit,
  listText,
  MAX_DETAIL_ITEMS,
  plural,
  sortedUnique,
} from '../checks/common';
import type { Diagnostic, FileChange, RepoModel } from '../types';
import { toPosix } from '../util/paths';
import type { OpenMount } from './impact';

export interface ImpactEvidenceInput {
  head: RepoModel[];
  graph: DependencyGraph;
  /** Graph of the base state: only there do removed endpoints still have consumers. */
  baseGraph: DependencyGraph;
  changes: FileChange[];
  impact: ImpactAnalysis;
  openMounts: OpenMount[];
  prRepoKey: string;
  baseSha: string;
  headSha: string;
}

interface Gap {
  repoKey: string;
  file: string;
  line: number;
  message: string;
}

/** Problems that can hide an edge of the graph. The others are reported by the check they affect. */
const HIDES_EDGES: ReadonlyArray<Diagnostic['code']> = [
  'parse_error',
  'unresolved_import',
  'dynamic_route',
  'dynamic_url',
];

const CODE_FILE = /\.[cm]?[jt]sx?$/;

/** Returns undefined when the change touches nothing that could depend on anything, such as prose. */
export function impactEvidence(input: ImpactEvidenceInput): EvidenceDraft | undefined {
  const { head, impact, prRepoKey, baseSha, headSha } = input;
  if (impact.impacted.length === 0) return undefined;
  const changes = inPathOrder(input.changes);

  const scope = readScope(input);
  const unread = unreadChanges(head, changes);
  const untraced = untracedChanges(changes, impact).filter(
    (c) => !unread.some((u) => u.repoKey === c.repoKey && u.file === c.file),
  );
  const gaps = nearbyGaps(head, scope).filter((g) => !unread.some((u) => isSamePlace(u, g)));
  const unresolved = [...unread, ...gaps];
  const partlyLoaded = sortedUnique(
    head
      .filter(
        (m) => isPartlyLoaded(m) && (scope.hasEndpoint || scope.repositories.includes(m.repoKey)),
      )
      .map((m) => m.repoKey),
  );

  const place = (p: { repoKey: string; file: string }) =>
    p.repoKey === prRepoKey ? p.file : `${p.repoKey} ${p.file}`;
  const mounted = sortedUnique(input.openMounts.map((m) => place({ ...m, file: m.router })));
  const isTraced = untraced.length + gaps.length + partlyLoaded.length + mounted.length === 0;
  const status = unread.length > 0 ? 'warning' : isTraced ? 'passed' : 'unknown';
  const others = scope.repositories.filter((key) => key !== prRepoKey);

  const parts = [reachText(scope, others, prRepoKey)];
  if (unread.length > 0) {
    parts.push(
      `${plural(unread.length, 'changed file')} could not be read completely, so every check may have missed something there: ${listText(unread.map((u) => `${place(u)}:${u.line}`))}.`,
    );
  }
  if (untraced.length > 0) {
    const verb = untraced.length === 1 ? 'is' : 'are';
    parts.push(
      `${plural(untraced.length, 'changed file')} ${verb} not part of the dependency map, so what depends on ${untraced.length === 1 ? 'it' : 'them'} was not traced: ${listText(untraced.map(place))}.`,
    );
  }
  if (gaps.length > 0) {
    parts.push(
      `${plural(gaps.length, 'place')} in the code could not be resolved and may hide further dependents: ${listText(gaps.map((g) => `${place(g)}:${g.line}`))}.`,
    );
  }
  if (mounted.length > 0) {
    const hosts = sortedUnique(input.openMounts.map(place));
    parts.push(
      `${listText(hosts)} ${hosts.length === 1 ? 'loads' : 'load'} the routes in ${listText(mounted)}. Whether the change reaches them, for example as middleware, was not traced.`,
    );
  }
  if (partlyLoaded.length > 0) {
    parts.push(
      `Not all files of ${listText(partlyLoaded)} were loaded, so dependents may be missing there.`,
    );
  }

  const [firstUnread] = unread;
  return {
    key: `impact:${prRepoKey}`,
    category: 'impact',
    checkName: 'Impact analysis',
    status,
    severity: status === 'warning' ? 'medium' : status === 'unknown' ? 'low' : 'info',
    required: false,
    title: titleFor(status, unread.length, others, prRepoKey),
    summary: parts.join(' '),
    executor: 'static',
    source: {
      repoKey: prRepoKey,
      ...(firstUnread?.repoKey === prRepoKey
        ? { file: firstUnread.file, line: firstUnread.line }
        : {}),
      baseSha,
      headSha,
    },
    details: {
      changedNodes: scope.changed.length,
      affectedNodes: scope.dependents,
      repositories: scope.repositories.slice(0, MAX_DETAIL_ITEMS),
      crossedThrough: scope.crossings.slice(0, MAX_DETAIL_ITEMS),
      unresolved: unresolved.slice(0, MAX_DETAIL_ITEMS),
      unresolvedTotal: unresolved.length,
      untracedFiles: untraced.slice(0, MAX_DETAIL_ITEMS).map(place),
      untracedTotal: untraced.length,
      untracedRoutes: mounted.slice(0, MAX_DETAIL_ITEMS),
      partlyLoaded,
    },
    relatedNodeIds: scope.changed,
    reproduce: {
      description: `Start at the files changed between ${baseSha.slice(0, 7)} and ${headSha.slice(0, 7)} and follow what imports, calls or reads them in the connected repositories.`,
    },
  };
}

interface Scope {
  changed: string[];
  /** Parts of the code that depend on the change; groups and selected tests are not counted. */
  dependents: number;
  repositories: string[];
  /** Endpoints and collections over which the change leaves the repository it was made in. */
  crossings: string[];
  hasEndpoint: boolean;
  has(id: string): boolean;
}

function readScope({ impact, graph, baseGraph, prRepoKey }: ImpactEvidenceInput): Scope {
  const changed = sortedUnique(impact.changed.map((c) => c.nodeId));
  const all = new Set([...changed, ...impact.impacted.map((n) => n.nodeId)]);
  const repositories = new Set<string>();
  let dependents = 0;

  for (const { nodeId: id, distance, via } of impact.impacted) {
    const last = via[via.length - 1];
    if (last === 'validates') continue;
    const repoKey = repositoryOf(id);
    if (repoKey !== undefined) repositories.add(repoKey);
    if (distance > 0 && last !== 'contains') dependents += 1;
  }
  // An impact path names one way into a repository; the edges name all of them.
  const crossings = new Set<string>();
  for (const { from, to, kind } of [...graph.edges, ...baseGraph.edges]) {
    const repoKey = repositoryOf(from);
    if (repoKey === prRepoKey || repoKey === repositoryOf(to) || kind === 'validates') continue;
    const name = /^(?:endpoint:.*?:|collection:)(.*)$/s.exec(to)?.[1];
    if (name !== undefined && all.has(from) && all.has(to)) crossings.add(name);
  }
  return {
    changed,
    dependents,
    repositories: sortedUnique(repositories),
    crossings: sortedUnique(crossings),
    hasEndpoint: [...all].some((id) => id.startsWith('endpoint:')),
    has: (id) => all.has(id),
  };
}

/** `module:acme/api:src/a.ts` → `acme/api`. Collections are shared and belong to no repository. */
function repositoryOf(id: string): string | undefined {
  const [kind, repoKey] = id.split(':', 2);
  return kind === 'collection' ? undefined : repoKey;
}

const isPartlyLoaded = (model: RepoModel): boolean => model.diagnostics.some(isRepositoryLimit);

/** Providers list files in no guaranteed order, and the text names only the first few. */
function inPathOrder(changes: readonly FileChange[]): FileChange[] {
  const listed = new Set<string>();
  return [...changes]
    .map((c) => ({ ...c, path: toPosix(c.path) }))
    .sort(
      (a, b) =>
        compareText(a.repoKey, b.repoKey) ||
        compareText(a.path, b.path) ||
        compareText(a.status, b.status),
    )
    .filter(({ repoKey, path }) => {
      const place = JSON.stringify([repoKey, path]);
      return !listed.has(place) && listed.add(place);
    });
}

/** Changed code that the extractor skipped or could parse only in part. */
function unreadChanges(head: readonly RepoModel[], changes: readonly FileChange[]): Gap[] {
  return changes.flatMap(({ repoKey, path, status }): Gap[] => {
    const file = toPosix(path);
    const model = head.find((m) => m.repoKey === repoKey);
    if (!model || status === 'removed') return [];
    const broken = model.diagnostics.find(
      (d) => d.code === 'parse_error' && d.location !== undefined && d.location.file === file,
    );
    if (broken) {
      return [{ repoKey, file, line: broken.location?.line ?? 1, message: broken.message }];
    }
    // Only blamed on a limit when the repository hit one; some files are left out on purpose.
    const isModelled = model.modules.some((m) => toPosix(m.file) === file);
    return isPartlyLoaded(model) && !isModelled && CODE_FILE.test(file)
      ? [{ repoKey, file, line: 1, message: `${file} is among the files that were not loaded.` }]
      : [];
  });
}

/** Changed files without a node of their own: manifests, styles, configuration. */
function untracedChanges(
  changes: readonly FileChange[],
  impact: ImpactAnalysis,
): Array<{ repoKey: string; file: string }> {
  const changed = new Set(impact.changed.map((c) => c.nodeId));
  return changes
    .map(({ repoKey, path }) => ({ repoKey, file: toPosix(path) }))
    .filter(
      ({ repoKey, file }) =>
        !isDocumentation(file) &&
        ![nodeId.module, nodeId.testSuite, nodeId.migration].some((id) =>
          changed.has(id(repoKey, file)),
        ),
    );
}

/**
 * Gaps that could hide a dependent of this change. An unreadable request matters in every
 * repository as soon as an endpoint is affected; a lost import only where the change arrives.
 */
function nearbyGaps(head: readonly RepoModel[], scope: Scope): Gap[] {
  const reached = new Set(scope.repositories);
  const isNearby = (d: Diagnostic, repoKey: string, file: string): boolean => {
    switch (d.code) {
      case 'dynamic_url':
        return scope.hasEndpoint;
      case 'dynamic_route':
        return scope.has(nodeId.module(repoKey, file));
      default:
        return reached.has(repoKey);
    }
  };
  return head
    .flatMap((model) => model.diagnostics)
    .flatMap((d) => {
      const { location } = d;
      if (!location || d.level === 'info' || !HIDES_EDGES.includes(d.code)) return [];
      const file = toPosix(location.file);
      return isNearby(d, location.repoKey, file) ? [{ ...location, file, message: d.message }] : [];
    })
    .sort(compareLocations)
    .map(({ repoKey, file, line, message }) => ({ repoKey, file, line, message }));
}

const isSamePlace = (a: Gap, b: Gap): boolean =>
  a.repoKey === b.repoKey && a.file === b.file && a.line === b.line;

function reachText(scope: Scope, others: readonly string[], prRepoKey: string): string {
  const found = `${plural(scope.changed.length, 'changed part')} and ${plural(scope.dependents, 'dependent part')} were found on the dependency map.`;
  if (others.length === 0) return `${found} All of them are in ${prRepoKey}.`;
  const through = scope.crossings.length > 0 ? ` through ${listText(scope.crossings)}` : '';
  return `${found} The change reaches ${listText(others)}${through}.`;
}

function titleFor(
  status: 'passed' | 'unknown' | 'warning',
  unread: number,
  others: readonly string[],
  prRepoKey: string,
): string {
  if (status === 'warning') return `${plural(unread, 'changed file')} could not be read completely`;
  if (status === 'unknown') return 'Part of the impact could not be traced';
  return others.length > 0
    ? `Every changed file was traced, and the change reaches ${listText(others)}`
    : `Every changed file was traced within ${prRepoKey}`;
}
