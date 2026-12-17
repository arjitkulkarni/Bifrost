import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { logger } from '../../lib/logger';
import { GitCommandError, gitEnv, repositoryEnv, runGit } from '../source/git';

/**
 * Folders of the local runner. Each run has one below the folder for temporary files:
 *
 *   <root>/<run id>/run.json, request.json, results.json, program.log
 *   <root>/<run id>/workspace/      the checkout, and private folders for home and temporary files
 *
 * The state is kept in files and not in memory, because the process that asks for the results can be
 * another one than the process that started the run: development servers restart all the time.
 */

export interface RunFolder {
  dir: string;
  request: string;
  results: string;
  log: string;
  workspace: string;
  checkout: string;
}

export interface RunState {
  state: 'preparing' | 'running' | 'failed';
  /** The process that is at work: first the API, then the runner program. */
  pid: number;
  error?: string;
}

/** Checkouts are removed at once. The small rest stays for a while, because jobs can be repeated. */
const KEEP_MS = 2 * 60 * 60_000;
const ATTEMPTS = 15;
const PAUSE_MS = 100;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const codeOf = (err: unknown) => (err as NodeJS.ErrnoException).code ?? '';

/** Windows refuses to touch a file that another program, such as a virus scanner, has open. */
async function patiently<T>(action: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action();
    } catch (err) {
      if (attempt === ATTEMPTS || !['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(err))) throw err;
      await new Promise((done) => setTimeout(done, PAUSE_MS));
    }
  }
}

/** Does not follow links: what the checkout borrows from the working copy stays where it is. */
export const remove = (path: string): Promise<void> =>
  rm(path, { recursive: true, force: true, maxRetries: ATTEMPTS, retryDelay: PAUSE_MS });

export async function defaultRoot(): Promise<string> {
  // The real path, because tools compare paths and Windows may give a shortened one here.
  const root = join(await realpath(tmpdir()), 'bifrost-runner');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const info = await lstat(root);
  // On Linux everybody may create folders there, also one of this name to get at what we write.
  const isOurs = !process.getuid || (info.uid === process.getuid() && (info.mode & 0o077) === 0);
  if (!info.isDirectory() || !isOurs) {
    throw new Error(`${root} belongs to somebody else. Remove it and start the checks again.`);
  }
  return root;
}

export function folderOf(root: string, runId: string): RunFolder {
  if (!/^[\w-]{1,100}$/.test(runId)) throw new Error('This is not the id of a validation run.');
  const dir = join(root, runId);
  const workspace = join(dir, 'workspace');
  return {
    dir,
    request: join(dir, 'request.json'),
    results: join(dir, 'results.json'),
    log: join(dir, 'program.log'),
    workspace,
    checkout: join(workspace, 'checkout'),
  };
}

// ── State ──────────────────────────────────────────────────────────────

/** Null when there is no such run, or no usable record of it. */
export async function readState({ dir }: Pick<RunFolder, 'dir'>): Promise<RunState | null> {
  try {
    return JSON.parse(await patiently(() => readFile(join(dir, 'run.json'), 'utf8'))) as RunState;
  } catch (err) {
    if (err instanceof SyntaxError || ['ENOENT', 'ENOTDIR'].includes(codeOf(err))) return null;
    throw err;
  }
}

/** Puts a complete file in the place of the old one, so nobody reads half a state. */
export async function writeState({ dir }: Pick<RunFolder, 'dir'>, state: RunState): Promise<void> {
  const draft = join(dir, `run.${randomUUID()}.tmp`);
  await writeFile(draft, JSON.stringify(state));
  await patiently(() => rename(draft, join(dir, 'run.json')));
}

/** A process that we may not signal is not ours: its number has been given to somebody else. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export const isBusy = (state: RunState): boolean => state.state !== 'failed' && isAlive(state.pid);

/**
 * Takes a run for this process. False when it was taken before: jobs can be repeated, and the checks
 * must not run twice. Only a run whose preparation was cut off is started again.
 */
export async function claim(folder: RunFolder): Promise<boolean> {
  const before = await readState(folder);
  if (before && (before.state !== 'preparing' || isBusy(before))) return false;
  await remove(folder.dir);
  const draft = `${folder.dir}.${randomUUID()}`;
  await mkdir(draft, { recursive: true, mode: 0o700 });
  await writeState({ dir: draft }, { state: 'preparing', pid: process.pid });
  try {
    // One step, which only one can do, and nobody ever sees a run without a state.
    await patiently(() => rename(draft, folder.dir));
    return true;
  } catch (err) {
    await remove(draft);
    if (await readState(folder)) return false;
    throw err;
  }
}

