/** Readers for the output of the git commands that the local source provider runs. */
import type { FileChange } from '@bifrost/engine';

export interface TreeEntry {
  path: string;
  oid: string;
  size: number;
}

/** Parse `git ls-tree -r -z -l` output into regular-file blobs (symlinks/submodules skipped). */
export function parseLsTree(output: Buffer): TreeEntry[] {
  const entries: TreeEntry[] = [];
  for (const record of output.toString('utf8').split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, oid, size] = record.slice(0, tab).split(/ +/);
    const path = record.slice(tab + 1);
    if (type !== 'blob' || mode === '120000' || !oid || !size || size === '-') continue;
    entries.push({ path, oid, size: Number(size) });
  }
  return entries;
}

/** Parse `git diff --name-status -z -M` output. */
export function parseNameStatus(output: Buffer, repoKey: string): FileChange[] {
  const tokens = output.toString('utf8').split('\0');
  const changes: FileChange[] = [];
  let i = 0;
  while (i < tokens.length) {
    const status = tokens[i];
    if (!status) {
      i++;
      continue;
    }
    const code = status[0];
    if (code === 'R' || code === 'C') {
      const previous = tokens[i + 1];
      const path = tokens[i + 2];
      i += 3;
      if (!previous || !path) continue;
      changes.push(
        code === 'R'
          ? { repoKey, path, status: 'renamed', previousPath: previous }
          : { repoKey, path, status: 'added' },
      );
      continue;
    }
    const path = tokens[i + 1];
    i += 2;
    if (!path) continue;
    if (code === 'A') changes.push({ repoKey, path, status: 'added' });
    else if (code === 'D') changes.push({ repoKey, path, status: 'removed' });
    else if (code === 'M' || code === 'T' || code === 'U') {
      changes.push({ repoKey, path, status: 'modified' });
    }
  }
  return changes;
}

/** Parse `git diff --numstat -z -M` output into path → line counts (binary files count 0). */
export function parseNumstat(
  output: Buffer,
): Map<string, { additions: number; deletions: number }> {
  const result = new Map<string, { additions: number; deletions: number }>();
  const tokens = output.toString('utf8').split('\0');
  let i = 0;
  while (i < tokens.length) {
    const record = tokens[i];
    if (!record) {
      i++;
      continue;
    }
    // A path may contain tabs itself, so only the first two separate the columns.
    const first = record.indexOf('\t');
    const second = record.indexOf('\t', first + 1);
    if (first < 0 || second < 0) {
      i++;
      continue;
    }
    const counts = {
      additions: Number(record.slice(0, first)) || 0,
      deletions: Number(record.slice(first + 1, second)) || 0,
    };
    const path = record.slice(second + 1);
    if (path === '') {
      // Rename/copy: "<a>\t<d>\t\0<old>\0<new>\0"
      const next = tokens[i + 2];
      if (next) result.set(next, counts);
      i += 3;
    } else {
      result.set(path, counts);
      i += 1;
    }
  }
  return result;
}
