import { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DependencyGraph, GraphNode, ImpactAnalysis } from '@bifrost/shared';
import { providers } from '../src/context';
import { AuditLog, ChangeAnalysis, EvidenceRecord, Job, ValidationRun } from '../src/db/models';
import { upstreamError } from '../src/lib/errors';
import { impactGraphOf } from '../src/modules/pipeline/impactGraph';
import { storeAnalysis, type AnalysisToStore } from '../src/modules/pipeline/persist';
import { setConfigForTests } from '../src/config/env';
import { loginAs } from './helpers';
import {
  API,
  BASE,
  HEAD,
  RENAME_ROWS,
  WEB,
  additiveFiles,
  analysisOf,
  apiFiles,
  breakingFiles,
  connect,
  createWorld,
  decide,
  evidenceByKey,
  evidenceOf,
  expectConsistent,
  jobsOf,
  newestRun,
  pushPull,
  startOver,
  tally,
  withConfig,
} from './pipeline.helpers';
import { fakes } from './setup';

beforeEach(async () => {
  await startOver();
  setConfigForTests({ ALLOW_LOCAL_RUNNER: 'true' });
});

describe('who executes the checks', () => {
  it('asks the workflow of a GitHub repository, with the token of the organisation', async () => {
    const world = await createWorld({ provider: 'github' });
    await connect(world.owner, 'github');
    const pull = await decide(world, { files: additiveFiles });

    expect(pull.latest.decision).toBe('READY');
    expect(world.runner.dispatched).toHaveLength(1);
    expect(world.runner.dispatched[0]).toMatchObject({
      headSha: HEAD,
      headRef: 'rename-full-name',
      workflowFile: 'bifrost-validate.yml',
      repo: { repoKey: API, token: `token-of-${String(world.organizationId)}` },
    });
    const run = await newestRun(pull);
    expect(run).toMatchObject({
      runner: 'github_actions',
      status: 'completed',
      externalRunId: `fake-${String(run._id)}`,
      externalRunUrl: `https://runner.test/runs/${String(run._id)}`,
    });
    // Pending when the analysis starts, and the result at the end.
    expect((await jobsOf('github.publish')).map((job) => job.payload)).toEqual([
      { pullRequestId: String(pull._id), headSha: HEAD },
      { pullRequestId: String(pull._id), headSha: HEAD },
    ]);
    await expectConsistent(world);
  });

  it('publishes nothing for a local repository', async () => {
    const world = await createWorld();
    await decide(world, { files: additiveFiles });
    expect(await jobsOf('github.publish')).toEqual([]);
  });

  it.each([
    {
      name: 'no token is stored',
      provider: 'github' as const,
      allowLocal: 'true',
      reason: /No GitHub token is available/,
    },
    {
      name: 'the local runner is switched off',
      provider: 'local' as const,
      allowLocal: 'false',
      reason: /ALLOW_LOCAL_RUNNER=true/,
    },
  ])('says what is missing when $name', async ({ provider, allowLocal, reason }) => {
    const world = await createWorld({ provider });
    setConfigForTests({ ALLOW_LOCAL_RUNNER: allowLocal });
    const pull = await decide(world, { files: additiveFiles });

    expect(pull.latest.decision).toBe('INCOMPLETE');
    const run = await newestRun(pull);
    expect(run).toMatchObject({ runner: 'static_only', status: 'completed', runnerChecks: [] });
    expect(run.notes).toEqual([expect.stringMatching(reason)]);
    const open = (await evidenceOf(run)).filter((row) => row.executor === 'runner');
    expect(open.map((row) => [row.status, row.severity, row.required])).toEqual([
      ['not_run', 'high', true],
      ['not_run', 'high', true],
    ]);
    for (const row of open) expect(row.summary).toMatch(reason);
    expect(world.runner.dispatched).toEqual([]);
    expect(await jobsOf('validation.dispatch')).toEqual([]);
    expect((await tally(world)).events).toEqual({ 'readiness.decided': 1 });
    await expectConsistent(world);
  });

  it('never executes code from a fork', async () => {
    const world = await createWorld({ provider: 'github' });
    await connect(world.owner, 'github');
    const pull = await decide(world, { files: additiveFiles, fromFork: true });

    expect(world.runner.dispatched).toEqual([]);
    expect((await newestRun(pull)).notes).toEqual([expect.stringContaining('comes from a fork')]);
    expect(pull.latest.decision).toBe('INCOMPLETE');
    await expectConsistent(world);
  });

  it('does not ask for a runner when nothing has to be executed', async () => {
    const world = await createWorld();
    const withoutChecks = withConfig(apiFiles, (config) => ({ ...config, checks: {} }));
    world.source.addCommit(API, BASE, withoutChecks);
    const pull = await decide(world, { files: { ...withoutChecks, 'docs/notes.json': '{}' } });

    const run = await newestRun(pull);
    expect(run).toMatchObject({ runner: 'static_only', status: 'completed', notes: [] });
    expect(world.runner.dispatched).toEqual([]);
    expect(pull.pipelineState).toBe('reported');
    await expectConsistent(world);
  });
});

