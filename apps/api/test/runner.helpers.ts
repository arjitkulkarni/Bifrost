import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { RunnerRequest, RunnerResults } from '@bifrost/shared';

/** Helpers for the runner tests: real git repositories and real processes in temporary folders. */

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const PROGRAM = join(ROOT, 'runner/bifrost-runner.mjs');

export type RequestedCheck = RunnerRequest['checks'][number];
export type CheckResult = RunnerResults['checks'][number];
/** The program adds whether it got to its end. The API does not need it. */
export type ProgramResults = RunnerResults & { complete: boolean };

/** What the tests use of the program, which is plain JavaScript without type information. */
interface Program {
  parseRequest(text: string): RunnerRequest;
  splitCommand(command: string): string[];
  resolveProgram(
    command: string[],
    where: { cwd: string; env: Record<string, string> },
  ): { file: string; args: string[] };
  childEnvironment(source: NodeJS.ProcessEnv, extra?: string[]): Record<string, string>;
  plainText(text: string): string;
  createCleaner(where: { cwd: string; env: Record<string, string> }): {
    paths(text: string): string;
    secrets(text: string): string;
  };
  excerptOf(text: string, clean: { secrets(text: string): string }, keep?: 'start' | 'end'): string;
  readTestOutput(text: string): NonNullable<CheckResult['tests']> | null;
  readTypeErrors(text: string): Array<{ place: string | null; message: string }>;
}

export const loadProgram = async (): Promise<Program> =>
  (await import(pathToFileURL(PROGRAM).href)) as Program;

/** What `cleanUp` removes, which every file calls after its tests. */
const folders: string[] = [];
/** After a failed test one of these could still be at work. */
const programs: ChildProcess[] = [];
export function temporaryFolder(name = 'bifrost-test'): string {
  const folder = mkdtempSync(join(tmpdir(), `${name}-`));
  folders.push(folder);
  return folder;
}
export async function cleanUp(): Promise<void> {
  for (const program of programs.splice(0)) {
    if (program.exitCode === null && program.signalCode === null) program.kill('SIGKILL');
  }
  // Windows keeps a folder while a virus scanner looks at it. rmSync ignores maxRetries in that case.
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

export function git(cwd: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
  const options = ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'gc.auto=0'];
  const command = [...identity, ...options, ...args];
  return execFileSync('git', command, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

export function writeFiles(folder: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    const file = join(folder, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

export interface TestRepository {
  dir: string;
  sha: string;
}

/** A git repository with one commit. */
export function createRepository(files: Record<string, string>, dir?: string): TestRepository {
  const folder = dir ?? join(temporaryFolder(), 'checkout');
  mkdirSync(folder, { recursive: true });
  git(folder, 'init', '--quiet', '--initial-branch=main');
  return { dir: folder, sha: commit(folder, files) };
}

export function commit(folder: string, files: Record<string, string>): string {
  writeFiles(folder, files);
  git(folder, 'add', '--all');
  git(folder, 'commit', '--quiet', '--allow-empty', '--message=state');
  return git(folder, 'rev-parse', 'HEAD');
}

export function requestFor(sha: string, checks: Array<Partial<RequestedCheck>>): RunnerRequest {
  return {
    protocolVersion: 1,
    runId: 'run-1',
    repoKey: 'acme/customer-api',
    headSha: sha,
    checks: checks.map((check, index) => ({
      checkId: `check-${index + 1}`,
      kind: 'build',
      required: true,
      ...check,
    })),
  };
}

export interface ProgramRun {
  child: ChildProcess;
  resultsFile: string;
  /** Results as they are in the file right now, or null when there is none yet. */
  read(): ProgramResults | null;
  finished: Promise<{ exitCode: number | null; output: string }>;
}

/** Starts the program the way both runners do: with a file for the request and one for the results. */
export function startProgram(
  repository: TestRepository,
  request: unknown,
  env: NodeJS.ProcessEnv = {},
): ProgramRun {
  const folder = temporaryFolder();
  const requestFile = join(folder, 'request.json');
  const resultsFile = join(folder, 'results.json');
  writeFileSync(requestFile, typeof request === 'string' ? request : JSON.stringify(request));
  const child = spawn(process.execPath, [PROGRAM, requestFile, resultsFile], {
    cwd: repository.dir,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  programs.push(child);
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
  }
  return {
    child,
    resultsFile,
    read: () =>
      existsSync(resultsFile)
        ? (JSON.parse(readFileSync(resultsFile, 'utf8')) as ProgramResults)
        : null,
    finished: new Promise((done) => {
      child.once('close', (exitCode) => done({ exitCode, output }));
    }),
  };
}

/** Runs the checks to their end and returns the result of each of them. */
export async function runProgram(
  repository: TestRepository,
  checks: Array<Partial<RequestedCheck>>,
  env: NodeJS.ProcessEnv = {},
): Promise<{ checks: CheckResult[]; results: ProgramResults; output: string }> {
  const run = startProgram(repository, requestFor(repository.sha, checks), env);
  const { exitCode, output } = await run.finished;
  const results = run.read();
  if (exitCode !== 0 || !results) throw new Error(`The program ended with ${exitCode}: ${output}`);
  return { checks: results.checks, results, output };
}

/**
 * A program that starts a family of processes, each of which adds its process id to a file. Its
 * hardest member is the orphan: it has left the process group and its parent has ended. The parent
 * waits until the orphan is at work, however long that takes on a busy machine.
 */
export const FAMILY = `
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
const [, self, role, file] = process.argv;
appendFileSync(file, role + ' ' + process.pid + '\\n');
const start = (next, detached = false) =>
  spawn(process.execPath, [self, next, file], { stdio: detached ? 'ignore' : 'inherit', detached });
if (role === 'stays') { start('child'); start('parent-of-orphan'); }
if (role === 'leaves') start('parent-of-orphan').once('exit', (code) => process.exit(code));
if (role === 'parent-of-orphan') {
  start('orphan', true).unref();
  setInterval(() => /^orphan /m.test(readFileSync(file, 'utf8')) && process.exit(0), 50);
}
setTimeout(() => process.exit(1), 180_000);
`;

export function familyMembers(file: string): Map<string, number> {
  const lines = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
  return new Map(
    lines.filter(Boolean).map((line) => {
      const [role = '', id = ''] = line.split(' ');
      return [role, Number(id)];
    }),
  );
}

export function isRunning(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitUntil(
  what: string,
  condition: () => boolean,
  timeoutMs = 30_000,
): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`Waited ${timeoutMs} ms in vain until ${what}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}
