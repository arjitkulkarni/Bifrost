import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gitEnv } from '../src/providers/source/git';
import type { RepoRef } from '../src/providers/types';

/**
 * Real git repositories in a temporary folder, for tests of everything that runs git. They do not
 * depend on the git settings of the machine, and every commit has a fixed author and date.
 */

const temporary: string[] = [];

/** An empty temporary folder; `removeTempFolders` deletes it. */
export async function tempFolder(): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'bifrost-test-')));
  temporary.push(path);
  return path;
}

export async function removeTempFolders(): Promise<void> {
  const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };
  await Promise.all(temporary.splice(0).map((path) => rm(path, options)));
}

export function git(cwd: string, args: string[], input?: string, date?: string): Promise<string> {
  const identity = date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {};
  const env = {
    ...gitEnv(),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(cwd, '.git', 'no-global-config'),
    GIT_AUTHOR_NAME: 'Ada Author',
    GIT_AUTHOR_EMAIL: 'ada@example.test',
    GIT_COMMITTER_NAME: 'Ada Author',
    GIT_COMMITTER_EMAIL: 'ada@example.test',
    ...identity,
  };
  return new Promise((resolve, reject) => {
    const options = { cwd, env, maxBuffer: 64 * 1024 * 1024, windowsHide: true };
    const child = execFile('git', args, options, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args.join(' ')}: ${stderr || error.message}`));
      else resolve(stdout.trim());
    });
    if (input !== undefined) child.stdin?.end(input);
  });
}

export class TempGitRepository {
  private minutes = 0;

  private constructor(readonly path: string) {}

  static async create(path?: string, branch = 'main'): Promise<TempGitRepository> {
    const folder = path ?? (await tempFolder());
    await mkdir(folder, { recursive: true });
    await git(folder, ['init', '--quiet', `--initial-branch=${branch}`]);
    return new TempGitRepository(folder);
  }

  git(...args: string[]): Promise<string> {
    return git(this.path, args);
  }

  /** Writes the files (null deletes one) and commits. Every commit is a minute newer. */
  async commit(
    message: string,
    files: Record<string, string | Buffer | null> = {},
  ): Promise<string> {
    for (const [path, content] of Object.entries(files)) {
      const target = join(this.path, path);
      if (content === null) {
        await rm(target);
        continue;
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    }
    const date = new Date(Date.UTC(2026, 0, 1, 12, this.minutes++)).toISOString();
    await this.git('add', '--all');
    await git(this.path, ['commit', '--quiet', '--allow-empty', '-m', message], undefined, date);
    return this.git('rev-parse', 'HEAD');
  }

  ref(overrides: Partial<RepoRef> = {}): RepoRef {
    return {
      provider: 'local',
      repoKey: 'acme/demo',
      fullName: 'acme/demo',
      owner: 'acme',
      name: 'demo',
      defaultBranch: 'main',
      localPath: this.path,
      token: null,
      ...overrides,
    };
  }
}
