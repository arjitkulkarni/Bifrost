import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Shape } from '@bifrost/shared';
import { extractRepoModel, type ExtractOptions } from '../../src/extract';
import type { ConsumerCall, EndpointInfo, FileMap, RepoModel, RepoSnapshot } from '../../src/types';

/** Shared fixtures helpers. Only the tests read from disk; the engine receives plain objects. */

export const snapshot = (files: FileMap, repoKey = 'acme/app'): RepoSnapshot => ({
  repoKey,
  ref: 'main',
  sha: 'a'.repeat(40),
  files,
});

export const extract = (files: FileMap, options?: ExtractOptions, repoKey?: string): RepoModel =>
  extractRepoModel(snapshot(files, repoKey), options);

export function endpoint(model: RepoModel, key: string): EndpointInfo {
  const found = model.endpoints.find((e) => `${e.method} ${e.path}` === key);
  if (!found) {
    const known = model.endpoints.map((e) => `${e.method} ${e.path}`).join(', ') || 'none';
    throw new Error(`No endpoint ${key}; found: ${known}`);
  }
  return found;
}

export function consumer(model: RepoModel, key: string): ConsumerCall {
  const found = model.consumers.find((c) => `${c.method} ${c.path}` === key);
  if (!found) {
    const known = model.consumers.map((c) => `${c.method} ${c.path}`).join(', ') || 'none';
    throw new Error(`No consumer ${key}; found: ${known}`);
  }
  return found;
}

/** Compact, readable form of reads: "items.name @ src/a.ts:12". */
export const readsOf = (call: ConsumerCall): string[] =>
  call.reads.map((r) => `${r.path.join('.')} @ ${r.location.file}:${r.location.line}`);

export const readPaths = (call: ConsumerCall): string[] =>
  [...new Set(call.reads.map((r) => r.path.join('.')))].sort();

/** 1-based line of the first occurrence of `text`, so tests do not hard-code line numbers. */
export function lineOf(source: string, text: string): number {
  const index = source.indexOf(text);
  if (index < 0) throw new Error(`Text not found: ${text}`);
  return source.slice(0, index).split('\n').length;
}

/** Drops locations and type names, keeping only structure. */
export function structure(shape: Shape | undefined): unknown {
  if (!shape) return undefined;
  switch (shape.kind) {
    case 'object':
      return Object.fromEntries(
        Object.entries(shape.properties ?? {}).map(([k, p]) => [
          p.optional ? `${k}?` : k,
          structure(p.shape),
        ]),
      );
    case 'array':
      return [structure(shape.element)];
    case 'union':
      return { anyOf: (shape.options ?? []).map(structure) };
    case 'literal':
      return `=${String(shape.literal)}`;
    default:
      return shape.kind;
  }
}

export const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** Loads an example repository the way a source provider would: text files, no dependencies. */
export function loadExample(name: string): FileMap {
  const root = join(REPO_ROOT, 'examples', name);
  const files: FileMap = {};
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.env'))
        continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (/\.(?:[cm]?[jt]sx?|json|sql|ya?ml)$/.test(entry.name)) {
        files[relative(root, path).split(sep).join('/')] = readFileSync(path, 'utf8').replace(
          /\r\n/g,
          '\n',
        );
      }
    }
  };
  visit(root);
  return files;
}
