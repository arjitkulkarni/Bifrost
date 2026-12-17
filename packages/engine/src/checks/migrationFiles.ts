import type { Diagnostic, FileChange, MigrationInfo, RepoModel } from '../types';
import { toPosix } from '../util/paths';
import { changesForRepo, compareText, sortedUnique } from './common';

/**
 * Which migrations does a pull request touch? Shared by the static migration check and the
 * planner, so "a migration changed" means the same thing in evidence and in the plan.
 */

export interface TouchedMigration {
  file: string;
  /** How the PR touched a file that already existed at the base; `null` for a new migration. */
  edited: 'modified' | 'renamed' | 'removed' | 'down_removed' | null;
  previousFile?: string;
  /** Extracted head version. Absent when the file was removed or could not be read as a migration. */
  head?: MigrationInfo;
  base?: MigrationInfo;
  /**
   * `listed`: the extractor recognised the file. `unsupported`: it reported that it could not read
   * it. `unrecognised`: a script in the migrations directory that the extractor said nothing about,
   * which may be a helper rather than a migration.
   */
  recognition: 'listed' | 'unsupported' | 'unrecognised';
}

export const UNREADABLE_CODES = ['unsupported_migration', 'parse_error'] as const;

const SCRIPT_FILE = /\.(?:sql|[cm]?[jt]s|py|rb|php|go|java|kt|cs|sh)$/i;
const DECLARATION_FILE = /\.d\.[cm]?ts$/i;
/** Paired SQL rollback files: `001.down.sql`, `001_down.sql`, `001/down.sql`. */
const DOWN_FILE = /(?:^|[/._-])down\.sql$/i;

export const isDownFile = (file: string): boolean => DOWN_FILE.test(file);

function isInMigrationsDir(repo: RepoModel | undefined, file: string): boolean {
  if (!repo?.config) return false;
  const dir = toPosix(repo.config.database.migrationsDir).replace(/\/+$/, '');
  return dir !== '' && dir !== '.' && file.startsWith(`${dir}/`);
}

const isMigrationScript = (repo: RepoModel | undefined, file: string): boolean =>
  isInMigrationsDir(repo, file) &&
  SCRIPT_FILE.test(file) &&
  !DECLARATION_FILE.test(file) &&
  !isDownFile(file);

const byFile = (repo: RepoModel | undefined): Map<string, MigrationInfo> =>
  new Map((repo?.migrations ?? []).map((m) => [toPosix(m.file), m]));

/** Files for which the extractor reported one of these problems. */
export function filesWithDiagnostic(
  repo: RepoModel | undefined,
  codes: ReadonlyArray<Diagnostic['code']>,
): Set<string> {
  const files = new Set<string>();
  for (const d of repo?.diagnostics ?? []) {
    if (d.location && codes.includes(d.code)) files.add(toPosix(d.location.file));
  }
  return files;
}

export function touchedMigrations(input: {
  base: RepoModel | undefined;
  head: RepoModel | undefined;
  changes: readonly FileChange[];
  prRepoKey: string;
}): TouchedMigration[] {
  const baseByFile = byFile(input.base);
  const headByFile = byFile(input.head);
  const unsupported = filesWithDiagnostic(input.head, ['unsupported_migration']);
  const unreadable = filesWithDiagnostic(input.head, UNREADABLE_CODES);
  const touched = new Map<string, TouchedMigration>();

  for (const change of changesForRepo(input.changes, input.prRepoKey)) {
    const file = change.path;
    // A rollback script legitimately drops what its migration created; never judge it as one.
    if (isDownFile(file)) continue;
    const previous = change.previousPath ?? file;
    const base = baseByFile.get(previous) ?? baseByFile.get(file);
    const existed =
      base !== undefined ||
      (change.status === 'modified' && isMigrationScript(input.head, file)) ||
      (change.status === 'renamed' && isMigrationScript(input.base, previous));

    if (change.status === 'removed') {
      if (base) touched.set(file, { file, edited: 'removed', base, recognition: 'listed' });
      continue;
    }
    const head = headByFile.get(file);
    const inDir = isMigrationScript(input.head, file);
    if (!head && !unsupported.has(file) && !inDir) continue;

    touched.set(file, {
      file,
      edited: !existed ? null : change.status === 'renamed' ? 'renamed' : 'modified',
      ...(change.status === 'renamed' && previous !== file ? { previousFile: previous } : {}),
      ...(head ? { head } : {}),
      ...(base ? { base } : {}),
      recognition: head ? 'listed' : unreadable.has(file) ? 'unsupported' : 'unrecognised',
    });
  }

  // Deleting the paired rollback of an existing migration leaves the migration file itself unchanged.
  for (const [file, head] of headByFile) {
    const base = baseByFile.get(file);
    if (touched.has(file) || !base?.hasDown || head.hasDown) continue;
    touched.set(file, { file, edited: 'down_removed', head, base, recognition: 'listed' });
  }
  return [...touched.values()].sort((a, b) => compareText(a.file, b.file));
}

/**
 * Migration scripts whose execution this PR could change, including edited rollback files: the
 * reason to run the declared migration command on a runner.
 */
export function migrationFilesToRun(
  touched: readonly TouchedMigration[],
  head: RepoModel | undefined,
  changes: readonly FileChange[],
  prRepoKey: string,
): string[] {
  const files = touched.filter((m) => m.edited !== 'removed').map((m) => m.file);
  for (const change of changesForRepo(changes, prRepoKey)) {
    const isRollback = isDownFile(change.path) && isInMigrationsDir(head, change.path);
    if (isRollback && change.status !== 'removed') files.push(change.path);
  }
  return sortedUnique(files);
}
