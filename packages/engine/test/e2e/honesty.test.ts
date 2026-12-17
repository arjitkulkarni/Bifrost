/**
 * Pull requests on which a check can pass without showing anything about the affected code. For
 * each, the truth was worked out by hand: what is affected, and which of it a passing check proves.
 */
import {
  DEFAULT_RISK_POLICY,
  formatEvidenceId,
  nodeId,
  type EvidenceStatus,
} from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { analyzeChange, assessRisk, extractRepoModel } from '../../src';
import type { ChangeAnalysisInput, FileMap } from '../../src';
import { applyEdits, changesOf, deepFreeze, expectStorable, type Edits } from './project';

const REPO = 'acme/mono';
const OTHER = 'acme/monitor';
const API = nodeId.component(REPO, 'api');
const WORKER = nodeId.component(REPO, 'worker');
const HEALTH = nodeId.endpoint(REPO, 'GET', '/api/health');

const config = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    components: [
      { id: 'api', name: 'API', kind: 'backend', paths: ['api/**'] },
      { id: 'worker', name: 'Worker', kind: 'service', paths: ['worker/**'] },
    ],
    checks: { test: { command: 'npm test' } },
    preview: { provider: 'vercel', routes: [{ path: '/api/health' }] },
    ...over,
  });

const files: FileMap = {
  'bifrost.config.json': config(),
  'api/app.ts': [
    "import express from 'express';",
    "import { version } from '../lib/version';",
    "import { users } from './users';",
    'const app = express();',
    "app.get('/api/health', (_req, res) => { res.json({ ok: version }); });",
    "app.use('/api/users', users);",
    'export default app;',
  ].join('\n'),
  'api/users.ts': [
    "import { Router, type Response } from 'express';",
    'interface User { id: string; name: string }',
    'export const users = Router();',
    "users.get('/:id', (req, res: Response<User>) => {",
    "  res.json({ id: req.params.id, name: 'Ada' });",
    '});',
  ].join('\n'),
  'api/app.test.ts': "import app from './app';\nit('starts', () => app);\n",
  'lib/version.ts': 'export const version = 1;\n',
  'worker/job.ts': "import { version } from '../lib/version';\nexport const job = () => version;\n",
};
const monitorFiles: FileMap = {
  'bifrost.config.json': JSON.stringify({
    components: [{ id: 'monitor', name: 'Monitor', kind: 'service', paths: ['src/**'] }],
  }),
  'src/check.ts': [
    'export async function check() {',
    "  const response = await fetch('/api/health');",
    '  const body = await response.json();',
    '  return body.ok;',
    '}',
  ].join('\n'),
};

const model = (repoKey: string, from: FileMap, sha: string) =>
  extractRepoModel({ repoKey, ref: 'main', sha, files: from });

function open(edits: Edits, from: FileMap = files, options: Partial<ChangeAnalysisInput> = {}) {
  const other = model(OTHER, monitorFiles, 'other');
  const head = model(REPO, applyEdits(from, edits), 'head');
  const result = analyzeChange(
    deepFreeze({
      base: [model(REPO, from, 'base'), other],
      head: [head, other],
      changes: changesOf(REPO, from, edits),
      prRepoKey: REPO,
      baseSha: 'ba5e'.repeat(10),
      headSha: 'cafe'.repeat(10),
      previewConfigured: true,
      ...options,
    }),
  );
  expectStorable(result);
  /** Assesses the risk when every planned check ends with this status; `null` leaves them out. */
  const assess = (status: EvidenceStatus | null) =>
    assessRisk({
      evidence: [
        ...result.staticEvidence,
        ...(status === null ? [] : result.plan.checks).map((c) => ({
          key: c.checkId,
          category: c.category,
          status: status ?? ('not_run' as const),
          severity: 'high' as const,
          required: c.required,
          executor: c.executor,
          relatedNodeIds: c.targetNodeIds,
        })),
      ].map((e, i) => ({ ...e, evidenceId: formatEvidenceId(i + 1) })),
      impact: result.impact,
      componentCriticality: {},
      policy: DEFAULT_RISK_POLICY,
    });
  return { result, assess, reached: result.impact.impacted.map((n) => n.nodeId) };
}

const append = (path: string, from: FileMap = files): Edits => ({ [path]: `${from[path]}// x\n` });

