/**
 * Source provider backed by the GitHub REST API.
 *
 * Snapshots come from one tarball download per commit instead of thousands of contents
 * calls: a single request is faster, uses one unit of rate limit, and is consistent (every
 * file is from exactly that commit). The archive is read by githubArchive.ts and walked with a
 * small tar reader (see tar.ts for why), then filtered by the same rules as the local
 * provider (snapshotFilter.ts).
 *
 * Changed files come from the compare API with three-dot semantics (`base...head`), which is
 * what GitHub shows on a pull request. That list ends at 300 files, so larger changes are worked
 * out from the two file trees. Tokens are taken from the RepoRef for each call and are never
 * stored on the provider.
 */
import type { Octokit } from '@octokit/rest';
import type { FileChange, RepoSnapshot } from '@bifrost/engine';
import { unprocessable, type AppError } from '../../lib/errors';
import { createOctokit, githubStatusOf, toGitHubError } from '../github/octokit';
import type { RepoRef, SnapshotOptions, SourceProvider } from '../types';
import { withCompleteAnswers } from './completeAnswers';
import {
  ARCHIVE_LIMITS,
  readArchive,
  readBody,
  snapshotFromTar,
  unpackArchive,
  type ArchiveLimits,
} from './githubArchive';
import {
  diffTrees,
  mapStatus,
  toTreeFiles,
  type CompareFile,
  type RawTreeEntry,
  type TreeFiles,
} from './githubChanges';
import {
  MAX_CHANGED_FILES,
  MAX_SINGLE_FILE_BYTES,
  compareByPath,
  fileTooLarge,
  tooManyChangedFiles,
} from './snapshotFilter';

/** A comparison lists at most this many files, all of them on its first page. */
const MAX_COMPARE_FILES = 300;
/** Tarballs of large repositories take longer than an ordinary API call. */
const ARCHIVE_TIMEOUT_MS = 90_000;
const FULL_SHA = /^[0-9a-f]{40}$/;
const short = (sha: string) => sha.slice(0, 12);

export interface GitHubSourceOptions {
  /** Replacement fetch (tests). */
  fetch?: typeof fetch;
  /** Replacement sleep for retry backoff (tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Build the Octokit client for a token (tests may return a pre-configured instance). */
  octokitFactory?: (token: string) => Octokit;
  archiveLimits?: ArchiveLimits;
}

interface Comparison {
  mergeBaseSha: string;
  files: CompareFile[];
}

export class GitHubSourceProvider implements SourceProvider {
  readonly kind = 'github' as const;

  constructor(private readonly options: GitHubSourceOptions = {}) {}

  private client(repo: RepoRef): { octokit: Octokit; token: string } {
    const token = repo.token;
    if (!token) {
      throw unprocessable(
        `No GitHub token is available for ${repo.fullName}. Connect GitHub under Settings → Integrations or set GITHUB_TOKEN on the server.`,
      );
    }
    const octokit =
      this.options.octokitFactory?.(token) ??
      createOctokit({
        token,
        fetch: this.options.fetch,
        sleep: this.options.sleep,
        timeoutMs: ARCHIVE_TIMEOUT_MS,
      });
    return { octokit: withCompleteAnswers(octokit), token };
  }

  async resolveRef(repo: RepoRef, ref: string): Promise<string> {
    const { octokit, token } = this.client(repo);
    const where = { owner: repo.owner, repo: repo.name };
    const read = async (name: string) =>
      (await octokit.rest.repos.getCommit({ ...where, ref: name, per_page: 1 })).data.sha;
    try {
      if (FULL_SHA.test(ref)) return await read(ref);
      // A tag can have the name of a branch, but people mean the branch.
      return await read(`heads/${ref}`).catch((err: unknown) => {
        if (![404, 422].includes(githubStatusOf(err) ?? 0)) throw err;
        return read(ref);
      });
    } catch (err) {
      throw toGitHubError(err, `resolve ${ref} in ${repo.fullName}`, token);
    }
  }

