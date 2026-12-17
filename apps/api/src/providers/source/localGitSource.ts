/**
 * Source provider for local git repositories — a development convenience so the whole
 * pipeline can be demonstrated against a repository on disk without GitHub.
 *
 * It is disabled unless ALLOW_LOCAL_REPOS is set (and env.ts refuses that flag in production),
 * because it reads arbitrary paths of the API host. All git calls go through `git.ts`
 * (execFile, validated refs/paths, no shell, helpers that could run programs disabled).
 *
 * The snapshot uses exactly the same filters and limits as the GitHub tarball provider, so a
 * commit analysed locally and on GitHub produces the same engine input.
 */
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { FileChange, RepoSnapshot } from '@bifrost/engine';
import { getConfig } from '../../config/env';
import { badRequest, forbidden, unprocessable } from '../../lib/errors';
import type { BranchInfo, RepoRef, SnapshotOptions, SourceProvider } from '../types';
import {
  CatFileBatch,
  GitCommandError,
  assertSafeRef,
  assertSafeRepoPath,
  repositoryEnv,
  runGit,
} from './git';
import { parseLsTree, parseNameStatus, parseNumstat, type TreeEntry } from './gitOutput';
import { mapLimited } from './mapLimited';
import {
  MAX_CHANGED_FILES,
  MAX_SINGLE_FILE_BYTES,
  SnapshotBuilder,
  compareByPath,
  fileTooLarge,
  isSnapshotCandidate,
  resolveLimits,
  snapshotOrder,
  tooManyChangedFiles,
} from './snapshotFilter';

const READ_WINDOW = 64;
/** The newest branches are offered for an analysis. Any other branch can still be named by hand. */
const MAX_BRANCHES = 200;
/** Counting commits takes one process per branch. */
const PARALLEL_COUNTS = 8;

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const short = (sha: string) => sha.slice(0, 12);
const reasonOf = (err: unknown) => (err instanceof Error ? err.message : 'git failed');

/** A repository folder that was checked and the git commands in it. */
interface OpenRepository {
  dir: string;
  /** Fails with the error of git, for callers that tell its reasons apart. */
  run(args: string[]): Promise<Buffer>;
  /** Fails with an explanation for people. */
  read(args: string[]): Promise<Buffer>;
  /** Object id of a revision, or null when there is none. Other failures are thrown. */
  find(revision: string): Promise<string | null>;
}

export class LocalGitSourceProvider implements SourceProvider {
  readonly kind = 'local' as const;

  private async open(repo: RepoRef): Promise<OpenRepository> {
    if (!getConfig().ALLOW_LOCAL_REPOS) {
      throw forbidden(
        'Local repositories are disabled. Set ALLOW_LOCAL_REPOS=true (development only).',
      );
    }
    const dir = repo.localPath;
    if (!dir || !isAbsolute(dir)) {
      throw badRequest(`Local repository ${repo.fullName} needs an absolute localPath`);
    }
    const info = await stat(dir).catch(() => null);
    if (!info?.isDirectory()) {
      throw unprocessable(`The folder of ${repo.fullName} does not exist: ${dir}`);
    }
    const run = (args: string[]) => runGit(dir, args, { env: repositoryEnv(dir) });
    const unreadable = (err: unknown) =>
      unprocessable(`${repo.fullName} could not be read: ${reasonOf(err)}`);
    return {
      dir,
      run,
      read: (args) =>
        run(args).catch((err: unknown) => {
          throw unreadable(err);
        }),
      async find(revision) {
        try {
          const out = await run(['rev-parse', '--verify', '--quiet', revision]);
          const sha = out.toString('utf8').trim();
          return FULL_SHA.test(sha) ? sha : null;
        } catch (err) {
          if (err instanceof GitCommandError && err.exitCode === 1) return null;
          throw unreadable(err);
        }
      },
    };
  }

  async resolveRef(repo: RepoRef, ref: string): Promise<string> {
    const git = await this.open(repo);
    assertSafeRef(ref);
    // Git prefers a tag to a branch of the same name, but people mean the branch. A full commit id
    // is taken as it is, because someone could name a branch like one.
    const names = FULL_SHA.test(ref) ? [ref] : [`refs/heads/${ref}`, ref];
    for (const name of names) {
      const sha = await git.find(`${name}^{commit}`);
      if (sha) return sha;
    }
    throw unprocessable(`${repo.fullName} has no branch, tag or commit "${ref}"`);
  }

  async mergeBase(repo: RepoRef, baseSha: string, headSha: string): Promise<string> {
    const git = await this.open(repo);
    assertSafeRef(baseSha);
    assertSafeRef(headSha);
    try {
      const out = await git.run(['merge-base', baseSha, headSha]);
      return out.toString('utf8').trim();
    } catch (err) {
      const pair = `${short(baseSha)} and ${short(headSha)} in ${repo.fullName}`;
      // Exit code 1 without a message means that no common ancestor was found.
      if (!(err instanceof GitCommandError) || err.exitCode !== 1) {
        throw unprocessable(`Cannot compare ${pair}: ${reasonOf(err)}`);
      }
      const shallow = await git.run(['rev-parse', '--is-shallow-repository']).catch(() => null);
      throw unprocessable(
        shallow?.toString('utf8').trim() === 'true'
          ? `The clone does not contain the common history of ${pair}. Run "git fetch --unshallow" in it.`
          : `${pair} have no common history, so there is nothing to compare`,
      );
    }
  }