describe('checks that pass without touching the affected component', () => {
  it('leaves a worker uncovered that neither the tests nor the smoke test load', () => {
    const { result, assess } = open(append('worker/job.ts'));
    expect(result.impact.affectedComponents).toEqual([WORKER]);
    expect(assess('passed').impactCoverage).toMatchObject({
      covered: 0,
      uncoveredComponents: [WORKER],
    });
    expect(result.plan.unvalidatedNodeIds).toContain(WORKER);
  });

  it('tells the two users of a shared file apart', () => {
    const { result, assess } = open(append('lib/version.ts'));
    expect(result.impact.affectedComponents).toContain(WORKER);
    const { impactCoverage } = assess('passed');
    expect(impactCoverage.coveredComponents).toContain(API);
    expect(impactCoverage.uncoveredComponents).toContain(WORKER);
    expect(result.plan.unvalidatedNodeIds).toContain(WORKER);
    expect(result.plan.unvalidatedNodeIds).not.toContain(API);
  });

  it('gives no coverage and no better decision to checks that did not run', () => {
    const { assess } = open(append('lib/version.ts'));
    // The comparison of the API with the monitor did run. Without the planned checks, it is all.
    const alone = assess(null).impactCoverage;
    expect(alone.uncoveredComponents).toContain(WORKER);
    for (const status of ['not_run', 'unknown'] as const) {
      const { impactCoverage, decision } = assess(status);
      expect(impactCoverage.coveredComponents).toEqual(alone.coveredComponents);
      expect(impactCoverage.percent).toBe(alone.percent);
      expect(decision).toBe('INCOMPLETE');
    }
  });

  it('does not count a variable that is set as coverage of the code around it', () => {
    const env = { required: ['LEVEL'], environments: { production: ['LEVEL'] } };
    const from = { ...files, 'bifrost.config.json': config({ env, checks: {}, preview: {} }) };
    const { result, assess } = open(
      { 'worker/job.ts': `${files['worker/job.ts']}export const level = process.env.LEVEL;\n` },
      from,
    );
    const found = result.staticEvidence.find((e) => e.category === 'environment');
    expect(found).toMatchObject({ status: 'passed' });
    expect(assess('passed').impactCoverage).toMatchObject({
      covered: 0,
      uncoveredComponents: [WORKER],
    });
  });
});

describe('routes of one app', () => {
  it('does not reach the health check through a router with a declared response type', () => {
    const { result, reached } = open(append('api/users.ts'));
    expect(reached).toContain(nodeId.endpoint(REPO, 'GET', '/api/users/:param'));
    expect(reached).not.toContain(HEALTH);
    expect(result.impact.affectedComponents).toEqual([API]);
  });

  it('says that the routes behind changed middleware were not traced', () => {
    const app = files['api/app.ts']!;
    const from = {
      ...files,
      'api/auth.ts':
        'export const auth = (_q: unknown, _s: unknown, next: () => void) => next();\n',
      'api/app.ts': `import { auth } from './auth';\n${app.replace('express();', 'express();\napp.use(auth);')}`,
    };
    const { result } = open(append('api/auth.ts', from), from);
    expect(result.staticEvidence.find((e) => e.category === 'impact')).toMatchObject({
      status: 'unknown',
      details: { untracedRoutes: ['api/users.ts'] },
    });
    expect(result.limitations.join('\n')).toContain('api/app.ts is affected and loads the routes');
  });
});

describe('what is stored', () => {
  it('contains no value that someone pasted next to the name of a variable', () => {
    const env = {
      required: ['API_KEY=sk_live_secret'],
      environments: { eu: ['X=sk_live_secret'] },
    };
    const { result } = open({ 'bifrost.config.json': config({ env }) });
    expect(result.impact.changed.map((c) => c.nodeId)).toContain(nodeId.envVar(REPO, 'API_KEY'));
    expect(JSON.stringify(result)).not.toContain('sk_live_secret');
  });

  it('does not depend on the order in which files and repositories are listed', () => {
    const edits = {
      ...append('api/users.ts'),
      ...append('lib/version.ts'),
      'styles/b.css': 'b {}',
      'styles/a.css': 'a {}',
      'bifrost.config.json': config({ checks: {} }),
    };
    const entries = Object.entries(edits);
    const expected = open(edits).result;
    expect(open(Object.fromEntries(entries.reverse())).result).toEqual(expected);
    const reversed = Object.fromEntries(Object.entries(files).reverse());
    expect(open(edits, reversed).result).toEqual(expected);
  });
});
