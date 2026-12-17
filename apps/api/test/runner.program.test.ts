import { chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createRepository,
  loadProgram,
  cleanUp,
  requestFor,
  runProgram,
  temporaryFolder,
  writeFiles,
} from './runner.helpers';

/** The parts of runner/bifrost-runner.mjs that can be looked at without starting a process. */

const WINDOWS = process.platform === 'win32';
let program: Awaited<ReturnType<typeof loadProgram>>;

beforeAll(async () => {
  program = await loadProgram();
});
afterAll(cleanUp);

describe('splitting a command', () => {
  it.each([
    ['npm run typecheck', ['npm', 'run', 'typecheck']],
    ['  node   --test  ', ['node', '--test']],
    ['node --test "tests/**/*.test.ts"', ['node', '--test', 'tests/**/*.test.ts']],
    [`node -e 'console.log("$HOME")'`, ['node', '-e', 'console.log("$HOME")']],
    ['run "a \\"b\\" \\\\ c"', ['run', 'a "b" \\ c']],
    [`x --name="two words"-end ''`, ['x', '--name=two words-end', '']],
    ['node scripts\\check.js C:\\x', ['node', 'scripts\\check.js', 'C:\\x']],
    ['jest -t "a && b; c | d"', ['jest', '-t', 'a && b; c | d']],
    ['cost 5$ 100%', ['cost', '5$', '100%']],
  ])('%s', (command, expected) => {
    expect(program.splitCommand(command)).toEqual(expected);
  });

  it.each([
    ['tsc && node a.js', /"&" has no meaning/],
    ['tsc; node a.js', /";" has no meaning/],
    ['tsc | tee log', /"\|" has no meaning/],
    ['tsc > log', /">" has no meaning/],
    ['tsc\nnode a.js', /single line/],
    ['echo $HOME', /"\$H" would not be replaced/],
    ['echo "${HOME}"', /would not be replaced/],
    ['echo $(whoami)', /would not be replaced/],
    ['echo `whoami`', /would not be replaced/],
    ['NODE_ENV=test npm test', /variable cannot be set/],
    ['node "a.js', /never closed/],
    ['node a\\ b.js', /backslash in front of a space/],
    ['   ', /empty/],
    ['""', /empty/],
    ['node \0', /not allowed/],
    [`node ${'x'.repeat(5000)}`, /longer than 4000/],
  ])('refuses what only a shell could do: %s', (command, message) => {
    expect(() => program.splitCommand(command)).toThrow(message);
  });
});