  private async compare(repo: RepoRef, baseSha: string, headSha: string): Promise<Comparison> {
    const { octokit, token } = this.client(repo);
    try {
      const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
        owner: repo.owner,
        repo: repo.name,
        basehead: `${baseSha}...${headSha}`,
        // Pages are pages of commits, which nobody reads here.
        per_page: 1,
      });
      return { mergeBaseSha: data.merge_base_commit.sha, files: data.files ?? [] };
    } catch (err) {
      const pair = `${short(baseSha)} and ${short(headSha)} in ${repo.fullName}`;
      if (githubStatusOf(err) === 404 && /no common ancestor/i.test((err as Error).message)) {
        throw unprocessable(`${pair} have no common history, so there is nothing to compare`);
      }
      const wanted = `both commits ${short(baseSha)} and ${short(headSha)}`;
      throw await this.explain(repo, err, `compare ${pair}`, wanted);
    }
  }

  /**
   * GitHub gives the same answer for a commit it no longer has and for a repository that the token
   * cannot see. What to do about the two is different, so it is asked for the repository as well.
   */
  private async explain(
    repo: RepoRef,
    err: unknown,
    action: string,
    wanted: string,
  ): Promise<AppError> {
    const { octokit, token } = this.client(repo);
    if (githubStatusOf(err) === 404) {
      const isVisible = await octokit.rest.repos.get({ owner: repo.owner, repo: repo.name }).then(
        () => true,
        () => false,
      );
      if (isVisible) {
        return unprocessable(
          `GitHub shows ${repo.fullName}, but not ${wanted}. If a force push has replaced it, analyse the newest commit. Otherwise the token needs read access to the contents of the repository.`,
        );
      }
    }
    return toGitHubError(err, action, token);
  }

  async mergeBase(repo: RepoRef, baseSha: string, headSha: string): Promise<string> {
    return (await this.compare(repo, baseSha, headSha)).mergeBaseSha;
  }

  async getSnapshot(repo: RepoRef, sha: string, options?: SnapshotOptions): Promise<RepoSnapshot> {
    const { octokit } = this.client(repo);
    const limits = this.options.archiveLimits ?? ARCHIVE_LIMITS;
    const what = `${repo.fullName}@${short(sha)}`;
    let archive: Uint8Array;
    try {
      const response = await octokit.rest.repos.downloadTarballArchive({
        owner: repo.owner,
        repo: repo.name,
        ref: sha,
        request: { parseSuccessResponseBody: false },
      });
      const body = response.data as ReadableStream<Uint8Array> | null;
      archive = await readArchive(body, what, limits.maxArchiveBytes);
    } catch (err) {
      const action = `download the archive of ${what}`;
      throw await this.explain(repo, err, action, `the commit ${short(sha)}`);
    }
    const tar = await unpackArchive(archive, what, limits.maxUnpackedBytes);
    return snapshotFromTar(tar, repo.repoKey, sha, options);
  }

  async getChangedFiles(repo: RepoRef, baseSha: string, headSha: string): Promise<FileChange[]> {
    const { mergeBaseSha, files } = await this.compare(repo, baseSha, headSha);
    if (files.length >= MAX_COMPARE_FILES) {
      return this.changesFromTrees(repo, mergeBaseSha, headSha, files);
    }
    const changes = files.flatMap((file): FileChange[] => {
      const status = mapStatus(file);
      if (!status) return [];
      const { filename: path, previous_filename: previousPath } = file;
      return [
        {
          repoKey: repo.repoKey,
          path,
          status,
          ...(status === 'renamed' && previousPath ? { previousPath } : {}),
          additions: file.additions ?? 0,
          deletions: file.deletions ?? 0,
        },
      ];
    });
    return changes.sort(compareByPath);
  }

  /** The complete list for changes that are larger than what a comparison shows. */
  private async changesFromTrees(
    repo: RepoRef,
    baseSha: string,
    headSha: string,
    listed: CompareFile[],
  ): Promise<FileChange[]> {
    const [base, head] = await Promise.all([
      this.readTree(repo, baseSha),
      this.readTree(repo, headSha),
    ]);
    const changes = diffTrees(repo.repoKey, base, head, listed);
    if (changes.length > MAX_CHANGED_FILES) throw tooManyChangedFiles(repo, changes.length);
    return changes;
  }

  private async readTree(repo: RepoRef, sha: string): Promise<TreeFiles> {
    const { octokit, token } = this.client(repo);
    try {
      const { data } = await octokit.rest.git.getTree({
        owner: repo.owner,
        repo: repo.name,
        tree_sha: sha,
        recursive: '1',
      });
      if (data.truncated) {
        throw unprocessable(
          `${repo.fullName} has too many files to work out a change of more than ${MAX_COMPARE_FILES} files. Split it into smaller pull requests.`,
        );
      }
      return toTreeFiles(data.tree as RawTreeEntry[]);
    } catch (err) {
      throw toGitHubError(err, `list the files of ${repo.fullName}@${short(sha)}`, token);
    }
  }

  async readFile(repo: RepoRef, ref: string, path: string): Promise<string | null> {
    const { octokit, token } = this.client(repo);
    const file = { owner: repo.owner, repo: repo.name, path, ref };
    try {
      const { data } = await octokit.rest.repos.getContent(file);
      if (
        Array.isArray(data) ||
        typeof data !== 'object' ||
        data === null ||
        data.type !== 'file'
      ) {
        return null;
      }
      if ('content' in data && data.encoding === 'base64' && (data.content || data.size === 0)) {
        return Buffer.from(data.content, 'base64').toString('utf8');
      }
      if (data.size > MAX_SINGLE_FILE_BYTES) throw fileTooLarge(path);
      // Files over 1 MB come back without inline content: ask for the raw media type. Octokit would
      // return a download that breaks off as an empty file, so the content is read here.
      const raw = await octokit.rest.repos.getContent({
        ...file,
        mediaType: { format: 'raw' },
        request: { parseSuccessResponseBody: false },
      });
      const body = raw.data as unknown as ReadableStream<Uint8Array> | null;
      const bytes = await readBody(body, MAX_SINGLE_FILE_BYTES, () => fileTooLarge(path));
      return bytes.toString('utf8');
    } catch (err) {
      if (githubStatusOf(err) === 404) return null;
      throw toGitHubError(err, `read ${path} at ${ref} in ${repo.fullName}`, token);
    }
  }
}
