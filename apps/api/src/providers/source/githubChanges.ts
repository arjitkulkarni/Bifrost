/** Turns what GitHub reports about a comparison or a file tree into a list of changed files. */
import type { FileChange } from '@bifrost/engine';
import { compareByPath } from './snapshotFilter';

export interface CompareFile {
  filename: string;
  status: string;
  previous_filename?: string;
  additions?: number;
  deletions?: number;
}

export interface RawTreeEntry {
  path?: string;
  mode?: string;
  type?: string;
  sha?: string;
}

/** Path → content id and mode of every file and link, submodules included. */
export type TreeFiles = Map<string, string>;

export function mapStatus(file: CompareFile): FileChange['status'] | null {
  switch (file.status) {
    case 'added':
    case 'copied':
      return 'added';
    case 'removed':
      return 'removed';
    case 'renamed':
      return 'renamed';
    case 'modified':
    case 'changed':
      return 'modified';
    default:
      return null; // 'unchanged'
  }
}

export function toTreeFiles(tree: RawTreeEntry[]): TreeFiles {
  const files: TreeFiles = new Map();
  for (const { path, mode, type, sha } of tree) {
    if (path && sha && type !== 'tree') files.set(path, `${sha} ${mode ?? ''}`);
  }
  return files;
}

/**
 * Compares two complete trees. A file that moved without a change is recognised by its content; one
 * that was edited as well appears as removed and added, which the analysis treats the same way.
 * Line counts are only known for the files that GitHub listed.
 */
export function diffTrees(
  repoKey: string,
  base: TreeFiles,
  head: TreeFiles,
  listed: CompareFile[],
): FileChange[] {
  const counts = new Map(listed.map((file) => [file.filename, file]));
  const countsOf = (path: string) => {
    const file = counts.get(path);
    return file ? { additions: file.additions ?? 0, deletions: file.deletions ?? 0 } : {};
  };
  const removedByContent = new Map<string, string[]>();
  for (const [path, content] of base) {
    if (head.has(path)) continue;
    const paths = removedByContent.get(content);
    if (paths) paths.push(path);
    else removedByContent.set(content, [path]);
  }
  const changes: FileChange[] = [];
  for (const [path, content] of head) {
    const before = base.get(path);
    if (before === content) continue;
    if (before !== undefined) {
      changes.push({ repoKey, path, status: 'modified', ...countsOf(path) });
      continue;
    }
    const previousPath = removedByContent.get(content)?.shift();
    if (previousPath === undefined) {
      changes.push({ repoKey, path, status: 'added', ...countsOf(path) });
    } else {
      changes.push({ repoKey, path, status: 'renamed', previousPath, additions: 0, deletions: 0 });
    }
  }
  for (const paths of removedByContent.values()) {
    for (const path of paths) changes.push({ repoKey, path, status: 'removed', ...countsOf(path) });
  }
  return changes.sort(compareByPath);
}
