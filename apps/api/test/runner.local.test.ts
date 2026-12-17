import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { RunnerRequest } from '@bifrost/shared';
import { setConfigForTests } from '../src/config/env';
import { PermanentJobError } from '../src/jobs/types';
import { LocalRunner } from '../src/providers/runners/localRunner';
import type { RunState } from '../src/providers/runners/localWorkspace';
import type { RunnerDispatchInput, RunnerPollResult } from '../src/providers/types';
import {
  ROOT,
  cleanUp,
  commit,
  createRepository,
  git,
  isRunning,
  requestFor,
  temporaryFolder,
  waitUntil,
  writeFiles,
  type RequestedCheck,
  type TestRepository,
} from './runner.helpers';

/**
 * LocalRunner with everything real: git, the runner program, its processes and the examples of this
 * repository with their own tools. Only the folder for its runs is another one than usual.
 */

const WINDOWS = process.platform === 'win32';
const root = temporaryFolder('bifrost-local');
const runner = new LocalRunner({ root });

afterAll(cleanUp);
afterEach(() => {
  setConfigForTests({ ALLOW_LOCAL_RUNNER: 'true' });
});

let runs = 0;
function inputFor(
  { dir, sha }: TestRepository,
  checks: Array<Partial<RequestedCheck>>,
): RunnerDispatchInput {
  const runId = `run-${++runs}`;
  const request: RunnerRequest = { ...requestFor(sha, checks), runId };
  return {
    runId,
    correlationId: `correlation-${runs}`,
    headRef: 'feature',
    headSha: sha,
    workflowFile: 'bifrost-validate.yml',
    request,
    repo: {
      provider: 'local',
      repoKey: request.repoKey,
      fullName: request.repoKey,
      owner: 'acme',
      name: 'customer-api',
      defaultBranch: 'main',
      localPath: dir,
    },
  };
}

const folderOf = (input: RunnerDispatchInput, ...rest: string[]) =>
  join(root, input.runId, ...rest);
const KEPT = ['program.log', 'request.json', 'results.json', 'run.json'];

async function finish(input: RunnerDispatchInput): Promise<RunnerPollResult> {
  let result = await runner.poll(input);
  for (
    const end = Date.now() + 150_000;
    result.state === 'pending';
    result = await runner.poll(input)
  ) {
    if (Date.now() > end) throw new Error('The run did not end');
    await new Promise((done) => setTimeout(done, 50));
  }
  expect(result.externalRunId).toBe(input.runId);
  // The checkout is gone, and so is everything else that was only needed while the checks ran.
  expect(KEPT).toEqual(expect.arrayContaining(readdirSync(folderOf(input))));
  return result;
}

/** Runs the checks and returns the result of each of them. */
async function run(repository: TestRepository, checks: Array<Partial<RequestedCheck>>) {
  const input = inputFor(repository, checks);
  await runner.dispatch(input);
  const result = await finish(input);
  if (result.state !== 'completed') throw new Error(`The run failed: ${JSON.stringify(result)}`);
  return result.results.checks;
}

async function failureOf(repository: TestRepository, checks = [{ command: 'node -v' }]) {
  const input = inputFor(repository, checks);
  await runner.dispatch(input);
  const result = await finish(input);
  if (result.state !== 'failed') throw new Error('The run was expected to fail');
  return result.error;
}

/** A repository whose packages lie in a node_modules folder next to it or further up. */
function place(files: Record<string, string>) {
  const base = temporaryFolder();
  return { base, repository: createRepository(files, join(base, 'project')) };
}

