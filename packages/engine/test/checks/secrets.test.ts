import { evidenceDraftSchema, nodeId, type SecurityEvidenceDetails } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { checkSecrets, type SecretsCheckInput } from '../../src/checks/secrets';
import type { FileChange } from '../../src/types';
import { API, change, deepFreeze, HEAD_SHA, WEB } from './builders';
import {
  address,
  githubToken,
  ISSUED,
  jwt,
  keyLines,
  pem,
  random,
  ruleOf,
  stripeKey,
} from './credentials';

type Files = SecretsCheckInput['files'];

/** Every file counts as changed, unless the test says which ones did. */
function scan(files: Files, changes: FileChange[] = Object.keys(files).map((p) => change(p))) {
  const input = deepFreeze({ repoKey: API, files, changes, headSha: HEAD_SHA });
  const evidence = checkSecrets(input);
  if (evidence) expect(evidenceDraftSchema.parse(evidence)).toEqual(evidence);
  return evidence;
}

/** For tests that are about the evidence and not about whether there is some. */
function mustScan(files: Files, changes?: FileChange[]) {
  const evidence = scan(files, changes);
  if (!evidence) throw new Error('No evidence was returned.');
  return { ...evidence, details: evidence.details as unknown as SecurityEvidenceDetails };
}

const tokenLine = () => `export const token = '${githubToken()}';\n`;
const CLEAN = 'export const port = 3000;\n';