describe('environment variables', () => {
  const needsKey = withConfig(
    {
      ...apiFiles,
      'src/mail.ts':
        'export const mailKey = process.env.MAIL_API_KEY;\nif (!mailKey) throw new Error("MAIL_API_KEY is missing");\n',
    },
    (config) => ({
      ...config,
      env: {
        ...config.env,
        required: ['MONGODB_URI', 'MAIL_API_KEY'],
        environments: {
          preview: ['MONGODB_URI', 'MAIL_API_KEY'],
          production: ['MONGODB_URI', 'PORT', 'MAIL_API_KEY'],
        },
      },
    }),
  );

  it('compares with the names that are set at the hosting provider', async () => {
    const world = await createWorld();
    await connect(world.owner, 'vercel', { teamId: null, projects: { [API]: 'prj_api' } });
    fakes.vercel.envKeys.prj_api = {
      production: ['MONGODB_URI', 'PORT'],
      preview: ['MONGODB_URI', 'MAIL_API_KEY'],
      development: [],
    };
    const pull = await decide(world, { files: needsKey });

    const open = (await evidenceOf(await newestRun(pull))).filter(
      (row) => row.category === 'environment' && row.status === 'failed',
    );
    expect(JSON.stringify(open)).toContain('MAIL_API_KEY');
    expect(JSON.stringify(open)).toContain('production');
    await expectConsistent(world);
  });

  it('goes on without them and says so when the provider does not answer', async () => {
    const world = await createWorld();
    await connect(world.owner, 'vercel', { teamId: null, projects: { [API]: 'prj_api' } });
    fakes.vercel.error = upstreamError('vercel', 'The token is not valid', { status: 403 });
    const pull = await decide(world, { files: needsKey });

    expect((await analysisOf(await newestRun(pull))).limitations).toContainEqual(
      expect.stringMatching(/could not be read from Vercel.*The token is not valid/),
    );
    expect(pull.pipelineState).toBe('reported');
    await expectConsistent(world);
  });

  it('asks nobody when the repository is not mapped to a project', async () => {
    const world = await createWorld();
    await connect(world.owner, 'vercel', { teamId: null, projects: { [WEB]: 'prj_web' } });
    fakes.vercel.error = new Error('must not be asked');
    const pull = await decide(world, { files: needsKey });
    const { limitations } = await analysisOf(await newestRun(pull));
    expect(limitations.join(' ')).not.toContain('Vercel');
  });
});