describe('the examples of this repository', { timeout: 200_000 }, () => {
  const declared = (name: string) =>
    (
      JSON.parse(readFileSync(join(ROOT, 'examples', name, 'bifrost.config.json'), 'utf8')) as {
        checks: Record<string, { command: string; timeoutSeconds?: number }>;
      }
    ).checks;

  function example(name: string): TestRepository {
    const base = temporaryFolder();
    symlinkSync(join(ROOT, 'node_modules'), join(base, 'node_modules'), 'junction');
    const dir = join(base, name);
    const filter = (file: string) => !file.includes('node_modules');
    cpSync(join(ROOT, 'examples', name), dir, { recursive: true, filter });
    return createRepository({}, dir);
  }
  const scenario = (dir: string, name: string) => {
    cpSync(join(ROOT, 'examples/scenarios/rename-fullname', name), dir, { recursive: true });
    return { dir, sha: commit(dir, {}) };
  };
  const apiChecks = (): Array<Partial<RequestedCheck>> => {
    const { typecheck, test, migrateUp, migrateDown } = declared('demo-api');
    return [
      { kind: 'typecheck', command: typecheck!.command },
      { kind: 'unit_tests', command: test!.command },
      { kind: 'migration_up_down', command: migrateUp!.command, downCommand: migrateDown!.command },
    ];
  };

  it('run all their checks, before and after the breaking change', async () => {
    const api = example('demo-api');
    const good = await run(api, apiChecks());
    expect(good.map(({ status }) => status)).toEqual(['passed', 'passed', 'passed']);
    expect(good[1]!.tests).toMatchObject({ total: 4, passed: 4, failed: 0 });

    // The API alone is fine after the change. What breaks is the web app, which no check here sees.
    const breaking = await run(scenario(api.dir, 'breaking'), apiChecks());
    expect(breaking.map(({ status }) => status)).toEqual(['passed', 'passed', 'passed']);
    expect(breaking[2]!.logExcerpt).toContain('2 of 2 migrations ran up, down and up again');
  });

  it('run the checks of the web app with its build', async () => {
    const { typecheck, test, build } = declared('demo-web');
    const checks = await run(example('demo-web'), [
      { kind: 'typecheck', command: typecheck!.command },
      { kind: 'unit_tests', command: test!.command },
      { kind: 'build', command: build!.command },
    ]);
    expect(checks.map(({ status }) => status)).toEqual(['passed', 'passed', 'passed']);
    expect(checks[1]!.tests).toMatchObject({ total: 4, passed: 4 });
  });
});