describe('checkSecrets', () => {
  it('reports a credential with its place, and says what to do', () => {
    const evidence = mustScan({
      'src/server.ts': CLEAN,
      'src/config.ts': `// Configuration\n\n${tokenLine()}`,
    });
    expect(evidence).toMatchObject({
      key: 'secrets:acme/customer-api',
      category: 'security',
      checkName: 'Secret scan',
      status: 'failed',
      severity: 'critical',
      required: true,
      executor: 'static',
      title: 'GitHub token in src/config.ts',
      source: { repoKey: API, file: 'src/config.ts', line: 3, headSha: HEAD_SHA },
      relatedNodeIds: [nodeId.module(API, 'src/config.ts'), nodeId.repository(API)],
      reproduce: { description: 'Open src/config.ts at commit head111 and look at line 3.' },
    });
    expect(evidence.details).toEqual({
      scannedFiles: 2,
      findings: [
        {
          file: 'src/config.ts',
          line: 3,
          rule: 'github-token',
          message: 'GitHub token in plain text.',
        },
      ],
    });
    expect(evidence.summary).toBe(
      'Found in plain text: GitHub token at src/config.ts:3. The value is neither shown nor stored here. ' +
        'Revoke it first, because it stays in the Git history. Then read the new one from the environment. ' +
        'Changed files are searched as a whole, so a credential can be older than this pull request.',
    );
  });

  it('reports several credentials together, sorted by place', () => {
    const evidence = mustScan({
      'src/pay.ts': `${CLEAN}const stripe = '${stripeKey()}';\nconst old = '${stripeKey()}';\n`,
      '.env': `PORT=3000\r\nDATABASE_URL=${address('db.acme.io:5432')}\r\nTOKEN=${githubToken()}`,
      'deploy/server.key': pem(),
    });
    expect(evidence.title).toBe('5 credentials in 3 changed files');
    expect(evidence.details.findings.map((f) => `${f.file}:${f.line} ${f.rule}`)).toEqual([
      '.env:2 connection-string',
      '.env:3 github-token',
      'deploy/server.key:1 private-key',
      'src/pay.ts:2 stripe-key',
      'src/pay.ts:3 stripe-key',
    ]);
    expect(evidence.source).toMatchObject({ file: '.env', line: 2 });
    expect(evidence.summary).toContain('deploy/server.key:1 and 2 more. The values are neither');
    // Only code has a node in the graph.
    expect(evidence.relatedNodeIds).toEqual([
      nodeId.module(API, 'src/pay.ts'),
      nodeId.repository(API),
    ]);
  });

  it('passes when nothing was found, and claims no more than it looked for', () => {
    const evidence = mustScan({ 'src/a.ts': CLEAN, 'src/b.ts': '' });
    expect(evidence).toMatchObject({
      status: 'passed',
      severity: 'info',
      required: true,
      title: 'No credentials found in the changed files',
      details: { scannedFiles: 2, findings: [] },
      source: { repoKey: API, headSha: HEAD_SHA },
      // It proves nothing about a component, so it must not count as coverage of one.
      relatedNodeIds: [nodeId.repository(API)],
    });
    expect(evidence.summary).toMatch(/^2 changed files were searched for credentials of a known/);
    expect(evidence.summary).toContain(
      'A password or key without such a format is not recognised.',
    );
    expect(mustScan({ 'src/a.ts': CLEAN }).summary).toMatch(/^1 changed file was searched/);
  });

  it.each<[string, Files, FileChange[]]>([
    ['nothing changed', { 'src/a.ts': CLEAN }, []],
    ['no file could be read', { 'logo.png': null }, [change('logo.png'), change('big.bin')]],
    ['files were only removed', {}, [change('src/a.ts', 'removed')]],
    [
      'another repository changed',
      { 'src/a.ts': tokenLine() },
      [change('src/a.ts', 'added', { repoKey: WEB })],
    ],
  ])('has nothing to say when %s', (_, files, changes) => {
    expect(scan(files, changes)).toBeNull();
  });

  it('searches changed files at the head commit only', () => {
    const files = {
      'src/kept.ts': tokenLine(),
      'src/gone.ts': tokenLine(),
      'src/new.ts': CLEAN,
      'src\\windows.ts': CLEAN,
    };
    const evidence = mustScan(files, [
      change('src/gone.ts', 'removed'),
      change('src/new.ts', 'renamed', { previousPath: 'src/kept.ts' }),
      change('src/windows.ts'),
      // Named twice by the caller, searched once.
      change('src/new.ts'),
    ]);
    expect(evidence).toMatchObject({ status: 'passed', details: { scannedFiles: 2 } });
  });

  it('names the files it could not read', () => {
    const changes = ['logo.png', 'src/a.ts', 'video.mp4'].map((path) => change(path));
    const evidence = mustScan({ 'src/a.ts': CLEAN, 'logo.png': null }, changes);
    expect(evidence.status).toBe('passed');
    expect(evidence.summary).toContain(
      '2 changed files could not be read as text and were not searched: logo.png and video.mp4.',
    );
  });

  it('names values that were left out because the place explains them', () => {
    const token = jwt({ userId: 42 });
    const one = mustScan({ 'test/auth.test.ts': `const t = '${token}';` });
    expect(one.status).toBe('passed');
    expect(one.summary).toContain(
      'One value looks like a credential, but its name or place says that it is test data, public or local, so it was not counted: test/auth.test.ts:1.',
    );
    const both = mustScan({
      'test/auth.test.ts': `const a = '${token}';\nconst b = '${token}';`,
      'src/a.ts': tokenLine(),
    });
    expect(both.status).toBe('failed');
    expect(both.summary).toContain('2 values look like credentials');
    expect(both.summary).toContain('test/auth.test.ts:1 and test/auth.test.ts:2.');
    // A placeholder is not worth a word.
    expect(mustScan({ '.env.example': 'TOKEN=ghp_your_token_here' }).summary).not.toContain(
      'value',
    );
  });

  it('explains how test data is marked when the finding may be some', () => {
    const hint = 'use one that is visibly made up, or say so in its name, for example fakeToken.';
    expect(mustScan({ 'test/a.test.ts': tokenLine() }).summary).toContain(hint);
    expect(mustScan({ 'docs/setup.md': tokenLine() }).summary).toContain(hint);
    expect(mustScan({ 'src/a.ts': tokenLine() }).summary).not.toContain(hint);
  });

  it('finds a credential in the name of a file, and masks it everywhere', () => {
    const token = githubToken();
    const path = `backup/${token}.ts`;
    const evidence = mustScan({ [path]: CLEAN, 'src/a.ts': CLEAN });
    expect(evidence.title).toBe('GitHub token in backup/[hidden].ts');
    expect(evidence.details.findings).toEqual([
      {
        file: 'backup/[hidden].ts',
        line: 1,
        rule: 'github-token',
        message: 'GitHub token in the name of the file.',
      },
    ]);
    expect(evidence.relatedNodeIds).toEqual([nodeId.repository(API)]);
    expect(JSON.stringify(evidence)).not.toContain(token.slice(4));
    const unread = mustScan({ 'src/a.ts': CLEAN }, [change('src/a.ts'), change(path)]);
    expect(unread.summary).toContain('not searched: backup/[hidden].ts.');
  });

  it('reads files that PowerShell wrote as UTF-16', () => {
    const wide = `��${[...`PORT=1\r\nTOKEN=${githubToken()}\r\n`].join('\0')}\0`;
    expect(mustScan({ '.env': wide }).details.findings).toMatchObject([{ file: '.env', line: 2 }]);
  });

  it('reports one kind once per line', () => {
    const line = `const tokens = ['${githubToken()}', '${githubToken()}', '${stripeKey()}'];`;
    expect(mustScan({ 'src/a.ts': line }).details.findings.map((f) => f.rule)).toEqual([
      'github-token',
      'stripe-key',
    ]);
  });

  it('does not depend on the order of its input', () => {
    const files = {
      'b.ts': tokenLine(),
      'a.ts': tokenLine(),
      'c.ts': `const t = '${jwt({ a: 1 })}';`,
      'logo.png': null,
      'test/d.test.ts': `const t = '${jwt({ a: 1 })}';`,
    };
    const reversed = Object.fromEntries(Object.entries(files).reverse());
    expect(scan(reversed)).toEqual(scan(files));
    expect(scan(files)).toEqual(scan(files));
  });
});

