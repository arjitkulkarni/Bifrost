import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  FAMILY,
  createRepository,
  familyMembers,
  isRunning,
  cleanUp,
  requestFor,
  runProgram,
  startProgram,
  temporaryFolder,
  waitUntil,
  writeFiles,
} from './runner.helpers';

/**
 * runner/bifrost-runner.mjs as both runners start it: a process of its own in a real checkout, with
 * commands that really run. Times are generous, because a busy machine starts processes slowly.
 */

afterAll(cleanUp);

const WINDOWS = process.platform === 'win32';

describe('processes of a command', () => {
  const repository = createRepository({
    'family.mjs': FAMILY,
    'look.mjs': `import { readFileSync } from 'node:fs';
      for (const line of readFileSync(process.argv[2], 'utf8').trim().split('\\n')) {
        const [role, id] = line.split(' ');
        try { process.kill(Number(id), 0); console.log(role, 'is running'); }
        catch { console.log(role, 'has ended'); }
      }`,
    'package.json': JSON.stringify({
      name: 'family',
      private: true,
      scripts: { stays: 'node family.mjs stays', leaves: 'node family.mjs leaves' },
    }),
  });

  it('ends the whole family of a command that takes too long', async () => {
    let family = new Map<string, number>();
    // A busy machine may need longer than the first limit until all of them are at work.
    for (const seconds of [6, 40]) {
      const file = join(temporaryFolder(), 'ids');
      const started = Date.now();
      const { checks } = await runProgram(repository, [
        { kind: 'build', command: `npm run stays -- "${file}"`, timeoutSeconds: seconds },
      ]);
      expect(Date.now() - started).toBeLessThan(seconds * 1000 + 20_000);
      expect(checks[0]).toMatchObject({
        status: 'unknown',
        exitCode: null,
        summary: `The command did not finish within ${seconds} seconds and was stopped, so there is no result.`,
      });
      family = familyMembers(file);
      expect([...family].filter(([, id]) => isRunning(id))).toEqual([]);
      if (family.has('orphan')) break;
    }
    expect([...family.keys()].sort()).toEqual(['child', 'orphan', 'parent-of-orphan', 'stays']);
  }, 120_000);

  // A server that is left over would keep its port, and the next command would talk to it.
  it('ends what a command leaves behind before the next one starts', async () => {
    const file = join(temporaryFolder(), 'ids');
    const { checks } = await runProgram(repository, [
      { kind: 'build', command: `npm run leaves -- "${file}"` },
      { kind: 'typecheck', command: `node look.mjs "${file}"` },
    ]);
    expect(checks[0]).toMatchObject({ status: 'passed', exitCode: 0 });
    expect(checks[1]!.logExcerpt!.split('\n').sort()).toEqual([
      'leaves has ended',
      'orphan has ended',
      'parent-of-orphan has ended',
    ]);
  }, 60_000);

  it('takes the command with it when the program itself is killed', async () => {
    const file = join(temporaryFolder(), 'ids');
    const run = startProgram(
      repository,
      requestFor(repository.sha, [
        { kind: 'typecheck', command: 'node --version' },
        { kind: 'build', command: `npm run stays -- "${file}"` },
        { kind: 'unit_tests', command: 'node --version' },
      ]),
    );
    await waitUntil('the family is complete', () => familyMembers(file).size === 4);
    run.child.kill('SIGKILL');
    await run.finished;
    const family = familyMembers(file);
    await waitUntil('the family has ended', () => ![...family.values()].some(isRunning), 10_000);

    const results = run.read();
    expect(results?.complete).toBe(false);
    expect(results?.checks.map(({ status, summary }) => [status, summary])).toEqual([
      ['passed', 'The type check finished without errors.'],
      ['not_run', 'The runner was stopped before this check could run.'],
      ['not_run', 'The runner was stopped before this check could run.'],
    ]);
  }, 60_000);

  // Windows has no signals: a process can only be killed there.
  it.skipIf(WINDOWS)(
    'writes what it has when it is asked to stop',
    async () => {
      const file = join(temporaryFolder(), 'ids');
      const run = startProgram(
        repository,
        requestFor(repository.sha, [
          { kind: 'build', command: `npm run stays -- "${file}"` },
          { kind: 'typecheck', command: 'node --version' },
        ]),
      );
      await waitUntil('the family is complete', () => familyMembers(file).size === 4);
      run.child.kill('SIGTERM');
      expect((await run.finished).exitCode).toBe(1);
      expect([...familyMembers(file)].filter(([, id]) => isRunning(id))).toEqual([]);
      expect(run.read()?.checks.map(({ status, summary }) => [status, summary])).toEqual([
        ['unknown', 'The runner was stopped while this check was running.'],
        ['not_run', 'The runner was stopped before this check could run.'],
      ]);
    },
    60_000,
  );
});