describe('finding the program of a command', () => {
  const search = (command: string[], cwd: string, ...folders: string[]) =>
    program.resolveProgram(command, { cwd, env: { PATH: folders.join(WINDOWS ? ';' : ':') } });

  it('explains a program that does not exist', () => {
    const cwd = temporaryFolder();
    expect(() => search(['vitest', 'run'], cwd, cwd)).toThrow(/"vitest" was not found.*npx vitest/);
    expect(() => search(['./tool'], cwd)).toThrow(/"\.\/tool" does not exist in the repository/);
  });

  it('never takes a program from the checkout for an installed one', () => {
    const cwd = temporaryFolder();
    writeFiles(cwd, { git: '#!/bin/sh\n', 'git.exe': 'MZ' });
    chmodSync(join(cwd, 'git'), 0o755);
    expect(() => search(['git', 'status'], cwd, temporaryFolder())).toThrow(/was not found/);
  });

  describe.runIf(WINDOWS)('on Windows', () => {
    const shim = (interpreter: string) =>
      `@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=${interpreter}"\r\n)\r\nendLocal & "%_prog%"  "%dp0%\\..\\tool\\cli.js" %*\r\n`;

    it('starts the script behind npm and the tools of node_modules without cmd.exe', () => {
      const cwd = temporaryFolder();
      writeFiles(cwd, {
        'node_modules/tool/cli.js': '',
        'node_modules/.bin/tool.cmd': shim('node'),
        'node_modules/.bin/pnpm-style.cmd': `@"%~dp0\\node.exe"  "%~dp0\\..\\tool\\cli.js" %*\r\n`,
        'installed/npm.cmd': '@echo off\r\n',
        'installed/node_modules/npm/bin/npm-cli.js': '',
      });
      const script = join(cwd, 'node_modules/tool/cli.js');
      const bin = join(cwd, 'node_modules/.bin');
      const node = process.execPath;
      expect(search(['tool', 'a&b'], cwd, bin)).toEqual({ file: node, args: [script, 'a&b'] });
      expect(search(['pnpm-style'], cwd, bin)).toEqual({ file: node, args: [script] });
      expect(search(['node_modules/.bin/tool'], cwd)).toEqual({ file: node, args: [script] });
      expect(search(['npm', 'test'], cwd, join(cwd, 'installed'))).toEqual({
        file: node,
        args: [join(cwd, 'installed/node_modules/npm/bin/npm-cli.js'), 'test'],
      });
    });

    it('refuses batch files that are more than a way to start a script', () => {
      const cwd = temporaryFolder();
      writeFiles(cwd, {
        'gradlew.bat': '@java -jar x.jar %*\r\n',
        'node_modules/tool/cli.js': '',
        'node_modules/.bin/other.cmd': shim('sh'),
        'check.sh': 'exit 0',
      });
      expect(() => search(['./gradlew', 'test'], cwd)).toThrow(/batch file.*only a shell/);
      expect(() => search(['node_modules/.bin/other'], cwd)).toThrow(/batch file/);
      expect(() => search(['./check.sh'], cwd)).toThrow(/Windows cannot start ".\/check.sh"/);
    });
  });

  it.skipIf(WINDOWS)('explains a file that is not executable', () => {
    const cwd = temporaryFolder();
    writeFiles(cwd, { 'check.sh': '#!/bin/sh\n' });
    expect(() => search(['./check.sh'], cwd)).toThrow(/not executable.*chmod \+x/);
    chmodSync(join(cwd, 'check.sh'), 0o755);
    expect(search(['./check.sh', 'a'], cwd)).toEqual({ file: join(cwd, 'check.sh'), args: ['a'] });
  });
});