describe('credentials in changed files', () => {
  const VALUE = ['sk', 'live', '9aF3kPq7Zt2Lw8Xe5Rb1Vn6C'].join('_');

  it('finds one in a file that no snapshot contains, and repeats its value nowhere', async () => {
    const world = await createWorld();
    const pull = await decide(world, {
      files: { ...additiveFiles, '.env.production': `STRIPE_SECRET_KEY=${VALUE}\n` },
    });

    const found = (await evidenceByKey(pull))[`secrets:${API}`];
    expect(found).toMatchObject({ status: 'failed', severity: 'critical', required: true });
    expect(JSON.stringify(found!.details)).toContain('.env.production');
    expect(pull.latest.decision).toBe('BLOCKED');
    for (const rows of await Promise.all([
      EvidenceRecord.find().lean(),
      ChangeAnalysis.find().lean(),
      ValidationRun.find().lean(),
      AuditLog.find().lean(),
      Job.find().lean(),
    ])) {
      expect(JSON.stringify(rows)).not.toContain(VALUE);
    }
    await expectConsistent(world);
  });

  it('reads one archive instead of hundreds of files, and still finds it', async () => {
    const world = await createWorld();
    const many = Object.fromEntries(
      Array.from({ length: 140 }, (_, i) => [
        `src/generated/part${i}.ts`,
        `export const n${i} = ${i};\n`,
      ]),
    );
    const single: string[] = [];
    const readFile = world.source.readFile.bind(world.source);
    world.source.readFile = async (repo, ref, path) => {
      single.push(path);
      return readFile(repo, ref, path);
    };
    const pull = await decide(world, {
      files: {
        ...apiFiles,
        ...many,
        'src/generated/client.ts': `export const key = '${VALUE}';\n`,
        'assets/logo.png': 'not really a picture',
      },
    });

    const found = (await evidenceByKey(pull))[`secrets:${API}`];
    expect(found!.status).toBe('failed');
    expect(JSON.stringify(found!.details)).toContain('src/generated/client.ts');
    expect(single).not.toContain('assets/logo.png');
    expect(single.length).toBeLessThan(10);
    await expectConsistent(world);
  });

  it('states it when a file cannot be read', async () => {
    const world = await createWorld();
    world.source.readFile = async () => {
      throw new Error('connection reset');
    };
    const pull = await decide(world, { files: additiveFiles });

    expect((await evidenceByKey(pull))[`secrets:${API}`]).toBeUndefined();
    expect((await analysisOf(await newestRun(pull))).limitations).toContainEqual(
      expect.stringContaining('were not searched for credentials'),
    );
    await expectConsistent(world);
  });
});

describe('the rules in bifrost.config.json', () => {
  it('warns when a pull request removes the check that it would fail', async () => {
    const world = await createWorld();
    const files = withConfig(additiveFiles, ({ checks, ...config }) => ({
      ...config,
      checks: { typecheck: checks.typecheck },
    }));
    const pull = await decide(world, { files });

    const warning = (await evidenceByKey(pull))[`manifest:${API}`];
    expect(warning).toMatchObject({
      status: 'warning',
      severity: 'high',
      required: false,
      source: { file: 'bifrost.config.json', baseSha: BASE, headSha: HEAD },
    });
    expect(warning!.summary).toContain('test');
    expect(pull.latest.decision).not.toBe('READY');
    await expectConsistent(world);
  });
});