describe('environment and output of a command', () => {
  const repository = createRepository({
    'show.mjs':
      'console.log(JSON.stringify(Object.keys(process.env).map((name) => name.toUpperCase())));',
    'print.mjs': `
      console.log('password=' + 'hunter2hunter2');
      console.log('Authorization: Bearer ' + 'a'.repeat(40));
      console.log('value ' + process.env['DB_PASSWORD']);
      console.log('\\u001b[31mred\\u001b[0m and ' + process.cwd());
      console.error('at ' + new URL('./print.mjs', import.meta.url).href);
    `,
    'flood.mjs': `
      const line = 'x'.repeat(1023) + '\\n';
      for (let i = 0; i < 12 * 1024; i++) process.stdout.write(line);
      console.log('the end');
    `,
  });

  it('passes on a short list of variables and those that are named', async () => {
    const { checks } = await runProgram(repository, [{ command: 'node show.mjs' }], {
      GITHUB_TOKEN: 'ghs_0123456789abcdef0123',
      XAI_API_KEY: 'xai-0123456789abcdef0123',
      NODE_OPTIONS: '--no-warnings',
      DATABASE_URL: 'postgres://localhost/test',
      BIFROST_PASS_ENV: 'DATABASE_URL, NOT_THERE',
    });
    const names = JSON.parse(checks[0]!.logExcerpt!) as string[];
    expect(names).toEqual(expect.arrayContaining(['PATH', 'CI', 'NO_COLOR', 'DATABASE_URL']));
    expect(names.filter((name) => /TOKEN|KEY|NODE_OPTIONS|GITHUB|NOT_THERE/.test(name))).toEqual(
      [],
    );
  });

  it('removes secrets, colours and the folder of the checkout from the output', async () => {
    const { checks } = await runProgram(repository, [{ command: 'node print.mjs' }], {
      DB_PASSWORD: 'correct horse',
      BIFROST_PASS_ENV: 'DB_PASSWORD',
    });
    const log = checks[0]!.logExcerpt!;
    expect(log.split('\n').slice(0, 3)).toEqual([
      'password=[REDACTED]',
      'Authorization: Bearer [REDACTED]',
      'value [REDACTED]',
    ]);
    expect(log).toContain('red and ');
    expect(log).toContain('at print.mjs');
    expect(log).not.toContain('\u001b');
  });

  it('keeps the end of a long output and says that the rest is missing', async () => {
    const { checks } = await runProgram(repository, [{ command: 'node flood.mjs' }]);
    const log = checks[0]!.logExcerpt!;
    expect(checks[0]!.status).toBe('passed');
    expect(log.length).toBeLessThanOrEqual(8000);
    expect(log.startsWith('[earlier output is left out]\n')).toBe(true);
    expect(log.endsWith('the end')).toBe(true);
  });

  it('leaves nothing but the results next to the request', async () => {
    const run = startProgram(
      repository,
      requestFor(repository.sha, [{ command: 'node show.mjs' }]),
    );
    await run.finished;
    expect(readdirSync(dirname(run.resultsFile)).sort()).toEqual(['request.json', 'results.json']);
  });
});