describe('the value of a credential', () => {
  const key = keyLines();
  const token = jwt({ sub: 'u_8812', iss: 'https://login.acme.io/' });
  const [password, login, account] = [random(16), random(36), random(86)];
  /** The text of a file, and the part of it that nobody may see. */
  const cases: Array<[rule: string, text: string, value: string]> = [
    ...Object.entries(ISSUED).map(([name, make]): [string, string, string] => {
      const value = make();
      // The first half can hold the public beginning, such as the address of a webhook.
      return [ruleOf(name), `const value = '${value}';`, value.slice(value.length / 2)];
    }),
    ['jwt', `const value = '${token}';`, token.slice(40)],
    ['private-key', pem(key), key.join('')],
    ['connection-string', address('db.acme.io', { password }), password],
    ['npm-registry-login', `//registry.npmjs.org/:_authToken=${login}`, login],
    ['azure-account-key', `AccountName=acme;AccountKey=${account}==;`, account],
  ];

  /** Not even a part of it: that would help to guess the rest or to search for it. */
  function expectHidden(output: unknown, value: string): void {
    const text = JSON.stringify(output);
    for (let i = 0; i + 8 <= value.length; i += 1) {
      if (text.includes(value.slice(i, i + 8)))
        throw new Error(`Characters from ${i} on are shown.`);
    }
  }

  it.each(cases)('is not shown when it is reported: %s', (rule, text, value) => {
    const evidence = mustScan({ 'src/a.ts': text });
    expect(evidence.details.findings.map((f) => f.rule)).toEqual([rule]);
    expectHidden(evidence, value);
  });

  it.each(cases)('is not shown when it is excused: %s', (_, text, value) => {
    const evidence = mustScan({ 'test/fake.test.ts': `// not a real one\n${text}` });
    expect(evidence.status).toBe('passed');
    expectHidden(evidence, value);
  });

  it.each(cases)('is not shown when it is in a path: %s', (_, text, value) => {
    const path = `dump/${text.replaceAll('\n', ' ')}.ts`;
    expectHidden(scan({ [path]: CLEAN, 'src/a.ts': CLEAN }), value);
    expectHidden(scan({ [path]: text }), value);
    expectHidden(scan({ [path]: null, 'src/a.ts': CLEAN }), value);
  });
});

describe('unusual input', () => {
  it('takes paths from a pull request as they are', () => {
    const files = JSON.parse(
      JSON.stringify({ a: 1 }).replace(
        '"a":1',
        `"__proto__": "x", "constructor": "y", "src/a b/(c).ts": "z"`,
      ),
    ) as Record<string, string>;
    const changes = ['__proto__', 'constructor', 'toString', 'src/a b/(c).ts'].map((p) =>
      change(p),
    );
    const evidence = mustScan(files, changes);
    expect(evidence.details.scannedFiles).toBe(3);
    expect(evidence.summary).toContain('1 changed file could not be read as text');
    expect(evidence.summary).toContain('not searched: toString.');
  });

  it('keeps the evidence small when a file is full of credentials', () => {
    const lines = Array.from({ length: 250 }, () => tokenLine()).join('');
    const evidence = mustScan({ 'src/a.ts': lines });
    expect(evidence.title).toBe('250 credentials in 1 changed file');
    expect(evidence.details.findings).toHaveLength(100);
    expect(evidence.summary).toContain('The details list the first 100 of 250 findings.');
    expect(JSON.stringify(evidence).length).toBeLessThan(20_000);
  });

  it('searches the first part of a huge file and says so', () => {
    const huge = `${tokenLine()}${'a b\n'.repeat(1_250_000)}`;
    const start = mustScan({ 'dump.sql': huge });
    expect(start.status).toBe('failed');
    expect(start.summary).toContain(
      'Only the first 5 million characters of dump.sql were searched.',
    );
    const end = mustScan({ 'dump.sql': `${'a b\n'.repeat(1_250_000)}${tokenLine()}` });
    expect(end.status).toBe('passed');
    expect(end.summary).toContain('Only the first 5 million characters of dump.sql were searched.');
  });

  it('leaves out the largest files first when there is too much text, and says so', () => {
    const big = 'a b\n'.repeat(1_100_000);
    const evidence = mustScan({
      ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`data/${n}.csv`, big])),
      'src/z.ts': tokenLine(),
    });
    expect(evidence.details.scannedFiles).toBe(5);
    expect(evidence.title).toBe('GitHub token in src/z.ts');
    expect(evidence.summary).toContain(
      '1 large file was not searched, because one check reads at most 20 million characters: data/5.csv.',
    );
  });
});
