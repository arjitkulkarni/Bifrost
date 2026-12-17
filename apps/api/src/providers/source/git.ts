/**
 * Safe git invocation for the development-only local providers (source + runner).
 *
 * Why this module exists: local repositories are addressed by refs and paths that arrive from
 * API input. Git is always started with `execFile`/`spawn` (never a shell), arguments are
 * validated so a value can never be read as an option (leading "-") or smuggle control
 * characters, and repository-controlled configuration that could execute programs during
 * read-only operations (external diff drivers, textconv, fsmonitor) is disabled per call.
 *
 * `CatFileBatch` keeps one `git cat-file --batch` process per snapshot and pipelines blob
 * reads through it, which is orders of magnitude faster than one process per file.
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { dirname } from 'node:path';
import { badRequest } from '../../lib/errors';

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
/** Disable repository-configurable helpers that could start programs during read operations. */
const HARDENING = ['-c', 'core.fsmonitor=false', '-c', 'diff.external=', '-c', 'core.pager=cat'];

/**
 * Git sets these for the programs it starts, such as hooks. Inherited, they would make every command
 * here work on that repository instead of the folder it is started in.
 */
const LOCATION_VARIABLES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
];

/**
 * Environment for git child processes: no prompts, no optional locks, no downloads of objects that a
 * partial clone left out, every commit as it was made, without local replacements, and messages in
 * English whatever the language of the machine is.
 */
export function gitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    LC_ALL: 'C',
  };
  for (const name of LOCATION_VARIABLES) delete env[name];
  return env;
}

/**
 * Environment for commands in the repository whose root is `dir`. Git also looks for a repository in
 * the parent folders: if this one were gone, the answers would come from whatever surrounds it.
 */
export function repositoryEnv(dir: string): NodeJS.ProcessEnv {
  return { ...gitEnv(), GIT_CEILING_DIRECTORIES: dirname(dir) };
}

/**
 * Reject refs that could be parsed as options, ranges, `ref:path` expressions or revision
 * operators. Git allows none of these characters in the name of a branch or tag.
 */
export function assertSafeRef(ref: string): string {
  if (
    typeof ref !== 'string' ||
    ref.length === 0 ||
    ref.length > 255 ||
    ref.startsWith('-') ||
    CONTROL_CHARS.test(ref) ||
    ref.includes('..') ||
    ref.includes('@{') ||
    /[\s:\\~^?*[]/.test(ref)
  ) {
    throw badRequest('Invalid git ref');
  }
  return ref;
}

/** Reject repository paths that are absolute, escape the tree, or look like options. */
export function assertSafeRepoPath(path: string): string {
  if (
    typeof path !== 'string' ||
    path.length === 0 ||
    path.length > 4096 ||
    path.startsWith('-') ||
    path.startsWith('/') ||
    /^[a-zA-Z]:/.test(path) ||
    path.includes('\\') ||
    CONTROL_CHARS.test(path) ||
    path.split('/').some((segment) => segment === '..')
  ) {
    throw badRequest('Invalid repository path');
  }
  return path;
}

export class GitCommandError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(message);
    this.name = 'GitCommandError';
  }
}

export interface RunGitOptions {
  maxBuffer?: number;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/** Run git with arguments (no shell) in `cwd` and return stdout bytes. */
export function runGit(cwd: string, args: string[], options: RunGitOptions = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...HARDENING, ...args],
      {
        cwd,
        encoding: 'buffer',
        maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
        timeout: options.timeoutMs ?? 120_000,
        windowsHide: true,
        env: options.env ?? gitEnv(),
      },
      (error, stdout, stderr) => {
        if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(new GitCommandError('git is not installed on the server', null, ''));
          return;
        }
        if (error) {
          const stderrText = Buffer.isBuffer(stderr)
            ? stderr.toString('utf8')
            : String(stderr ?? '');
          const firstLine = stderrText.split('\n').find((l) => l.trim()) ?? error.message;
          const code = typeof error.code === 'number' ? error.code : null;
          reject(
            new GitCommandError(
              `git ${args[0] ?? ''} failed: ${firstLine.trim()}`,
              code,
              stderrText,
            ),
          );
          return;
        }
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
      },
    );
  });
}

interface PendingRead {
  oid: string;
  resolve: (data: Buffer | null) => void;
  reject: (err: Error) => void;
}

/** One long-lived `git cat-file --batch` process with pipelined blob reads. */
export class CatFileBatch {
  private readonly child: ChildProcessWithoutNullStreams;
  private buffer: Buffer = Buffer.alloc(0);
  private readonly queue: PendingRead[] = [];
  private failure: Error | null = null;

  constructor(cwd: string, env: NodeJS.ProcessEnv = gitEnv()) {
    this.child = spawn('git', [...HARDENING, 'cat-file', '--batch'], {
      cwd,
      env,
      windowsHide: true,
    });
    this.child.stdout.on('data', (chunk: Buffer) => this.onData(chunk));
    this.child.stderr.resume();
    this.child.on('error', (err) => this.fail(err));
    this.child.on('close', (code) => {
      if (this.queue.length)
        this.fail(new Error(`git cat-file exited with code ${code} before answering`));
    });
    this.child.stdin.on('error', (err) => this.fail(err));
  }

  /** Read one object's content; null when git reports it missing. */
  read(oid: string): Promise<Buffer | null> {
    if (!/^[0-9a-f]{40,64}$/.test(oid)) return Promise.reject(new Error('invalid object id'));
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.queue.push({ oid, resolve, reject });
      this.child.stdin.write(`${oid}\n`);
    });
  }

  close(): void {
    if (!this.child.stdin.destroyed) this.child.stdin.end();
  }

  private fail(err: Error): void {
    this.failure = err;
    for (const pending of this.queue.splice(0)) pending.reject(err);
  }

  private onData(chunk: Buffer): void {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (this.queue.length) {
      const newline = this.buffer.indexOf(0x0a);
      if (newline < 0) return;
      const header = this.buffer.subarray(0, newline).toString('utf8');
      const current = this.queue[0]!;
      if (header.endsWith(' missing') || header.endsWith(' ambiguous')) {
        this.buffer = this.buffer.subarray(newline + 1);
        this.queue.shift();
        current.resolve(null);
        continue;
      }
      const size = Number(header.split(' ')[2]);
      if (!Number.isFinite(size)) {
        this.fail(new Error(`unexpected git cat-file header: ${header.slice(0, 80)}`));
        return;
      }
      const end = newline + 1 + size;
      if (this.buffer.length < end + 1) return; // wait for the rest (content + trailing LF)
      const content = Buffer.from(this.buffer.subarray(newline + 1, end));
      this.buffer = this.buffer.subarray(end + 1);
      this.queue.shift();
      current.resolve(content);
    }
  }
}