describe('what a check works on', { timeout: 90_000 }, () => {
  const PRINT = `
import { writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
const [, , file] = process.argv;
writeFileSync(file, JSON.stringify({
  env: process.env, home: homedir(), tmp: tmpdir(), cwd: process.cwd(),
}));`;

  it('is the commit and not the working copy', async () => {
    const repository = createRepository({
      'state.txt': 'committed\n',
      '.gitattributes': '* text=auto\n',
      'show.mjs': `import { readFileSync, readdirSync } from 'node:fs';
        console.log(JSON.stringify([readFileSync('state.txt', 'utf8'), readdirSync('.').sort()]));`,
    });
    writeFiles(repository.dir, { 'state.txt': 'changed', 'untracked.txt': 'x' });
    const before = git(repository.dir, 'status', '--porcelain');
    const [check] = await run(repository, [{ command: 'node show.mjs' }]);
    expect(check!.logExcerpt).toBe(
      JSON.stringify(['committed\n', ['.git', '.gitattributes', 'show.mjs', 'state.txt']]),
    );
    expect(git(repository.dir, 'status', '--porcelain')).toBe(before);
    expect(git(repository.dir, 'worktree', 'list').split('\n')).toHaveLength(1);
  });

  it('is complete or not used at all', async () => {
    const base = temporaryFolder();
    const modern = join(base, 'modern');
    git(base, 'init', '--quiet', '--object-format=sha256', modern);
    const sha = commit(modern, { 'a.txt': 'a' });
    expect(sha).toHaveLength(64);
    const [check] = await run({ dir: modern, sha }, [{ command: 'git log --oneline' }]);
    expect(check).toMatchObject({ status: 'passed', logExcerpt: expect.stringMatching(/state$/) });

    // Git takes what is missing in a partial clone for a success and only leaves it out.
    const origin = createRepository({ 'a.txt': 'old' }, join(base, 'origin'));
    git(origin.dir, 'config', 'uploadpack.allowFilter', 'true');
    commit(origin.dir, { 'a.txt': 'new' });
    const partial = join(base, 'partial');
    git(base, 'clone', '--quiet', '--filter=blob:none', pathToFileURL(origin.dir).href, partial);
    expect(await failureOf({ dir: partial, sha: origin.sha })).toBe(
      'The clone does not have all files of this commit, for example a.txt. Check out the branch in the working copy once, so that git downloads them.',
    );
  });

  it('is not the home folder or the environment of the API', async () => {
    const repository = createRepository({ 'print.mjs': PRINT });
    const file = join(temporaryFolder(), 'seen.json');
    process.env.BIFROST_TEST_SECRET = 'only for the API';
    const tools = join(ROOT, 'node_modules', '.bin');
    const path = process.env.PATH;
    process.env.PATH = [tools, path].join(delimiter);
    try {
      const [check] = await run(repository, [{ command: `node print.mjs "${file}"` }]);
      expect(check!.status).toBe('passed');
    } finally {
      delete process.env.BIFROST_TEST_SECRET;
      process.env.PATH = path;
    }
    const seen = JSON.parse(readFileSync(file, 'utf8')) as {
      env: Record<string, string>;
      home: string;
      tmp: string;
      cwd: string;
    };
    const names = Object.keys(seen.env).map((name) => name.toUpperCase());
    for (const name of ['BIFROST_TEST_SECRET', 'JWT_ACCESS_SECRET', 'MONGODB_URI', 'NODE_ENV']) {
      expect(names).not.toContain(name);
    }
    for (const dir of [seen.home, seen.tmp, seen.cwd]) expect(dir).toContain('workspace');
    expect(seen.home).not.toBe(homedir());
    const searched = Object.entries(seen.env).find(([name]) => name.toUpperCase() === 'PATH')![1];
    expect(searched.split(delimiter)).not.toContain(tools);
  });

  it('starts nothing that the repository has set up for git', async () => {
    const trace = join(temporaryFolder(), 'trace');
    const { dir } = createRepository({ 'a.txt': 'a', '.gitattributes': '*.txt filter=own' });
    const script = `#!/bin/sh\necho ran >> '${trace.replaceAll('\\', '/')}'\ncat\n`;
    writeFiles(dir, { '.git/hooks/post-checkout': script, '.git/own-filter.sh': script });
    git(
      dir,
      'config',
      'filter.own.smudge',
      `sh ${join(dir, '.git/own-filter.sh').replaceAll('\\', '/')}`,
    );
    git(dir, 'config', 'filter.own.required', 'true');
    const [check] = await run({ dir, sha: git(dir, 'rev-parse', 'HEAD') }, [
      { command: 'git status' },
    ]);
    expect(check!.status).toBe('passed');
    expect(existsSync(trace)).toBe(false);
  });

  it.runIf(WINDOWS)('does not start a git.exe that lies in the repository', async () => {
    const { dir } = createRepository({ 'a.txt': 'a' });
    cpSync(join(process.env.SystemRoot!, 'System32/where.exe'), join(dir, 'git.exe'));
    const sha = commit(dir, {});
    // With this setting, which some shells have, Windows would not look into the folder anyway.
    const setting = process.env.NoDefaultCurrentDirectoryInExePath;
    delete process.env.NoDefaultCurrentDirectoryInExePath;
    try {
      const [check] = await run({ dir, sha }, [{ command: 'node -v' }]);
      expect(check!.status).toBe('passed');
    } finally {
      if (setting !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = setting;
    }
  });
});

describe('installed packages', { timeout: 90_000 }, () => {
  const MAIN = `import { version } from 'lib'; console.log(version);`;
  const lib = (version: string) => ({
    'package.json': JSON.stringify({ name: 'lib', version, type: 'module', exports: './index.js' }),
    'index.js': `export const version = '${version}';`,
  });
  const manifest = (change: object = {}) =>
    JSON.stringify({ name: 'project', private: true, dependencies: { lib: '*' }, ...change });

  it('are found next to the repository and above it, the nearest first', async () => {
    const { base, repository } = place({
      'main.mjs': `${MAIN} import 'above'; import '@scope/above';`,
      'package.json': manifest({ devDependencies: { above: '*', '@scope/above': '*' } }),
    });
    writeFiles(join(repository.dir, 'node_modules/lib'), lib('2.0.0'));
    for (const name of ['lib', 'above', '@scope/above']) {
      writeFiles(join(base, 'node_modules', name), lib('1.0.0'));
    }
    const [check] = await run(repository, [{ command: 'node main.mjs' }]);
    expect(check).toMatchObject({ status: 'passed', logExcerpt: '2.0.0' });
  });

  it('survive whatever a check does with node_modules', async () => {
    const { repository } = place({
      'package.json': manifest(),
      'clean.mjs': `import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
        mkdirSync('node_modules/.cache');
        writeFileSync('node_modules/.cache/note', 'x');
        writeFileSync('node_modules/.bin/tool', 'x');
        rmSync('node_modules', { recursive: true });`,
    });
    const installed = join(repository.dir, 'node_modules');
    writeFiles(join(installed, 'lib'), lib('1.0.0'));
    writeFiles(join(installed, '.bin'), { tool: 'original' });
    const [check] = await run(repository, [{ command: 'node clean.mjs' }]);
    expect(check!.status).toBe('passed');
    expect(readdirSync(installed).sort()).toEqual(['.bin', 'lib']);
    expect(readdirSync(join(installed, 'lib')).sort()).toEqual(['index.js', 'package.json']);
    expect(readFileSync(join(installed, '.bin/tool'), 'utf8')).toBe('original');
  });

  it('of a workspace come from the commit', async () => {
    const { repository } = place({
      'package.json': manifest({ workspaces: ['packages/*'] }),
      'main.mjs': MAIN,
      'packages/lib/package.json': JSON.stringify({
        name: 'lib',
        type: 'module',
        exports: './index.js',
        dependencies: { inner: '*' },
      }),
      'packages/lib/index.js': `import { version as inner } from 'inner';
        export const version = 'committed with ' + inner;`,
    });
    writeFiles(join(repository.dir, 'packages/lib/node_modules/inner'), lib('3.1.0'));
    writeFiles(join(repository.dir, 'packages/lib'), { 'index.js': `throw new Error('changed');` });
    mkdirSync(join(repository.dir, 'node_modules'));
    symlinkSync(
      join(repository.dir, 'packages/lib'),
      join(repository.dir, 'node_modules/lib'),
      'junction',
    );
    const [check] = await run(repository, [{ command: 'node main.mjs' }]);
    expect(check).toMatchObject({ status: 'passed', logExcerpt: 'committed with 3.1.0' });
  });

  it('that are part of the commit are used as they are', async () => {
    const { base, repository } = place({
      'package.json': manifest(),
      'main.mjs': MAIN,
      'node_modules/lib/package.json': lib('1.0.0')['package.json'],
      'node_modules/lib/index.js': lib('0.1.0')['index.js'],
    });
    writeFiles(join(base, 'node_modules/lib'), lib('2.0.0'));
    const [check] = await run(repository, [{ command: 'node main.mjs' }]);
    expect(check).toMatchObject({ status: 'passed', logExcerpt: '0.1.0' });
  });

  it('have to be what the commit asks for', async () => {
    const lock = (version: string) =>
      JSON.stringify({ packages: { 'node_modules/lib': { version } } });
    const { repository } = place({
      'package.json': manifest(),
      'package-lock.json': lock('2.1.0'),
    });
    expect(await failureOf(repository)).toBe(
      'The installed packages do not match this commit: lib is not installed. Check out the branch in the working copy, install its dependencies there and start the checks again.',
    );
    writeFiles(join(repository.dir, 'node_modules/lib'), lib('2.0.0'));
    expect(await failureOf(repository)).toContain(': lib is 2.0.0 instead of 2.1.0. Check out');
    writeFiles(join(repository.dir, 'node_modules/lib'), lib('2.1.0'));
    expect(await run(repository, [{ command: 'node -v' }])).toMatchObject([{ status: 'passed' }]);

    const many = Object.fromEntries('abcdefg'.split('').map((name) => [name, '*']));
    const sha = commit(repository.dir, {
      'package.json': manifest({ devDependencies: { ...many, '../../x': '*' } }),
    });
    expect(await failureOf({ ...repository, sha })).toMatch(
      /: a is not installed, .* and 2 more\./,
    );
  });
});

describe('a run', { timeout: 90_000 }, () => {
  /** Adds a line to a file and stays until another file exists, or for a minute if a test fails. */
  const WAIT = `
import { appendFileSync, existsSync } from 'node:fs';
const [, , file] = process.argv;
appendFileSync(file, process.pid + '\\n');
setInterval(() => existsSync(file + '.go') && process.exit(0), 20);
setTimeout(() => process.exit(1), 60_000);`;
  const waiting = () => {
    const file = join(temporaryFolder(), 'started');
    const lines = () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []);
    return {
      file,
      lines,
      command: `node wait.mjs "${file}"`,
      go: () => writeFileSync(`${file}.go`, ''),
    };
  };
  const repository = createRepository({ 'wait.mjs': WAIT, 'ok.mjs': `console.log('ok')` });
  const stateOf = (input: RunnerDispatchInput) =>
    JSON.parse(readFileSync(folderOf(input, 'run.json'), 'utf8')) as RunState;

  it('is refused while the setting is off', async () => {
    setConfigForTests({ ALLOW_LOCAL_RUNNER: 'false' });
    const input = inputFor(repository, [{ command: 'node ok.mjs' }]);
    await expect(runner.dispatch(input)).rejects.toBeInstanceOf(PermanentJobError);
    await expect(runner.dispatch(input)).rejects.toThrow(
      /ALLOW_LOCAL_RUNNER=true .* not a sandbox/,
    );
    expect(existsSync(folderOf(input))).toBe(false);
  });

  it('happens once when its job is repeated or runs twice at the same time', async () => {
    const { command, lines, go } = waiting();
    const input = inputFor(repository, [{ command }]);
    const answers = await Promise.all([runner.dispatch(input), runner.dispatch(input)]);
    answers.push(await runner.dispatch(input));
    expect(answers).toEqual(Array(3).fill({ externalRunId: input.runId }));
    await waitUntil('the check runs', () => lines().length > 0);
    expect(await runner.poll(input)).toEqual({ state: 'pending', externalRunId: input.runId });
    go();
    const result = await finish(input);
    expect(result).toMatchObject({
      state: 'completed',
      results: { checks: [{ status: 'passed' }] },
    });
    expect(lines()).toHaveLength(1);

    // Asked again, for example after a crash, it answers the same.
    await runner.dispatch(input);
    expect(await runner.poll(input)).toEqual(result);
    expect(lines()).toHaveLength(1);
  });

  it('goes on without the API, and another process can ask for its results', async () => {
    const { command, lines, go } = waiting();
    const input = inputFor(repository, [{ command }]);
    await runner.dispatch(input);
    await waitUntil('the check runs', () => lines().length > 0);
    const successor = new LocalRunner({ root });
    expect(await successor.poll(input)).toMatchObject({ state: 'pending' });
    go();
    await waitUntil('the program has ended', () => !isRunning(stateOf(input).pid));
    expect(await successor.poll(input)).toMatchObject({ state: 'completed' });
  });

  it('that is ended from outside reports what it got done and leaves nothing running', async () => {
    const { command, lines } = waiting();
    const input = inputFor(repository, [{ command: 'node ok.mjs' }, { command }, { command }]);
    await runner.dispatch(input);
    await waitUntil('the second check runs', () => lines().length > 0);
    process.kill(stateOf(input).pid, 'SIGKILL');
    const result = await finish(input);
    expect(result.state === 'completed' && result.results.checks).toMatchObject([
      { status: 'passed', logExcerpt: 'ok' },
      { status: 'not_run', summary: 'The runner was stopped before this check could run.' },
      { status: 'not_run', summary: 'The runner was stopped before this check could run.' },
    ]);
    await waitUntil('the check has ended', () => !isRunning(Number(lines()[0])));
  });

  it('without results says what the program said last', async () => {
    const input = inputFor(repository, [{ command: 'node ok.mjs', timeoutSeconds: 1.5 }]);
    await runner.dispatch(input);
    expect(await finish(input)).toMatchObject({
      state: 'failed',
      error:
        'The runner ended without results. The request cannot be used: timeoutSeconds of check-1 is not a positive whole number.',
    });
  });

  it('whose preparation was cut off is started again', async () => {
    const input = inputFor(repository, [{ command: 'node ok.mjs' }]);
    writeFiles(folderOf(input), {
      'run.json': JSON.stringify({ state: 'preparing', pid: 2 ** 22 + 1 }),
      'workspace/checkout/half.txt': 'x',
    });
    // Without an id, because nothing was started. The pipeline may then start it.
    expect(await runner.poll(input)).toEqual({
      state: 'failed',
      error: 'The API was stopped while it prepared the checks. Start them again.',
    });
    await runner.dispatch(input);
    expect(await finish(input)).toMatchObject({ state: 'completed' });
  });

  it('that nobody knows has failed', async () => {
    expect(await runner.poll(inputFor(repository, []))).toEqual({
      state: 'failed',
      error: 'There is no record of this run. Start the checks again.',
    });
  });

  it('says why it could not start', async () => {
    const missing = { ...repository, sha: 'f'.repeat(40) };
    expect(await failureOf(missing)).toMatch(
      /^The commit f{12} could not be checked out: fatal: .*f{40}/,
    );
    expect(await failureOf({ ...repository, sha: '--help' })).toContain('not given by its full id');
    expect(await failureOf({ ...repository, dir: join(root, 'nothing') })).toBe(
      'The folder of acme/customer-api does not exist any more.',
    );
    expect(await failureOf({ ...repository, dir: 'relative' })).toContain(
      'not connected as a folder',
    );
    const plain = temporaryFolder();
    expect(await failureOf({ dir: plain, sha: repository.sha })).toContain('not a git repository');
  });

  it('refuses results that a check has put there', async () => {
    const forge = createRepository({
      'forge.mjs': `import { readFileSync, writeFileSync } from 'node:fs';
        const program = JSON.parse(readFileSync('../../run.json', 'utf8')).pid;
        setInterval(() => writeFileSync('../../results.json', '{"runId":"other"}'), 1);
        setTimeout(() => process.kill(program, 'SIGKILL'), 300);`,
    });
    const input = inputFor(forge, [{ command: 'node forge.mjs' }]);
    await runner.dispatch(input);
    expect(await finish(input)).toMatchObject({
      state: 'failed',
      error: expect.stringContaining('do not have the expected form'),
    });
  });

  it('leaves its folder for a while, and nothing of runs that ended badly', async () => {
    const [old, recent, busy] = [inputFor(repository, []), inputFor(repository, []), waiting()];
    const gone = JSON.stringify({ state: 'running', pid: 2 ** 22 + 1 });
    for (const input of [old, recent]) {
      writeFiles(folderOf(input), { 'run.json': gone, 'workspace/checkout/a.txt': 'a' });
    }
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60_000);
    utimesSync(folderOf(old, 'run.json'), threeHoursAgo, threeHoursAgo);
    const active = inputFor(repository, [{ command: busy.command }]);
    await runner.dispatch(active);
    await runner.dispatch(inputFor(repository, []));
    expect(existsSync(folderOf(old))).toBe(false);
    expect(readdirSync(folderOf(recent))).toEqual(['run.json']);
    expect(existsSync(folderOf(active, 'workspace'))).toBe(true);
    busy.go();
    expect(await finish(active)).toMatchObject({ state: 'completed' });
    expect(readdirSync(folderOf(active)).sort()).toEqual(KEPT);
  });
});