describe('checks that cannot run', () => {
  const repository = createRepository({
    'package.json': JSON.stringify({
      name: 'missing',
      private: true,
      scripts: { missing: 'not-an-installed-tool --flag' },
    }),
    'ok.mjs': "import { appendFileSync } from 'node:fs'; appendFileSync('ran', 'x');",
  });

  it('says why for each of them and runs the others', async () => {
    const { checks, results } = await runProgram(repository, [
      { kind: 'typecheck', command: 'node ok.mjs && node ok.mjs' },
      { kind: 'build', command: 'not-an-installed-tool' },
      { kind: 'unit_tests', command: 'npm run missing' },
      { kind: 'integration_tests' },
      { kind: 'migration_up_down', command: 'node ok.mjs', downCommand: 'node "ok.mjs' },
      { kind: 'build', command: 'node ok.mjs' },
    ]);
    expect(results.complete).toBe(true);
    expect(checks.map((check) => check.status)).toEqual([
      'not_run',
      'not_run',
      'not_run',
      'not_run',
      'not_run',
      'passed',
    ]);
    expect(checks[0]!.summary).toMatch(/without a shell.*npm run <script>.*did not run/);
    expect(checks[1]!.summary).toMatch(/"not-an-installed-tool" was not found.*npx/);
    expect(checks[2]!.summary).toMatch(/needs "not-an-installed-tool", which is not installed/);
    expect(checks[3]!.summary).toBe('bifrost.config.json declares no command for this check.');
    // A broken second command has to be noticed before the first one has changed the database.
    expect(checks[4]!.summary).toMatch(/never closed.*did not run/);
  }, 60_000);

  it('runs nothing when the checkout is at another commit', async () => {
    const other = 'a'.repeat(40);
    const run = startProgram(repository, requestFor(other, [{ command: 'node ok.mjs' }]));
    expect((await run.finished).exitCode).toBe(0);
    expect(run.read()!.checks[0]).toMatchObject({
      status: 'not_run',
      summary: `The checkout is at ${repository.sha.slice(0, 12)} and not at aaaaaaaaaaaa, so this check did not run.`,
    });
  });

  it('runs nothing in a folder that is not a checkout', async () => {
    const dir = temporaryFolder();
    // A worktree that was moved. Git answers with the whole path, which nobody needs to see.
    writeFiles(dir, { '.git': `gitdir: ${dir.replaceAll('\\', '/')}/gone` });
    const run = startProgram(
      { dir, sha: repository.sha },
      requestFor(repository.sha, [{ command: 'node --version' }]),
    );
    await run.finished;
    expect(run.read()!.checks[0]).toMatchObject({
      status: 'not_run',
      summary:
        'git could not say which commit is checked out: fatal: not a git repository: gone. This check did not run.',
    });
  });

  it('runs nothing when the dependencies could not be installed, and shows the log', async () => {
    const folder = temporaryFolder();
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(folder, 'install.log'), 'npm error 404 Not Found: left-pad@99\n');
    const { checks } = await runProgram(repository, [{ command: 'node ok.mjs' }], {
      BIFROST_SETUP_OUTCOME: 'failure',
      BIFROST_SETUP_LOG: join(folder, 'install.log'),
    });
    expect(checks[0]).toMatchObject({
      status: 'not_run',
      summary: 'Installing the dependencies failed, so this check did not run.',
      logExcerpt: 'npm error 404 Not Found: left-pad@99',
    });
  });

  it('does not start a check when the time for all of them is used up', async () => {
    const { checks } = await runProgram(
      repository,
      [
        { kind: 'build', command: 'node -e "setInterval(() => {}, 1000)"' },
        { kind: 'typecheck', command: 'node ok.mjs' },
      ],
      { BIFROST_MAX_MINUTES: '0.1' },
    );
    expect(checks[0]!.status).toBe('unknown');
    expect(checks[0]!.summary).toMatch(/within the \d seconds? that were left of the 0.1 minutes/);
    expect(checks[1]).toMatchObject({ status: 'not_run' });
    expect(checks[1]!.summary).toMatch(/0.1 minutes for all checks were used up/);
  }, 60_000);
});

describe('migrations', () => {
  const files = {
    // Fails on the second "up" when nothing was undone in between, like a real migration.
    'migrate.mjs': `
      import { appendFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
      const [, , direction, mode] = process.argv;
      appendFileSync('steps', direction + ' ');
      if (direction === 'up') {
        if (existsSync('applied')) { console.error('already applied'); process.exit(3); }
        writeFileSync('applied', '');
      } else if (mode !== 'lazy') rmSync('applied');
    `,
  };
  const up = 'node migrate.mjs up';

  it('goes up, down and up again', async () => {
    const { checks } = await runProgram(createRepository(files), [
      { kind: 'migration_up_down', command: up, downCommand: 'node migrate.mjs down' },
    ]);
    expect(checks[0]).toMatchObject({
      category: 'database_migration',
      status: 'passed',
      exitCode: 0,
      command: `${up} && node migrate.mjs down && ${up}`,
      summary: 'Up, down and up again ran without errors.',
    });
  });

  it('notices a down that does not undo the migration', async () => {
    const { checks } = await runProgram(createRepository(files), [
      { kind: 'migration_up_down', command: up, downCommand: 'node migrate.mjs down lazy' },
    ]);
    expect(checks[0]).toMatchObject({
      status: 'failed',
      exitCode: 3,
      summary: 'Up after down ended with exit code 3.',
    });
    expect(checks[0]!.logExcerpt).toContain(`$ ${up}\nalready applied`);
  });

  it('says that going down was not tested when there is no command for it', async () => {
    const { checks } = await runProgram(createRepository(files), [
      { kind: 'migration_up_down', command: up },
    ]);
    expect(checks[0]).toMatchObject({ status: 'passed', command: up });
    expect(checks[0]!.summary).toMatch(/Going down was not tested.*migrateDown/);
  });
});

describe('a request that cannot be used', () => {
  const repository = createRepository({ 'a.txt': 'a' });

  it.each([
    ['not JSON', '{', /not valid JSON/],
    ['another protocol', { protocolVersion: 2 }, /version 1 of the protocol/],
    ['a shortened commit', requestFor('abc1234', []), /full commit id/],
  ])('ends with an error and writes no results: %s', async (_name, request, message) => {
    const run = startProgram(repository, request);
    const { exitCode, output } = await run.finished;
    expect(exitCode).toBe(1);
    expect(output).toMatch(message);
    expect(run.read()).toBeNull();
  });
});