/** Keeps what is needed to answer once more. Everything else was only of use while the checks ran. */
export async function tidy({ dir }: Pick<RunFolder, 'dir'>): Promise<void> {
  const kept = ['run.json', 'request.json', 'results.json', 'program.log'];
  for (const name of await readdir(dir)) {
    if (!kept.includes(name)) await remove(join(dir, name));
  }
}

/** Removes what is left of runs whose processes were ended from outside, and the state of old ones. */
export async function sweep(root: string): Promise<void> {
  for (const name of await readdir(root)) {
    const dir = join(root, name);
    try {
      const state = await readState({ dir });
      if (state && isBusy(state)) continue;
      const { mtimeMs } = await lstat(state ? join(dir, 'run.json') : dir);
      if (Date.now() - mtimeMs > KEEP_MS) await remove(dir);
      else if (state) await tidy({ dir });
    } catch (err) {
      logger.warn({ err, name }, 'the folder of a local run could not be removed');
    }
  }
}

// ── Content ────────────────────────────────────────────────────────────

/**
 * Creates the files of exactly one commit and returns the paths of its package.json files.
 *
 * The new repository borrows the objects of the original, so nothing is copied but the files. It is
 * not a clone, and no configuration is read: hooks and filter programs that are set up in the
 * original or for the user do not run, and no address or login of a remote gets here.
 */
export async function checkOut(
  repository: string,
  sha: string,
  { workspace, checkout }: RunFolder,
): Promise<string[]> {
  if (!FULL_SHA.test(sha)) throw new Error('The commit is not given by its full id.');
  const git = async (args: string[], env: NodeJS.ProcessEnv): Promise<string[]> => {
    try {
      // Always started in our own folder: Windows prefers a git.exe that lies in the current one.
      const output = await runGit(workspace, args, { env });
      return output.toString('utf8').split('\0').filter(Boolean);
    } catch (err) {
      const answer = err instanceof GitCommandError ? err.stderr.trim().split('\n')[0] : '';
      const reason = answer || (err instanceof Error ? err.message : String(err));
      throw new Error(`The commit ${sha.slice(0, 12)} could not be checked out: ${reason}`);
    }
  };
  const [objects = ''] = await git(
    ['-C', repository, 'rev-parse', '--path-format=absolute', '--git-path', 'objects'],
    repositoryEnv(repository),
  );
  const env = { ...gitEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const format = sha.length === 64 ? ['--object-format=sha256'] : [];
  await git(['init', '--quiet', '--template=', ...format, checkout], env);
  const info = join(checkout, '.git/objects/info');
  await mkdir(info, { recursive: true });
  await writeFile(join(info, 'alternates'), `${objects.trim()}\n`);
  // Line endings as they are in the commit and as they would be on GitHub, not those of Windows.
  const here = ['-C', checkout, '-c', 'core.longpaths=true', '-c', 'core.eol=lf'];
  await git([...here, 'checkout', '--quiet', '--detach', sha], env);
  // Git leaves out what a partial clone has not downloaded, and calls that a success.
  const [missing] = await git([...here, 'ls-files', '--deleted', '-z'], env);
  if (missing) {
    throw new Error(
      `The clone does not have all files of this commit, for example ${missing}. Check out the branch in the working copy once, so that git downloads them.`,
    );
  }
  return git([...here, 'ls-files', '-z', ':(glob)**/package.json'], env);
}

const PASSED_ON = new Set(
  'PATHEXT SYSTEMROOT SYSTEMDRIVE WINDIR COMSPEC PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE OS LANG LANGUAGE LC_ALL LC_CTYPE TZ'.split(
    ' ',
  ),
);

/**
 * Environment of the runner program. The home folder is an empty one, so that a check does not use
 * a login that happens to be on this machine, and leaves no files there. That protects from
 * accidents and not from hostile code, which can find the real folder.
 */
export async function prepareEnvironment({ workspace }: RunFolder): Promise<NodeJS.ProcessEnv> {
  const home = join(workspace, 'home');
  const temporary = join(workspace, 'tmp');
  const folders: NodeJS.ProcessEnv =
    process.platform === 'win32'
      ? {
          USERPROFILE: home,
          APPDATA: join(home, 'AppData', 'Roaming'),
          LOCALAPPDATA: join(home, 'AppData', 'Local'),
          TEMP: temporary,
          TMP: temporary,
        }
      : { TMPDIR: temporary };
  const env = { ...folders, HOME: home };
  for (const dir of Object.values(env)) await mkdir(dir!, { recursive: true });
  // The API is often started by npm, which puts the tools of this project in front of the path. A
  // check must not succeed with a tool that its repository does not have.
  const path = (process.env.PATH ?? '')
    .split(delimiter)
    .filter((dir) => !dir.split(/[\\/]/).includes('node_modules'));
  const system = Object.entries(process.env).filter(([name]) => PASSED_ON.has(name.toUpperCase()));
  return { ...Object.fromEntries(system), PATH: path.join(delimiter), ...env };
}