describe('the graph of a report', () => {
  const node = (i: number): GraphNode => ({
    id: `module:${API}:src/m${i}.ts`,
    kind: 'module',
    label: `m${i}.ts`,
    repoKey: API,
    meta: {},
  });

  it('shows the parts nearest to the change when there are too many', () => {
    const nodes = Array.from({ length: 1_000 }, (_, i) => node(i));
    const impact: ImpactAnalysis = {
      changed: [{ nodeId: nodes[0]!.id, reason: 'file_modified', detail: '' }] as never,
      // A chain: every part depends on the one before it. The furthest ones come first here.
      impacted: nodes
        .map((n, i) => ({
          nodeId: n.id,
          distance: i,
          path: nodes.slice(0, i + 1).map((step) => step.id),
          via: [],
          confidence: 1,
        }))
        .reverse() as never,
      affectedComponents: [],
      limitations: [],
    };
    const graph = {
      nodes,
      edges: nodes.slice(1).map((n, i) => ({
        id: `e${i}`,
        from: n.id,
        to: nodes[i]!.id,
        kind: 'imports',
        confidence: 1,
        evidence: [],
      })),
    } as unknown as DependencyGraph;
    const shown = impactGraphOf(impact, graph, { nodes: [], edges: [] });

    expect(shown.graph.nodes.map((n) => n.id)).toEqual(nodes.slice(0, 400).map((n) => n.id));
    expect(shown.graph.edges).toHaveLength(399);
    expect(shown.limitations).toEqual([expect.stringMatching(/400 parts nearest.*600 more/)]);
  });
});

describe('storing an analysis', () => {
  const input = async (payload: string): Promise<AnalysisToStore> => {
    const world = await createWorld();
    const pullRequest = await pushPull(world, { files: additiveFiles });
    return {
      pullRequest,
      correlationId: `bifrost-${String(new Types.ObjectId())}`,
      trigger: 'manual',
      analysis: {
        baseSha: BASE,
        headSha: HEAD,
        changes: [],
        impact: { changed: [], impacted: [], affectedComponents: [], limitations: [payload] },
        impactGraph: { nodes: [], edges: [] },
        plan: { checks: [], unvalidatedNodeIds: [], notes: [] },
        contractChanges: [],
        limitations: [],
        snapshots: [],
        declaredCriticality: [],
        stats: { filesAnalysed: 0, repositories: 1, durationMs: 1 },
      },
      evidence: [],
      runner: 'static_only',
      runnerChecks: [],
      notes: [],
    };
  };

  it('explains an analysis that is too large for the database, and keeps nothing of it', async () => {
    await expect(storeAnalysis(await input('x'.repeat(15 * 1024 * 1024)))).rejects.toThrow(
      /Split it into smaller pull requests/,
    );
    expect(await ChangeAnalysis.countDocuments()).toBe(0);
    expect(await ValidationRun.countDocuments()).toBe(0);
  });

  it('removes what a process that died has left behind, and nothing else', async () => {
    const todo = await input('');
    const { organizationId, projectId, _id: pullRequestId } = todo.pullRequest;
    const kept = await storeAnalysis(todo);
    const left = new Types.ObjectId();
    const recent = new Types.ObjectId();
    const now = providers().now().getTime();
    for (const [_id, age] of [
      [left, 11 * 60_000],
      [recent, 60_000],
    ] as const) {
      await ChangeAnalysis.create({
        ...todo.analysis,
        _id,
        organizationId,
        projectId,
        pullRequestId,
        createdAt: new Date(now - age),
      });
    }
    const second = await storeAnalysis({ ...todo, correlationId: 'bifrost-second' });

    const ids = (await ChangeAnalysis.find().lean()).map((row) => String(row._id)).sort();
    expect(ids).toEqual([kept._id, recent, second._id].map(String).sort());
  });
});

describe('another organisation', () => {
  it('cannot lend its tokens or its variable names', async () => {
    const world = await createWorld({ provider: 'github' });
    const stranger = await loginAs('owner');
    await connect(stranger, 'github');
    await connect(stranger, 'vercel', { teamId: null, projects: { [API]: 'prj_api' } });
    fakes.vercel.error = new Error('must not be asked');
    const pull = await decide(world, { files: breakingFiles });

    expect((await newestRun(pull)).notes).toEqual([
      expect.stringContaining('No GitHub token is available'),
    ]);
    expect((await analysisOf(await newestRun(pull))).limitations.join(' ')).not.toContain('Vercel');
    expect((await tally(world)).evidence).toBe(RENAME_ROWS);
    await expectConsistent(world);
  });
});