  async listBranches(repo: RepoRef): Promise<BranchInfo[]> {
    const git = await this.open(repo);
    const base = await this.resolveRef(repo, repo.defaultBranch);
    // `refname:short` would write "heads/x" for a branch x when there is a tag x as well.
    const format = [
      'refname:lstrip=2',
      'objectname',
      'authorname',
      'committerdate:iso-strict',
      'contents:subject',
    ];
    const out = await git.read([
      'for-each-ref',
      '--sort=-committerdate',
      `--count=${MAX_BRANCHES}`,
      `--format=${format.map((field) => `%(${field})`).join('%00')}`,
      'refs/heads',
    ]);
    const rows = out.toString('utf8').split('\n').filter(Boolean);
    return mapLimited(rows, PARALLEL_COUNTS, async (row) => {
      const [name = '', sha = '', author, committedAt, subject] = row.split('\0');
      // Commits are addressed by id: a branch name is repository content.
      const ahead = await git.read(['rev-list', '--count', `${base}..${sha}`, '--']);
      return {
        name,
        sha,
        subject: subject ?? '',
        author: author || null,
        committedAt: committedAt || null,
        ahead: Number(ahead.toString('utf8').trim()) || 0,
      };
    });
  }

  async getSnapshot(repo: RepoRef, sha: string, options?: SnapshotOptions): Promise<RepoSnapshot> {
    const git = await this.open(repo);
    assertSafeRef(sha);
    const listing = await git
      .run(['ls-tree', '-r', '-z', '-l', '--full-tree', sha])
      .catch((err) => {
        throw unprocessable(`Cannot list ${repo.fullName}@${short(sha)}: ${reasonOf(err)}`);
      });
    const candidates = parseLsTree(listing)
      .filter((e) => isSnapshotCandidate(e.path))
      .sort((a, b) => snapshotOrder(a.path, b.path));

    const builder = new SnapshotBuilder(resolveLimits(options));
    const batch = new CatFileBatch(git.dir, repositoryEnv(git.dir));
    try {
      let i = 0;
      while (i < candidates.length) {
        const window: TreeEntry[] = [];
        while (i < candidates.length && window.length < READ_WINDOW) {
          const candidate = candidates[i++]!;
          if (builder.consider(candidate.path, candidate.size)) window.push(candidate);
        }
        const blobs = await Promise.all(window.map((entry) => batch.read(entry.oid)));
        window.forEach((entry, k) => {
          const blob = blobs[k];
          if (!blob) {
            // Leaving the file out would look like a repository that does not have it.
            throw unprocessable(
              `${repo.fullName} is not a complete clone: the content of ${entry.path} at ${short(sha)} is missing`,
            );
          }
          builder.add(entry.path, blob);
        });
      }
    } finally {
      batch.close();
    }
    return builder.build(repo.repoKey, sha, sha);
  }

  async getChangedFiles(repo: RepoRef, baseSha: string, headSha: string): Promise<FileChange[]> {
    const git = await this.open(repo);
    assertSafeRef(baseSha);
    assertSafeRef(headSha);
    const range = `${baseSha}...${headSha}`;
    const common = ['--no-ext-diff', '--no-textconv', '--no-color', '-z', '-M', range, '--'];
    let nameStatus: Buffer;
    let numstat: Buffer;
    try {
      [nameStatus, numstat] = await Promise.all([
        git.run(['diff', '--name-status', ...common]),
        git.run(['diff', '--numstat', ...common]),
      ]);
    } catch (err) {
      throw unprocessable(
        `Cannot compare ${short(baseSha)} with ${short(headSha)} in ${repo.fullName}: ${reasonOf(err)}`,
      );
    }
    const changes = parseNameStatus(nameStatus, repo.repoKey);
    if (changes.length > MAX_CHANGED_FILES) throw tooManyChangedFiles(repo, changes.length);
    const counts = parseNumstat(numstat);
    return changes
      .map((change) => ({
        ...change,
        ...(counts.get(change.path) ?? { additions: 0, deletions: 0 }),
      }))
      .sort(compareByPath);
  }

  async readFile(repo: RepoRef, ref: string, path: string): Promise<string | null> {
    const git = await this.open(repo);
    assertSafeRepoPath(path);
    const sha = await this.resolveRef(repo, ref);
    const entry = ['ls-tree', '-z', '-l', '--full-tree', sha, '--', path];
    const found = parseLsTree(await git.read(entry)).find((file) => file.path === path);
    if (!found) return null;
    if (found.size > MAX_SINGLE_FILE_BYTES) throw fileTooLarge(path);
    return (await git.read(['cat-file', 'blob', found.oid])).toString('utf8');
  }
}
