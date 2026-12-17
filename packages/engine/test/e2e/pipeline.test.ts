import { DEFAULT_RISK_POLICY } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { analyzeChange, assessRisk, extractRepoModel } from '../../src';
import type { ChangeAnalysisInput, FileMap, RepoModel } from '../../src';
import {
  API,
  apiFiles,
  assess,
  BASE_SHA,
  deepFreeze,
  expectStorable,
  HEAD_SHA,
  openPullRequest,
  scenario,
  WEB,
  webFiles,
} from './project';

/** Properties of the whole pipeline that hold for every pull request. */

const model = (repoKey: string, files: FileMap, sha = BASE_SHA): RepoModel =>
  extractRepoModel({ repoKey, ref: 'main', sha, files });

/** Same entries, inserted in reverse order. */
const reversed = (files: FileMap): FileMap => Object.fromEntries(Object.entries(files).reverse());

describe('determinism', () => {
  it('gives equal results for two runs and leaves the input untouched', () => {
    // Inputs are deeply frozen by openPullRequest, so modifying one throws.
    const first = openPullRequest(scenario('breaking'));
    const before = JSON.stringify(first.input);
    const second = openPullRequest(scenario('breaking'));
    expect(second.result).toStrictEqual(first.result);
    expect(JSON.stringify(second.result)).toBe(JSON.stringify(first.result));
    expect(analyzeChange(first.input)).toStrictEqual(first.result);
    expect(JSON.stringify(first.input)).toBe(before);
    expect(assess(second).inputHash).toBe(assess(first).inputHash);
  });

  it('does not depend on the order of files, repositories or changes', () => {
    const { input, result, head } = openPullRequest(scenario('breaking'));
    const web = model(WEB, reversed(webFiles), 'feed'.repeat(10));
    const shuffled = analyzeChange({
      ...input,
      base: [web, model(API, reversed(apiFiles))],
      head: [web, model(API, reversed(head), HEAD_SHA)],
      changes: [...input.changes].reverse(),
    });
    expect(JSON.stringify(shuffled)).toBe(JSON.stringify(result));
  });

  it('gives the same result for Windows line endings and paths', () => {
    const windows = (files: FileMap): FileMap =>
      Object.fromEntries(
        Object.entries(files).map(([p, text]) => [p, text.replace(/\n/g, '\r\n')]),
      );
    const { input, result, head } = openPullRequest(scenario('breaking'));
    const web = model(WEB, windows(webFiles), 'feed'.repeat(10));
    const again = analyzeChange({
      ...input,
      base: [model(API, windows(apiFiles)), web],
      head: [model(API, windows(head), HEAD_SHA), web],
      changes: input.changes.map((c) => ({ ...c, path: c.path.replace(/\//g, '\\') })),
    });
    expect(JSON.stringify(again)).toBe(JSON.stringify(result));
  });

  it('returns an object that shares nothing with the models', () => {
    const { input, result } = openPullRequest(scenario('breaking'));
    const inputs = new Set<unknown>();
    const collect = (value: unknown, visit: (object: object) => void): void => {
      if (value === null || typeof value !== 'object') return;
      visit(value);
      Object.values(value).forEach((item) => collect(item, visit));
    };
    collect(input, (object) => inputs.add(object));
    let shared = 0;
    collect(result, (object) => (shared += inputs.has(object) ? 1 : 0));
    expect(shared).toBe(0);
  });
});

describe('a project in one repository', () => {
  const monorepo = (api: FileMap): FileMap => {
    const files: FileMap = {
      'bifrost.config.json': JSON.stringify({
        components: [
          { id: 'api', name: 'API', kind: 'backend', paths: ['api/**'] },
          { id: 'web', name: 'Web', kind: 'frontend', paths: ['web/**'] },
        ],
        checks: { test: { command: 'npm test' } },
      }),
    };
    for (const [path, text] of Object.entries(api)) files[`api/${path}`] = text;
    for (const [path, text] of Object.entries(webFiles)) files[`web/${path}`] = text;
    delete files['api/bifrost.config.json'];
    delete files['web/bifrost.config.json'];
    return files;
  };

  it('finds the break between two of its components', () => {
    const overlay = scenario('breaking');
    const result = analyzeChange(
      deepFreeze({
        base: [model('acme/mono', monorepo(apiFiles))],
        head: [model('acme/mono', monorepo({ ...apiFiles, ...overlay }), HEAD_SHA)],
        changes: Object.keys(overlay).map((path) => ({
          repoKey: 'acme/mono',
          path: `api/${path}`,
          status: path in apiFiles ? ('modified' as const) : ('added' as const),
        })),
        prRepoKey: 'acme/mono',
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        previewConfigured: false,
      }),
    );
    expectStorable(result);
    const contracts = result.staticEvidence.filter((e) => e.category === 'api_contract');
    expect(contracts.map((e) => [e.key, e.status, e.severity])).toEqual([
      ['contract:GET /api/users/:param:acme/mono/web/src/api/users.ts', 'failed', 'critical'],
      ['contract:GET /api/users:acme/mono/web/src/api/users.ts', 'failed', 'critical'],
    ]);
    expect(result.impact.affectedComponents).toEqual([
      'component:acme/mono:api',
      'component:acme/mono:web',
    ]);
  });
});

describe('input that nobody would write by accident', () => {
  it('keeps names that mean something to JavaScript or MongoDB as plain text', () => {
    const route = (body: string): FileMap => ({
      'src/app.ts': `import express from 'express';
const app = express();
app.get('/api/odd', (_req, res) => {
  res.json({ ${body} });
});
`,
    });
    const reader: FileMap = {
      'src/odd.ts': `export async function load() {
  const res = await fetch('/api/odd');
  const data = await res.json();
  return [data['$set'], data['a.b'], data.constructor, data['__proto__x'], data.kept];
}
`,
    };
    const web = model('x/web', reader);
    const result = analyzeChange(
      deepFreeze({
        base: [
          model(
            'x/api',
            route("$set: 1, 'a.b': 2, ['constructor']: 'c', __proto__x: 3, kept: true"),
          ),
          web,
        ],
        head: [model('x/api', route('kept: true'), HEAD_SHA), web],
        changes: [{ repoKey: 'x/api', path: 'src/app.ts', status: 'modified' }],
        prRepoKey: 'x/api',
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        previewConfigured: false,
      }),
    );
    expectStorable(result);
    const [contract] = result.staticEvidence.filter((e) => e.category === 'api_contract');
    expect(contract).toMatchObject({ status: 'failed', severity: 'critical' });
    const missing = contract!.details.missingReads as Array<{ field: string }>;
    expect(missing.map((m) => m.field).sort()).toEqual([
      '$set',
      '__proto__x',
      'a.b',
      'constructor',
    ]);
  });

  it('works without any base version, and says so', () => {
    const { input } = openPullRequest(scenario('fix'));
    const result = analyzeChange({ ...input, base: [] });
    expectStorable(result);
    expect(result.limitations).toContain(
      `There is no base version of ${API} to compare with, so everything in it counts as new`,
    );
    // Risk is assessed from the impact, so a gap named only in the result would not count.
    expect(result.impact.limitations).toEqual(result.limitations);
    expect(result.contractChanges.every((c) => c.change === 'added')).toBe(true);
  });

  it('refuses to analyse a pull request whose repository was not loaded', () => {
    const { input } = openPullRequest(scenario('fix'));
    const head = input.head.filter((m) => m.repoKey !== API);
    expect(() => analyzeChange({ ...input, head })).toThrow(RangeError);
  });

  it('copes with empty repositories and an empty change list', () => {
    const empty: ChangeAnalysisInput = {
      base: [model('x/empty', {})],
      head: [model('x/empty', {}, HEAD_SHA)],
      changes: [],
      prRepoKey: 'x/empty',
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
      previewConfigured: true,
    };
    const result = analyzeChange(deepFreeze(empty));
    expectStorable(result);
    expect(result.staticEvidence).toEqual([]);
    expect(result.plan.checks).toEqual([]);
  });

  it('mentions changes in a repository that was not loaded', () => {
    const { input } = openPullRequest(scenario('fix'));
    const result = analyzeChange({
      ...input,
      changes: [...input.changes, { repoKey: 'acme/other', path: 'src/a.ts', status: 'modified' }],
    });
    expect(result.limitations).toContain(
      'Changed files of acme/other were not analysed, because the repository was not loaded',
    );
  });
});

describe('the assessment of an analysis', () => {
  it('is reproducible from its stored form', () => {
    const { result } = openPullRequest(scenario('breaking'));
    const assessed = (value: typeof result) =>
      assessRisk({
        evidence: value.staticEvidence.map((e, i) => ({ ...e, evidenceId: `E-${i}` })),
        impact: value.impact,
        componentCriticality: {},
        policy: DEFAULT_RISK_POLICY,
      });
    const stored = JSON.parse(JSON.stringify(result)) as typeof result;
    expect(assessed(stored)).toStrictEqual(assessed(result));
  });
});
