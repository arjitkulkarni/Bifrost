import ts from 'typescript6';
import type { RepoSnapshot } from '../../types';
import { compareText } from './order';

/** Selects and classifies the snapshot files that the extractor works on. */

/** Prefix of every virtual file name handed to the compiler. */
export const ROOT = '/repo/';

const SCRIPT_KINDS: ReadonlyArray<[suffix: string, kind: ts.ScriptKind]> = [
  ['.tsx', ts.ScriptKind.TSX],
  ['.jsx', ts.ScriptKind.JSX],
  ['.ts', ts.ScriptKind.TS],
  ['.mts', ts.ScriptKind.TS],
  ['.cts', ts.ScriptKind.TS],
  ['.js', ts.ScriptKind.JS],
  ['.mjs', ts.ScriptKind.JS],
  ['.cjs', ts.ScriptKind.JS],
];

export const scriptKindOf = (file: string): ts.ScriptKind | undefined =>
  SCRIPT_KINDS.find(([suffix]) => file.endsWith(suffix))?.[1];

export const isDeclarationFile = (file: string): boolean => /\.d\.[cm]?ts$/.test(file);

/** Generated bundles add cost and noise but no structure a person wrote. */
export function looksGenerated(file: string, text: string): boolean {
  if (/\.min\.[cm]?js$/.test(file)) return true;
  if (text.length < 50_000) return false;
  let lines = 1;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lines++;
  return text.length / lines > 500;
}

/**
 * The snapshot as a Map in path order. Keys are normalised to POSIX; entries that would escape the
 * repository or contain control characters are dropped, because they cannot come from git.
 */
export function readSnapshotFiles(snapshot: RepoSnapshot): Map<string, string> {
  const entries: Array<[string, string]> = [];
  for (const key of Object.keys(snapshot.files)) {
    const text = snapshot.files[key];
    if (typeof text !== 'string') continue;
    const path = key.replace(/\\/g, '/').replace(/^(?:\.?\/)+/, '');
    // eslint-disable-next-line no-control-regex
    if (path === '' || /[\u0000-\u001f]/.test(path)) continue;
    if (path.split('/').some((s) => s === '' || s === '.' || s === '..')) continue;
    entries.push([path, text]);
  }
  entries.sort((a, b) => compareText(a[0], b[0]));
  return new Map(entries);
}
