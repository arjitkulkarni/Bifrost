/**
 * Looks at a folder before it is connected as a repository.
 *
 * The answers are for the person who typed the path, so every case in which the folder cannot be
 * used has its own explanation.
 */
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { badRequest, unprocessable } from '../../lib/errors';
import { GitCommandError, gitEnv, runGit } from './git';

export interface LocalRepositoryInfo {
  /** The real path of the folder, so that one folder always has one spelling. */
  path: string;
  /** The branch that HEAD points to. */
  defaultBranch: string;
}

export async function inspectLocalRepository(input: string): Promise<LocalRepositoryInfo> {
  // Opening \\server\share would make this machine sign in to a server that the path names.
  if (!isAbsolute(input) || /^[\\/]{2}/.test(input) || /[\u0000-\u001f]/.test(input)) {
    throw badRequest('Give the absolute path of a folder on the machine that runs the API');
  }
  const path = await realpath(resolve(input)).catch(() => null);
  const info = path ? await stat(path).catch(() => null) : null;
  if (!path || !info?.isDirectory()) {
    throw unprocessable(`There is no folder ${input} on the machine that runs the API`);
  }
  await assertRepositoryRoot(path);
  return { path, defaultBranch: await checkedOutBranch(path) };
}

const text = (out: Buffer) => out.toString('utf8');

async function assertRepositoryRoot(path: string): Promise<void> {
  const question = ['rev-parse', '--is-bare-repository', '--is-inside-git-dir', '--show-prefix'];
  let answer: string;
  try {
    answer = text(await runGit(path, question, { env: gitEnv() }));
  } catch (err) {
    const stderr = err instanceof GitCommandError ? err.stderr : '';
    if (/not a git repository/i.test(stderr)) {
      throw unprocessable(`${path} is not a git repository. Run "git init" and commit first.`);
    }
    throw unprocessable(
      `${path} cannot be used: ${err instanceof Error ? err.message : 'git failed'}`,
    );
  }
  const [bare, insideGitDir, prefix] = answer.split('\n');
  if (insideGitDir === 'true' && bare !== 'true') {
    throw unprocessable(
      `${path} belongs to the inside of a repository. Give the folder around it.`,
    );
  }
  if (prefix) {
    // Git would answer for the repository around the folder, with all of its other files.
    throw unprocessable(
      `${path} is a folder inside another repository. Give the root of that repository, or make the folder a repository of its own with "git init".`,
    );
  }
}

async function checkedOutBranch(path: string): Promise<string> {
  const find = (args: string[]) =>
    runGit(path, args, { env: gitEnv() }).then(
      (out) => text(out).trim(),
      () => null,
    );
  const head = await find(['symbolic-ref', '--quiet', 'HEAD']);
  if (!head?.startsWith('refs/heads/')) {
    throw unprocessable(`No branch is checked out in ${path}. Check out the default branch first.`);
  }
  if (!(await find(['rev-parse', '--verify', '--quiet', `${head}^{commit}`]))) {
    throw unprocessable(`The repository in ${path} has no commits yet`);
  }
  return head.slice('refs/heads/'.length);
}
