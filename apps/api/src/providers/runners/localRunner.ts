import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig } from '../../config/env';
import { PermanentJobError } from '../../jobs/types';
import { logger } from '../../lib/logger';
import { redact } from '../../modules/ai/redact';
import type { RunnerDispatchInput, RunnerPollResult, ValidationRunner } from '../types';
import { localRunnerDisabled } from './availability';
import { findMismatch, linkInstalledPackages } from './localDependencies';
import {
  checkOut,
  claim,
  defaultRoot,
  folderOf,
  isBusy,
  prepareEnvironment,
  readState,
  sweep,
  tidy,
  writeState,
  type RunFolder,
} from './localWorkspace';
import { MAX_RESULTS_BYTES, UnusableResults, parseResults } from './results';

/**
 * Runs checks on the machine of the API, for repositories that are connected by path.
 *
 * This is a separate process and NOT a sandbox: the commands of the repository run with the rights
 * of whoever started the API, and can read and change whatever that person can. It is meant for
 * developers who check their own code. It needs ALLOW_LOCAL_RUNNER, with which the API refuses to
 * start in production.
 *
 * The program that runs the checks is the one that GitHub Actions uses. It works on a temporary
 * checkout of the commit and goes on when the API restarts.
 */

const MAX_REASON = 500;

export class LocalRunner implements ValidationRunner {
  readonly kind = 'local' as const;

  constructor(private readonly options: { root?: string } = {}) {}

  /**
   * Returns as soon as the program runs. What goes wrong before that is kept as well, and `poll`
   * reports it, so that it is shown with every check that could not run.
   */
  async dispatch(input: RunnerDispatchInput): Promise<{ externalRunId: string }> {
    if (!getConfig().ALLOW_LOCAL_RUNNER) {
      throw new PermanentJobError(localRunnerDisabled(input.repo.fullName));
    }
    const root = this.options.root ?? (await defaultRoot());
    const folder = folderOf(root, input.runId);
    if (await claim(folder)) {
      try {
        await prepare(input, folder);
        await launch(folder);
      } catch (err) {
        logger.warn({ err, runId: input.runId }, 'a local run could not be started');
        await writeState(folder, { state: 'failed', pid: process.pid, error: reasonOf(err) });
        await tidy(folder);
      }
      await sweep(root);
    }
    return { externalRunId: input.runId };
  }

  /** An answer without `externalRunId` means that nothing was started, so it can be started again. */
  async poll(
    input: RunnerDispatchInput & { externalRunId?: string | null },
  ): Promise<RunnerPollResult> {
    const reference = { externalRunId: input.runId };
    const failed = (error: string): RunnerPollResult => ({ state: 'failed', error, ...reference });
    const folder = folderOf(this.options.root ?? (await defaultRoot()), input.runId);
    const state = await readState(folder);
    if (!state) {
      const error = 'There is no record of this run. Start the checks again.';
      return { state: 'failed', error };
    }
    if (state.state === 'failed') return failed(state.error ?? 'The checks could not be started.');
    // Asked before the results are read: what ends in between has then written all of them.
    if (isBusy(state)) return { state: 'pending', ...reference };
    if (state.state === 'preparing') {
      const error = 'The API was stopped while it prepared the checks. Start them again.';
      return { state: 'failed', error };
    }
    // Usually done when the program ends, but the process that waited for that may be gone.
    await tidy(folder);
    try {
      const results = await readResults(folder.results);
      if (results === null) {
        return failed(`The runner ended without results. ${await lastWords(folder.log)}`.trim());
      }
      return { state: 'completed', results: parseResults(results, input.request), ...reference };
    } catch (err) {
      if (err instanceof UnusableResults) return failed(err.message);
      throw err;
    }
  }
}

const reasonOf = (err: unknown): string =>
  redact(err instanceof Error ? err.message : String(err)).slice(0, MAX_REASON);

async function prepare({ repo, headSha, request }: RunnerDispatchInput, folder: RunFolder) {
  if (repo.provider !== 'local' || !repo.localPath || !isAbsolute(repo.localPath)) {
    throw new Error(`${repo.fullName} is not connected as a folder of this machine.`);
  }
  const repository = await realpath(repo.localPath).catch(() => {
    throw new Error(`The folder of ${repo.fullName} does not exist any more.`);
  });
  await mkdir(folder.workspace);
  const manifests = await checkOut(repository, headSha, folder);
  const own = await linkInstalledPackages({ repository, checkout: folder.checkout }, manifests);
  // Checks with other packages than the commit asks for would say nothing about the commit.
  const mismatch = await findMismatch(folder.checkout, own);
  if (mismatch) throw new Error(mismatch);
  await writeFile(folder.request, JSON.stringify(request));
}

/** Starts the program as a process of its own and removes the checkout when it has ended. */
async function launch(folder: RunFolder): Promise<void> {
  const env = await prepareEnvironment(folder);
  const log = await open(folder.log, 'w');
  try {
    const child = spawn(process.execPath, [findProgram(), folder.request, folder.results], {
      cwd: folder.checkout,
      env: { ...env, BIFROST_MAX_MINUTES: String(minutesForChecks()) },
      detached: true,
      windowsHide: true,
      stdio: ['ignore', log.fd, log.fd],
    });
    const ended = new Promise((done) => child.once('exit', done));
    await once(child, 'spawn');
    try {
      await writeState(folder, { state: 'running', pid: child.pid! });
    } catch (err) {
      child.kill('SIGKILL');
      throw err;
    }
    ended
      .then(() => tidy(folder))
      .catch((err: unknown) => logger.warn({ err }, 'a local run could not be tidied up yet'));
    child.unref();
  } finally {
    await log.close();
  }
}

/** It lies in the root of the project, whether this code runs from `src` or from a build. */
function findProgram(): string {
  for (
    let dir = dirname(fileURLToPath(import.meta.url));
    dir !== dirname(dir);
    dir = dirname(dir)
  ) {
    const file = join(dir, 'runner', 'bifrost-runner.mjs');
    if (existsSync(file)) return file;
  }
  throw new Error('runner/bifrost-runner.mjs is missing in the installation of Bifröst.');
}

/** A little less than Bifröst waits, so that a run that takes too long can still report something. */
function minutesForChecks(): number {
  const minutes = getConfig().RUNNER_TIMEOUT_MINUTES;
  return Math.max(minutes - 1, minutes * 0.8);
}

/** Null when there are none. The commands could have written into this file as well. */
async function readResults(file: string): Promise<string | null> {
  const info = await lstat(file).catch(() => null);
  if (!info) return null;
  if (!info.isFile() || info.size > MAX_RESULTS_BYTES) {
    throw new UnusableResults('The results of the runner are far larger than expected.');
  }
  return readFile(file, 'utf8');
}

/** What the program printed last, which is the reason when it refused to work. */
async function lastWords(file: string): Promise<string> {
  const log = await open(file, 'r').catch(() => null);
  if (!log) return '';
  try {
    const { size } = await log.stat();
    const length = Math.min(size, MAX_REASON);
    const { buffer, bytesRead } = await log.read(Buffer.alloc(length), 0, length, size - length);
    return redact(buffer.toString('utf8', 0, bytesRead).trim());
  } finally {
    await log.close();
  }
}
