import type { SourceLocation } from '@bifrost/shared';
import type { Diagnostic, FileChange, RepoModel } from '../types';
import { matchesAny, toPosix } from '../util/paths';

/**
 * Small helpers shared by the static checks and the validation planner: repository lookup,
 * locale-independent ordering, and wording for evidence text.
 */

/** Evidence text stays readable: name a few items, count the rest. */
const MAX_LISTED = 3;
/** Evidence is stored in MongoDB, so hostile inputs must not be able to grow `details` without bound. */
export const MAX_DETAIL_ITEMS = 100;

/** Code-unit order. `localeCompare` depends on the host's locale data, which would break determinism. */
export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const sortedUnique = (values: Iterable<string>): string[] =>
  [...new Set(values)].sort(compareText);

export const compareLocations = (a: SourceLocation, b: SourceLocation): number =>
  compareText(a.repoKey, b.repoKey) ||
  compareText(a.file, b.file) ||
  a.line - b.line ||
  (a.column ?? 0) - (b.column ?? 0);

export const findRepo = (models: readonly RepoModel[], repoKey: string): RepoModel | undefined =>
  models.find((m) => m.repoKey === repoKey);

/** Files changed in one repository, with paths in repository-relative POSIX form, sorted by path. */
export function changesForRepo(changes: readonly FileChange[], repoKey: string): FileChange[] {
  return changes
    .filter((c) => c.repoKey === repoKey)
    .map((c) => ({
      ...c,
      path: toPosix(c.path),
      ...(c.previousPath === undefined ? {} : { previousPath: toPosix(c.previousPath) }),
    }))
    .sort((a, b) => compareText(a.path, b.path) || compareText(a.status, b.status));
}

/** A limit that names no file applies to the repository: some of its files are missing, and not which. */
export const isRepositoryLimit = (d: Diagnostic): boolean =>
  d.code === 'file_limit' && d.location === undefined;

/** Test files of a repository: they are not production code, so they never prove a production break. */
export function testFilesOf(repo: RepoModel): Set<string> {
  const files = new Set(repo.tests.map((t) => toPosix(t.file)));
  for (const m of repo.modules) if (m.isTest) files.add(toPosix(m.file));
  return files;
}

export const isTestFile = (repo: RepoModel, known: ReadonlySet<string>, file: string): boolean =>
  known.has(toPosix(file)) || matchesAny(repo.config?.tests.patterns ?? [], file);

/** `.txt` is left out on purpose: requirements.txt is a dependency list. */
const DOCUMENTATION = /(?:\.(?:md|markdown|rst|adoc)|(?:^|\/)(?:LICENSE|NOTICE|CODEOWNERS))$/i;

/** Prose runs nowhere: it cannot break a build, and it changes nothing in the graph. */
export const isDocumentation = (file: string): boolean => DOCUMENTATION.test(file);

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

/** "a", "a and b", "a, b and c", "a, b, c and 4 more". */
export function listText(items: readonly string[], max = MAX_LISTED): string {
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`;
  if (shown.length <= 1) return shown.join('');
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** "src/a.ts:12", prefixed with the repository when it is not the one the reader is looking at. */
export const locationText = (
  location: Pick<SourceLocation, 'repoKey' | 'file' | 'line'>,
  homeRepoKey: string,
): string =>
  `${location.repoKey === homeRepoKey ? '' : `${location.repoKey} `}${location.file}:${location.line}`;
