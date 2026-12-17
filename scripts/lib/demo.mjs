import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The example repositories as real git repositories, built from examples/.
 *
 * Commits are written straight to git, through an index of their own. The working copy and HEAD
 * of a repository are never touched after it was created, so this can add a commit while the API
 * is reading the same repository.
 */

const EXAMPLES = fileURLToPath(new URL('../../examples', import.meta.url));
const scenario = (name) => path.join(EXAMPLES, 'scenarios', name);
const CODE = ['src', 'tests'];

export const DEMO_REPOSITORIES = [
  {
    fullName: 'acme/customer-api',
    source: path.join(EXAMPLES, 'demo-api'),
    branches: [
      {
        name: 'member-since',
        title: 'Add memberSince to user responses',
        files: scenario('member-since'),
        folders: CODE,
      },
      {
        name: 'rename-full-name',
        title: 'Rename name to fullName in user responses',
        files: scenario('rename-fullname/breaking'),
        folders: [...CODE, 'migrations'],
        fix: {
          title: 'Keep name as a deprecated alias',
          files: scenario('rename-fullname/fix'),
        },
      },
    ],
  },
  {
    fullName: 'acme/customer-web',
    source: path.join(EXAMPLES, 'demo-web'),
    branches: [
      {
        name: 'phone-number',
        title: 'Show the phone number on the user card',
        files: scenario('phone-number'),
        folders: CODE,
      },
    ],
  },
];

/** Settings of the person who runs this (signing, hooks, line endings) must not get in the way. */
const SETTINGS = [
  'user.name=Acme Demo',
  'user.email=demo@example.com',
  'commit.gpgsign=false',
  'core.autocrlf=false',
  'core.safecrlf=false',
  'core.hooksPath=.git/no-hooks',
].flatMap((setting) => ['-c', setting]);

function git(cwd, args, env = {}) {
  return execFileSync('git', [...SETTINGS, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** Puts files on a branch as one commit on top of `parent`, and moves only that branch. */
function commit(repository, { branch, parent, files, folders, title }) {
  const index = path.join(repository, '.git', `demo-index-${process.pid}`);
  const run = (...args) =>
    git(files, ['--git-dir', path.join(repository, '.git'), '--work-tree', files, ...args], {
      GIT_INDEX_FILE: index,
    });
  try {
    if (parent) run('read-tree', parent);
    // Without removals: a scenario only holds the files it changes.
    run('add', '--ignore-removal', '--', ...folders);
    const commitId = run(
      'commit-tree',
      run('write-tree'),
      ...(parent ? ['-p', parent] : []),
      '-m',
      title,
    );
    run('update-ref', `refs/heads/${branch}`, commitId);
    return commitId;
  } finally {
    rmSync(index, { force: true });
  }
}

/** Shows that a folder is ours, so that replacing it can never delete somebody's work. */
const MARKER = '.bifrost-demo';

/**
 * Creates the repositories below `root`. Existing ones are kept unless `force` is set.
 * @returns {Array<{ fullName: string, localPath: string, created: boolean }>}
 */
export function createDemoRepositories(root, { force = false } = {}) {
  const marker = path.join(root, MARKER);
  if (force && existsSync(marker)) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  else if (force && existsSync(root))
    throw new Error(`${root} was not created by this script, so it will not be replaced.`);
  mkdirSync(root, { recursive: true });
  writeFileSync(marker, 'Created by scripts/demo-setup.mjs, which may replace this folder.\n');

  return DEMO_REPOSITORIES.map(({ fullName, source, branches }) => {
    const localPath = path.join(root, ...fullName.split('/'));
    if (existsSync(path.join(localPath, '.git'))) return { fullName, localPath, created: false };
    mkdirSync(localPath, { recursive: true });
    git(localPath, ['init', '--quiet', '--initial-branch', 'main']);
    const parent = commit(localPath, {
      branch: 'main',
      parent: null,
      files: source,
      folders: ['.'],
      title: 'Initial version',
    });
    git(localPath, ['reset', '--quiet', '--hard', 'main']);
    for (const { name, ...change } of branches)
      commit(localPath, { ...change, branch: name, parent });
    return { fullName, localPath, created: true };
  });
}

/**
 * Pushes the compatible version onto the branch of the breaking rename, as its author would.
 * @returns {string | null} the new commit, or null when the branch already has it
 */
export function applyDemoFix(root) {
  const [api] = DEMO_REPOSITORIES;
  const { name, folders, fix } = api.branches.find((branch) => branch.fix);
  const repository = path.join(root, ...api.fullName.split('/'));
  if (!existsSync(path.join(repository, '.git')))
    throw new Error(
      `There is no example repository in ${repository}. Run "npm run demo:setup" first.`,
    );
  if (git(repository, ['log', '-1', '--format=%s', name]) === fix.title) return null;
  return commit(repository, {
    ...fix,
    branch: name,
    folders,
    parent: git(repository, ['rev-parse', name]),
  });
}
