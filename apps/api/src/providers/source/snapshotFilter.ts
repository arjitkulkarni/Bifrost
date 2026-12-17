/**
 * Which files of a repository become part of an analysis snapshot, and the limits applied.
 *
 * Shared by the GitHub (tarball) and local-git source providers so both produce the same
 * snapshot for the same commit. The engine only needs text that describes structure — source
 * modules, JSON manifests, SQL migrations, YAML, env templates and the README — so everything
 * else (vendored dependencies, build output, binaries, lockfiles) is skipped before it is read.
 *
 * Limits are explicit and reported: when a file is skipped for size, count or because it is
 * binary, the snapshot carries `truncated`, which the pipeline surfaces as a limitation rather
 * than silently analysing less than the whole repository.
 */
import type { RepoSnapshot } from '@bifrost/engine';
import { unprocessable, type AppError } from '../../lib/errors';

export const DEFAULT_MAX_FILES = 3000;
export const DEFAULT_MAX_FILE_BYTES = 400 * 1024;

/**
 * The most files GitHub lists for a pull request. A longer list is refused instead of cut: an
 * analysis of the first files would look like one of the whole change.
 */
export const MAX_CHANGED_FILES = 3000;

export const tooManyChangedFiles = (repo: { fullName: string }, count: number): AppError =>
  unprocessable(
    `This change touches ${count} files in ${repo.fullName}. At most ${MAX_CHANGED_FILES} can be analysed, so split it into smaller pull requests.`,
  );

/** Files that are read one by one may be larger than those of a snapshot, but not of any size. */
export const MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024;

export const fileTooLarge = (path: string): AppError =>
  unprocessable(`${path} was not read, because it is larger than 10 MB`);

export const compareByPath = (a: { path: string }, b: { path: string }): number =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

const TEXT_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'sql',
  'yml',
  'yaml',
]);
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'build', '.next', 'coverage', '.git']);
/** Large generated manifests that carry no structural information for the engine. */
const SKIPPED_FILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
]);

/** True when a repository-relative POSIX path is worth loading into a snapshot. */
export function isSnapshotCandidate(path: string): boolean {
  if (!path || path.endsWith('/')) return false;
  const segments = path.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return false;
  if (segments.slice(0, -1).some((s) => SKIPPED_DIRECTORIES.has(s))) return false;
  const base = segments[segments.length - 1]!;
  if (SKIPPED_FILES.has(base)) return false;
  if (base === 'bifrost.config.json') return true;
  if (base === '.env.example' || base.endsWith('.env.example')) return true;
  if (/^readme\.md$/i.test(base)) return true;
  if (/\.min\.(js|mjs|cjs)$/i.test(base)) return false;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 && !base.startsWith('.')) return false;
  const ext = base.slice(dot + 1).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}

/** A NUL byte in the first 8 KB is the same heuristic git uses to call a file binary. */
export function looksBinary(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, 8000);
  for (let i = 0; i < end; i++) if (bytes[i] === 0) return true;
  return false;
}

/** Root config first (it must never be cut by the file limit), then plain path order. */
export function snapshotOrder(a: string, b: string): number {
  const pa = a === 'bifrost.config.json' ? 0 : a === 'package.json' ? 1 : 2;
  const pb = b === 'bifrost.config.json' ? 0 : b === 'package.json' ? 1 : 2;
  if (pa !== pb) return pa - pb;
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface SnapshotLimits {
  maxFiles: number;
  maxFileBytes: number;
}

export function resolveLimits(options?: {
  maxFiles?: number;
  maxFileBytes?: number;
}): SnapshotLimits {
  return {
    maxFiles: options?.maxFiles && options.maxFiles > 0 ? options.maxFiles : DEFAULT_MAX_FILES,
    maxFileBytes:
      options?.maxFileBytes && options.maxFileBytes > 0
        ? options.maxFileBytes
        : DEFAULT_MAX_FILE_BYTES,
  };
}

/** Names a few skipped files, so that the reader can tell whether the gap matters. */
function naming(paths: string[]): string {
  const shown = paths.slice(0, 3).join(', ');
  return paths.length > 3 ? `${shown} and ${paths.length - 3} more` : shown;
}

/**
 * Accumulates files for one snapshot and counts what was skipped, so both providers report
 * truncation identically. Call `consider` with the size before reading content (cheap
 * rejection), then `add` with the bytes.
 */
export class SnapshotBuilder {
  private readonly files = new Map<string, string>();
  private count = 0;
  private readonly tooLarge: string[] = [];
  private overLimit = 0;
  private readonly binary: string[] = [];
  private readonly decoder = new TextDecoder('utf-8');

  constructor(private readonly limits: SnapshotLimits) {}

  /** Returns false (and records why) when a candidate of this size cannot be added. */
  consider(path: string, size: number): boolean {
    if (size > this.limits.maxFileBytes) {
      this.tooLarge.push(path);
      return false;
    }
    if (this.count >= this.limits.maxFiles) {
      this.overLimit++;
      return false;
    }
    return true;
  }

  add(path: string, bytes: Uint8Array): void {
    if (bytes.length > this.limits.maxFileBytes) {
      this.tooLarge.push(path);
      return;
    }
    if (looksBinary(bytes)) {
      this.binary.push(path);
      return;
    }
    if (this.count >= this.limits.maxFiles) {
      this.overLimit++;
      return;
    }
    // Strip a UTF-8 BOM so parsers see the same text regardless of the editor that saved it.
    const text = this.decoder.decode(bytes);
    this.files.set(path, text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    this.count++;
  }

  build(repoKey: string, ref: string, sha: string): RepoSnapshot {
    const files: Record<string, string> = {};
    for (const path of [...this.files.keys()].sort()) files[path] = this.files.get(path)!;
    const snapshot: RepoSnapshot = { repoKey, ref, sha, files };
    const skippedFiles = this.tooLarge.length + this.overLimit + this.binary.length;
    if (skippedFiles > 0) {
      const { maxFiles, maxFileBytes } = this.limits;
      const reasons: string[] = [];
      if (this.overLimit) {
        reasons.push(`file limit of ${maxFiles} reached (${this.overLimit} skipped)`);
      }
      if (this.tooLarge.length) {
        const limit = Math.round(maxFileBytes / 1024);
        reasons.push(`${this.tooLarge.length} larger than ${limit} KB (${naming(this.tooLarge)})`);
      }
      if (this.binary.length) {
        reasons.push(`${this.binary.length} with binary content (${naming(this.binary)})`);
      }
      snapshot.truncated = { reason: reasons.join('; '), skippedFiles };
    }
    return snapshot;
  }
}