describe('reading test results', () => {
  const NODE_SPEC = `▶ outer
  ✔ passes (0.7915ms)
  ✖ fails with a diff (3.2061ms)
✖ outer (6.1645ms)
ℹ tests 9
ℹ suites 2
ℹ pass 1
ℹ fail 5
ℹ cancelled 1
ℹ skipped 1
ℹ todo 1
ℹ duration_ms 516.5835

✖ failing tests:

test at tests\\a.test.mjs:6:3
✖ fails with a diff (3.2061ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
  + actual - expected

    {
  -   fullName: 'Ada',
  +   name: 'Ada',
    }

      at TestContext.<anonymous> (tests/a.test.mjs:7:12)
      at Test.run (node:internal/test_runner/test:1118:25) {
    generatedMessage: true,
  }

test at tests\\a.test.mjs:20:1
✖ throws a string (0.1744ms)
  'just text'`;

  it('node:test, as it prints since Node.js 23', () => {
    expect(program.readTestOutput(NODE_SPEC)).toEqual({
      total: 9,
      passed: 1,
      failed: 6,
      skipped: 2,
      failures: [
        {
          file: 'tests/a.test.mjs',
          line: 6,
          name: 'fails with a diff',
          message:
            "AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:\n+ actual - expected\n\n  {\n-   fullName: 'Ada',\n+   name: 'Ada',\n  }",
        },
        { file: 'tests/a.test.mjs', line: 20, name: 'throws a string', message: 'just text' },
      ],
    });
  });

  it('node:test in the TAP format of older versions', () => {
    const output = `TAP version 13
# Subtest: outer
    # Subtest: fails with a diff
    not ok 1 - fails with a diff
      ---
      duration_ms: 3.6872
      type: 'test'
      location: 'tests\\\\new.test.mjs:6:3'
      failureType: 'testCodeFailure'
      error: |-
        Expected values to be strictly deep-equal:
        + actual - expected

      code: 'ERR_ASSERTION'
      ...
    # Subtest: is planned
    not ok 2 - is planned # TODO
      ---
      type: 'test'
      ...
    1..2
not ok 1 - outer
  ---
  type: 'suite'
  failureType: 'subtestsFailed'
  ...
# Subtest: a \\# and a \\\\
not ok 2 - a \\# and a \\\\
  ---
  location: 'tests\\\\new.test.mjs:17:1'
  failureType: 'testCodeFailure'
  error: "Cannot read properties of undefined (reading 'name')"
  ...
1..2
# tests 4
# suites 1
# pass 1
# fail 2
# cancelled 0
# skipped 0
# todo 1
# duration_ms 536.8674`;
    expect(program.readTestOutput(output)).toEqual({
      total: 4,
      passed: 1,
      failed: 2,
      skipped: 1,
      failures: [
        {
          file: 'tests/new.test.mjs',
          line: 6,
          name: 'fails with a diff',
          message: 'Expected values to be strictly deep-equal:\n+ actual - expected',
        },
        {
          file: 'tests/new.test.mjs',
          line: 17,
          name: 'a # and a \\',
          message: "Cannot read properties of undefined (reading 'name')",
        },
      ],
    });
  });

  it('Vitest, with a file that could not be loaded', () => {
    const output = ` ❯ a.test.ts (7 tests | 3 failed | 1 skipped | 1 todo) 16ms

⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  b.test.ts [ b.test.ts ]
Error: Cannot find module './missing.mjs' imported from b.test.ts
 ❯ b.test.ts:1:1
      1| import { nothing } from './missing.mjs';
       | ^

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯


⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  a.test.ts > outer > fails with a diff
 FAIL  |web| a.test.ts > outer > fails the same way
AssertionError: expected { id: 1 } to deeply equal { id: 2 }

- Expected
+ Received

 ❯ readUser src/user.ts:30:5
 ❯ a.test.ts:5:36
      4|   it('fails with a diff', () => {

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯

 FAIL  a.test.ts > top > level
Error: first line
second line
 ❯ src/user.ts:17:24

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  2 failed | 1 passed (3)
      Tests  3 failed | 2 passed | 1 expected fail | 1 skipped | 1 todo (8)
   Duration  289ms`;
    const message =
      'AssertionError: expected { id: 1 } to deeply equal { id: 2 }\n\n- Expected\n+ Received';
    expect(program.readTestOutput(output)).toEqual({
      total: 8,
      passed: 3,
      failed: 3,
      skipped: 2,
      failures: [
        {
          file: 'b.test.ts',
          line: 1,
          name: 'the file could not be run',
          message: "Error: Cannot find module './missing.mjs' imported from b.test.ts",
        },
        { file: 'a.test.ts', line: 5, name: 'outer > fails with a diff', message },
        { file: 'a.test.ts', line: 5, name: 'outer > fails the same way', message },
        // The error came from another file, so there is no line in the test file to point to.
        { file: 'a.test.ts', name: 'top > level', message: 'Error: first line\nsecond line' },
      ],
    });
  });

  it('Jest, without what the tests printed', () => {
    const output = `PASS src/sum.test.js
FAIL src/user.test.js (5.123 s)
  ● Console

    console.log
      hello

      at Object.<anonymous> (src/user.test.js:3:9)

  ● user › maps the name

    expect(received).toBe(expected) // Object.is equality

    Expected: "Ada"
    Received: undefined

      10 | test('maps the name', () => {
    > 11 |   expect(user.name).toBe('Ada');
         |                     ^

      at Object.toBe (src/user.test.js:11:21)

FAIL src/broken.test.js
  ● Test suite failed to run

    Cannot find module './missing' from 'src/broken.test.js'

      at Resolver._throwModNotFoundError (node_modules/jest-resolve/build/index.js:863:11)
      at Object.require (src/broken.test.js:1:11)

Test Suites: 2 failed, 1 passed, 3 total
Tests:       1 failed, 2 skipped, 1 todo, 3 passed, 7 total
Snapshots:   0 total
Time:        1.234 s`;
    expect(program.readTestOutput(output)).toEqual({
      total: 7,
      passed: 3,
      failed: 1,
      skipped: 3,
      failures: [
        {
          file: 'src/user.test.js',
          line: 11,
          name: 'user › maps the name',
          message:
            'expect(received).toBe(expected) // Object.is equality\n\nExpected: "Ada"\nReceived: undefined',
        },
        {
          file: 'src/broken.test.js',
          line: 1,
          name: 'the file could not be run',
          message: "Cannot find module './missing' from 'src/broken.test.js'",
        },
      ],
    });
  });

  it('adds up the runs of several packages and keeps their failures apart', () => {
    const second = NODE_SPEC.replaceAll('tests\\a.test.mjs', 'web\\b.test.mjs');
    const result = program.readTestOutput(`${NODE_SPEC}\n\n> web@1.0.0 test\n${second}`)!;
    expect(result).toMatchObject({ total: 18, passed: 2, failed: 12, skipped: 4 });
    expect(result.failures.map(({ file, name }) => `${file} ${name}`)).toEqual([
      'tests/a.test.mjs fails with a diff',
      'tests/a.test.mjs throws a string',
      'web/b.test.mjs fails with a diff',
      'web/b.test.mjs throws a string',
    ]);
  });

  it('leaves out what it cannot count', () => {
    expect(program.readTestOutput('  12 passing (30ms)\n  1 failing\n')).toBeNull();
    expect(program.readTestOutput('Tests:       1 failed, 3 flaky, 4 total')).toBeNull();
    // Numbers that do not add up were not understood.
    expect(program.readTestOutput('      Tests  2 passed (5)')).toBeNull();
    expect(program.readTestOutput('')).toBeNull();
  });

  it('knows a run without tests from one that cannot be read', () => {
    const none = { total: 0, passed: 0, failed: 0, skipped: 0, failures: [] };
    expect(program.readTestOutput('No test files found, exiting with code 0')).toEqual(none);
    expect(program.readTestOutput('No tests found, exiting with code 1')).toEqual(none);
    expect(program.readTestOutput('      Tests  no tests')).toEqual(none);
  });

  it('stays fast on output that was made to be slow', () => {
    const lines = [' FAIL  ', '✖ ', 'Tests:       1 failed, ', '  ● ', 'error TS', ' ❯ a '];
    const hostile = lines
      .map((start) => `${start}${'1 (a:> '.repeat(40_000)}\n`)
      .join('')
      .repeat(5);
    const started = performance.now();
    program.readTestOutput(hostile);
    program.readTypeErrors(hostile);
    program.plainText(`\u001b]${hostile}`.repeat(3));
    const cwd = temporaryFolder();
    const clean = program.createCleaner({ cwd, env: {} });
    clean.paths(`${join(cwd, 'a.ts')}\n`.repeat(100_000));
    clean.secrets('eyJ-'.repeat(6000));
    clean.secrets('secret_'.repeat(4000));
    clean.secrets('a://b:'.repeat(4000));
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

describe('type errors', () => {
  it('are read in both forms that tsc prints', () => {
    expect(
      program.readTypeErrors(
        [
          "src\\a.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.",
          "src/b (copy).ts:12:7 - error TS2339: Property 'name' does not exist.",
          "error TS5083: Cannot read file 'tsconfig.json'.",
          'Found 3 errors in 2 files.',
        ].join('\n'),
      ),
    ).toEqual([
      { place: 'src/a.ts:3', message: "Type 'string' is not assignable to type 'number'." },
      { place: 'src/b (copy).ts:12', message: "Property 'name' does not exist." },
      { place: null, message: "Cannot read file 'tsconfig.json'." },
    ]);
  });
});

describe('cleaning output', () => {
  it('removes colours, hidden characters and lines that were overwritten', () => {
    expect(program.plainText('\u001b[1;31mred\u001b[0m\r\n')).toBe('red\n');
    expect(program.plainText('\u001b]8;;https://x.test\u0007link\u001b]8;;\u0007')).toBe('link');
    expect(program.plainText('10 %\r50 %\r100 %\ndone')).toBe('100 %\ndone');
    expect(program.plainText('a\u202eb\u200bc\u0000d')).toBe('abcd');
  });

  it('blanks what looks like a secret', () => {
    const { secrets } = program.createCleaner({ cwd: temporaryFolder(), env: {} });
    const key = ['-----BEGIN RSA PRIVATE', 'KEY-----\nMIIE\n-----END RSA PRIVATE', 'KEY-----'];
    for (const [text, expected] of [
      [`a ghp_${'a'.repeat(36)} b`, 'a [REDACTED] b'],
      [`mongodb://root:pass@db:27017/x`, 'mongodb://[REDACTED]@db:27017/x'],
      ['{"apiKey": "0123"}', '{"apiKey": "[REDACTED]"}'],
      [`x ${key.join(' ')} y`, 'x [REDACTED] y'],
      ['Basic authentication is off', 'Basic authentication is off'],
    ] as const) {
      expect(secrets(text)).toBe(expected);
    }
  });

  it('shortens paths in every spelling that tools use', () => {
    const cwd = WINDOWS ? 'C:\\work\\checkout' : '/work/checkout';
    const home = WINDOWS ? 'C:\\Users\\ada' : '/home/ada';
    const { paths } = program.createCleaner({ cwd, env: { HOME: home, USERPROFILE: home } });
    const spelled = WINDOWS
      ? [
          'C:\\work\\checkout\\a.ts',
          'c:/work/checkout/a.ts',
          'C:\\\\work\\\\checkout\\\\a.ts',
          'file:///C:/work/checkout/a.ts',
        ]
      : ['/work/checkout/a.ts', 'file:///work/checkout/a.ts'];
    for (const text of spelled) {
      expect(paths(`(${text}:1:2)`)).toBe('(a.ts:1:2)');
      const folder = text.slice(0, -'?a.ts'.length).replace(/\\$/, '');
      expect(paths(`in ${folder}\nand "${folder}".`)).toBe('in .\nand ".".');
      // Other folders, whose names start in the same way.
      expect(paths(`${folder}-2 ${folder}.old`)).toBe(`${folder}-2 ${folder}.old`);
    }
    const inRoot = program.createCleaner({ cwd: '/root/checkout', env: { HOME: '/root' } });
    expect(inRoot.paths('/root/a /root/checkout/b /srv/root/c')).toBe('~/a b /srv/root/c');
    expect(paths(`${home}${WINDOWS ? '\\' : '/'}x`)).toBe('~/x');
    // The account has a name that nobody needs to see, whatever the environment says.
    expect(paths(`cd ${homedir()}`)).toBe('cd ~');
  });

  it('does not show half of a secret where the output is cut', () => {
    const clean = program.createCleaner({ cwd: temporaryFolder(), env: {} });
    const token = `ghp_${'s3cret'.repeat(6)}`;
    // The cut goes through the token when the text is shortened before it is cleaned.
    const text = `${'x'.repeat(30_000)}\n${'a '.repeat(30)}${token} ${'y'.repeat(7930)}`;
    expect(program.excerptOf(text, clean)).not.toContain('s3cret');
    const start = `${'y'.repeat(7930)} ${token}\n${'x\n'.repeat(30_000)}`;
    expect(program.excerptOf(start, clean, 'start')).not.toContain('s3cret');
    expect(program.excerptOf(start, clean, 'start').length).toBeLessThanOrEqual(8000);
  });
});

describe('requests', () => {
  const good = requestFor('a'.repeat(40), [{ kind: 'build', command: 'x' }]);
  const check = good.checks[0]!;

  it('accepts what the API sends', () => {
    expect(program.parseRequest(JSON.stringify(good)).checks).toEqual(good.checks);
  });

  it.each([
    ['a list', [], /not an object|version 1/],
    ['no run id', { ...good, runId: '' }, /runId/],
    ['no repository', { ...good, repoKey: 7 }, /repoKey/],
    ['no checks', { ...good, checks: 'x' }, /checks is not a list/],
    ['an unknown kind', { ...good, checks: [{ ...check, kind: 'toString' }] }, /unknown kind/],
    ['a check twice', { ...good, checks: [check, check] }, /same checkId/],
    ['a list as command', { ...good, checks: [{ ...check, command: ['x'] }] }, /command of/],
    ['an endless timeout', { ...good, checks: [{ ...check, timeoutSeconds: -1 }] }, /timeout/],
    ['odd test files', { ...good, checks: [{ ...check, testFiles: [1] }] }, /testFiles/],
  ])('refuses %s', (_name, request, message) => {
    expect(() => program.parseRequest(JSON.stringify(request))).toThrow(message);
  });
});

describe('verdicts about tests', () => {
  const print = (text: string, exitCode = 0) =>
    `console.log(${JSON.stringify(text)}); process.exit(${exitCode});`;
  const summary = (tests: number, pass: number, fail: number, skipped = 0) =>
    `ℹ tests ${tests}\nℹ suites 0\nℹ pass ${pass}\nℹ fail ${fail}\nℹ cancelled 0\nℹ skipped ${skipped}\nℹ todo 0`;
  const failures = (count: number) =>
    `\n✖ failing tests:\n${Array.from({ length: count }, (_, i) => `\ntest at ${i === 59 ? 'near' : 'far'}.test.ts:${i + 1}:1\n✖ case ${i + 1} (1ms)\n  Error: ${'long '.repeat(600)}`).join('\n')}`;

  it('follow the output and the exit code, whichever is worse', async () => {
    const repository = createRepository({
      'passed.mjs': print(summary(5, 4, 0, 1)),
      'failed.mjs': print(summary(70, 10, 60) + failures(60), 1),
      'hidden.mjs': print(summary(3, 2, 1)),
      'none.mjs': print(summary(0, 0, 0)),
      'skipped.mjs': print(summary(2, 0, 0, 2)),
      'late.mjs': print(summary(2, 2, 0), 7),
      'other.mjs': print('  12 passing (30ms)'),
    });
    const names = ['passed', 'failed', 'hidden', 'none', 'skipped', 'late', 'other'];
    const { checks } = await runProgram(
      repository,
      names.map((name) => ({
        kind: 'unit_tests',
        command: `node ${name}.mjs`,
        testFiles: ['near.test.ts'],
      })),
    );
    expect(checks.map((check) => [check.status, check.exitCode, check.summary])).toEqual([
      ['passed', 0, '4 of 5 tests passed, 1 was skipped.'],
      ['failed', 1, '60 of 70 tests failed. 50 of them are listed.'],
      ['failed', 0, '1 of 3 tests failed. The command itself reported success.'],
      ['not_run', 0, 'The command succeeded but ran no tests.'],
      ['not_run', 0, 'Every test was skipped, so nothing was tested.'],
      ['failed', 7, '2 tests passed, but the command ended with exit code 7.'],
      [
        'passed',
        0,
        'The command succeeded. Its output has no test counts that can be read, so none are given.',
      ],
    ]);
    const listed = checks[1]!.tests!.failures;
    expect(listed).toHaveLength(50);
    // The test that reaches the change comes first, although it was printed as the last one.
    expect(listed[0]).toMatchObject({ file: 'near.test.ts', name: 'case 60' });
    expect(listed[0]!.message).toHaveLength(2000);
    expect(checks[6]!.tests).toBeUndefined();
  }, 60_000);
});
