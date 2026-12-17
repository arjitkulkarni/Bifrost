import { beforeEach, describe, expect, it } from 'vitest';
import type { ContractChange } from '@bifrost/engine';
import {
  ChangeAnalysis,
  EvidenceRecord,
  Repository,
  ValidationRun,
  type IChangeAnalysis,
} from '../src/db/models';
import { getJobHandler } from '../src/jobs/registry';
import { upstreamError } from '../src/lib/errors';
import { requestAnalysis } from '../src/modules/pipeline/service';
import {
  API,
  BASE,
  HEAD,
  RENAME_KEYS,
  RENAME_ROWS,
  WEB,
  WEB_MAIN,
  additiveFiles,
  analyse,
  analysisOf,
  apiFiles,
  assessmentsOf,
  breakingFiles,
  compatibleFiles,
  createWorld,
  decide,
  evidenceByKey,
  evidenceOf,
  eventsOf,
  expectConsistent,
  jobsOf,
  lineOf,
  newestRun,
  phoneFiles,
  pushPull,
  reload,
  settle,
  sha,
  startOver,
  tally,
  webFiles,
  workDue,
} from './pipeline.helpers';

const ONE_USER = `contract:GET /api/users/:param:${WEB}/src/api/users.ts`;
const ALL_USERS = `contract:GET /api/users:${WEB}/src/api/users.ts`;
const SERVICE = 'src/services/userService.ts';
const CARD = 'src/components/UserCard.tsx';

beforeEach(startOver);

describe('what the comparison of two repositories finds', () => {
  it('blocks a rename that another repository still reads, although every check passed', async () => {
    const world = await createWorld();
    const pull = await decide(world, { files: breakingFiles });

    expect(pull).toMatchObject({
      pipelineState: 'reported',
      pipelineError: null,
      latest: { decision: 'BLOCKED', headSha: HEAD },
    });
    const run = await newestRun(pull);
    const rows = await evidenceOf(run);
    const runnerRows = rows.filter((row) => row.executor === 'runner');
    expect(runnerRows.map((row) => row.status)).toEqual(['passed', 'passed', 'passed']);

    // Both ends of the break: the line that stopped sending the field, and the lines that read it.
    const evidence = await evidenceByKey(pull);
    for (const key of [ONE_USER, ALL_USERS]) {
      expect(evidence[key]).toMatchObject({
        status: 'failed',
        severity: 'critical',
        required: true,
        source: {
          repoKey: API,
          file: SERVICE,
          line: lineOf(breakingFiles, SERVICE, 'fullName: string;'),
          headSha: HEAD,
        },
      });
    }
    const [read] = evidence[ONE_USER]!.details.missingReads as Array<{ locations: object[] }>;
    expect(read!.locations).toContainEqual(
      expect.objectContaining({ repoKey: WEB, file: CARD, line: lineOf(webFiles, CARD, '<h1') }),
    );

    const [assessment] = await assessmentsOf(pull);
    expect(assessment!.gates.filter((gate) => !gate.passed)).toMatchObject([
      { gateId: 'breaking-contract', evidenceIds: ['E-001', 'E-002'] },
    ]);
    expect(assessment!.decisionReasons.join(' ')).toContain('E-001');

    expect(rows.map((row) => row.key)).toEqual(RENAME_KEYS);
    expect(await tally(world)).toEqual({
      analyses: 1,
      runs: ['completed'],
      evidence: RENAME_ROWS,
      decisions: ['BLOCKED'],
      releases: 0,
      events: { 'pull_request.blocked': 1, 'readiness.decided': 1 },
      audit: { 'decision.recorded': 1, 'validation.started': 1 },
      explanations: 1,
    });
    await expectConsistent(world);
  });

  it('does not block the version that keeps the old field', async () => {
    const world = await createWorld();
    const pull = await decide(world, { files: compatibleFiles });

    expect(pull.latest.decision).toBe('READY_WITH_WARNINGS');
    const evidence = await evidenceByKey(pull);
    expect(evidence[ONE_USER]!.status).toBe('passed');
    expect(evidence[ALL_USERS]!.status).toBe('passed');
    expect((await tally(world)).events).toEqual({ 'readiness.decided': 1 });
    await expectConsistent(world);
  });

  it('is ready when a field is added that nobody reads yet', async () => {
    const world = await createWorld();
    const pull = await decide(world, { files: additiveFiles });

    expect(pull.latest.decision).toBe('READY');
    await expectConsistent(world);
  });

  it('blocks a web app that starts to read a field the API has never sent', async () => {
    const world = await createWorld();
    const pull = await decide(world, {
      repository: world.web,
      files: phoneFiles,
      headBranch: 'phone-number',
    });

    expect(pull.latest.decision).toBe('BLOCKED');
    const failed = (await evidenceOf(await newestRun(pull))).filter((r) => r.status === 'failed');
    expect(failed.map((row) => row.category)).toContain('api_contract');
    expect(JSON.stringify(failed)).toContain('phone');
    await expectConsistent(world);
  });

  it('compares with the commit the branch started from, not with the base branch of today', async () => {
    const world = await createWorld();
    // After the pull request was started, the API got another endpoint, and the web app uses it.
    const routes = 'src/routes/users.ts';
    const newer = sha('api-main-2');
    const invoices = [
      "usersRouter.get('/:id/invoices', async (_req, res) => {",
      "  res.json({ total: 1, currency: 'EUR' });",
      '});',
    ].join('\n');
    const client = [
      "import { getJson } from '../lib/http.ts';",
      'interface Invoices { total: number; currency: string }',
      'export async function invoiceTotal(id: string): Promise<number> {',
      '  const invoices = await getJson<Invoices>(`/api/users/${id}/invoices`);',
      '  return invoices.total;',
      '}',
    ].join('\n');
    world.source
      .addCommit(API, newer, { ...apiFiles, [routes]: `${apiFiles[routes]}\n${invoices}\n` }, [
        'main',
      ])
      .addCommit(WEB, sha('web-main-2'), { ...webFiles, 'src/api/invoices.ts': client }, ['main']);

    // Without knowing where it started, the missing endpoint looks like the work of this branch.
    const naive = await decide(world, { files: additiveFiles, baseSha: newer });
    const removed = ({ contractChanges }: IChangeAnalysis) =>
      (contractChanges as ContractChange[]).filter(({ change }) => change === 'removed');
    expect(removed(await analysisOf(await newestRun(naive)))).toMatchObject([
      { path: '/api/users/:param/invoices' },
    ]);
    expect(naive.latest.decision).toBe('BLOCKED');

    world.source.setMergeBase(API, newer, sha('head-2'), BASE);
    const pull = await decide(world, {
      files: additiveFiles,
      baseSha: newer,
      number: 185,
      headSha: sha('head-2'),
      headBranch: 'member-since',
    });
    const analysis = await analysisOf(await newestRun(pull));
    expect(analysis.baseSha).toBe(BASE);
    expect(removed(analysis)).toEqual([]);
    expect(analysis.changes.map((change) => change.path)).toEqual([
      'src/services/userService.ts',
      'tests/users.test.ts',
    ]);
    expect(pull.baseSha).toBe(newer);
    expect(pull.latest.decision).toBe('READY');
    await expectConsistent(world);
  });
});

describe('what is stored with an analysis', () => {
  it('records which code was read and which criticality it declares', async () => {
    const world = await createWorld();
    const pull = await decide(world, { files: breakingFiles });
    const run = await newestRun(pull);
    const analysis = await analysisOf(run);

    expect(analysis.snapshots).toEqual([
      { repositoryId: world.api._id, repoKey: API, branch: 'rename-full-name', sha: HEAD },
      { repositoryId: world.web._id, repoKey: WEB, branch: 'main', sha: WEB_MAIN },
    ]);
    expect(analysis.declaredCriticality).toEqual([
      { nodeId: `component:${API}:api`, criticality: 'high' },
      { nodeId: `component:${WEB}:web`, criticality: 'high' },
    ]);
    expect(analysis.changes).toContainEqual({
      repoKey: API,
      path: SERVICE,
      status: 'modified',
      additions: 0,
      deletions: 0,
      componentNodeId: `component:${API}:api`,
    });
    expect(analysis.stats).toMatchObject({ repositories: 2 });
    expect(analysis.stats.filesAnalysed).toBeGreaterThan(10);

    const shown = new Set(analysis.impactGraph.nodes.map((node) => node.id));
    for (const { nodeId, path } of analysis.impact.impacted) {
      for (const id of [nodeId, ...path]) expect(shown).toContain(id);
    }
    for (const { from, to } of analysis.impactGraph.edges) {
      expect(shown).toContain(from);
      expect(shown).toContain(to);
    }
    expect(run).toMatchObject({
      organizationId: world.organizationId,
      projectId: world.projectId,
      trigger: 'manual',
      runner: 'local',
      checksPlanned: RENAME_ROWS,
      checksCompleted: RENAME_ROWS,
      error: null,
    });
  });

  it('numbers what was read in the code first, in the order of the keys', async () => {
    const world = await createWorld();
    const pull = await decide(world, { files: breakingFiles });
    const rows = await evidenceOf(await newestRun(pull));

    const readKeys = rows.filter((row) => row.executor === 'static').map((row) => row.key);
    expect(readKeys).toEqual([...readKeys].sort());
    expect(rows.slice(0, readKeys.length).map((row) => row.key)).toEqual(readKeys);
    expect(rows.map((row) => row.evidenceId)).toEqual(
      rows.map((_, i) => `E-${String(i + 1).padStart(3, '0')}`),
    );
  });

  it('keeps the part of the removed code that the report is about', async () => {
    const world = await createWorld();
    const { [SERVICE]: service, ...rest } = apiFiles;
    const moved = {
      ...rest,
      'src/services/accounts.ts': service!,
      'src/routes/users.ts': apiFiles['src/routes/users.ts']!.replace('userService', 'accounts'),
    };
    const pull = await decide(world, { files: moved });
    const { impactGraph, changes } = await analysisOf(await newestRun(pull));

    const gone = impactGraph.nodes.find((node) => node.id === `module:${API}:${SERVICE}`);
    expect(gone?.meta).toMatchObject({ removed: true });
    expect(changes.find((change) => change.path === SERVICE)).toMatchObject({
      status: 'removed',
      componentNodeId: `component:${API}:api`,
    });
    await expectConsistent(world);
  });
});

describe('a repository that cannot be read', () => {
  it('leaves the decision open when a possible consumer could not be checked', async () => {
    const world = await createWorld();
    world.source.unavailable.set(
      WEB,
      upstreamError('github', 'Not Found https://x:ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@h/', {
        status: 404,
      }),
    );
    const pull = await decide(world, { files: breakingFiles });

    expect(pull.latest.decision).toBe('INCOMPLETE');
    const run = await newestRun(pull);
    const gap = (await evidenceOf(run)).find((row) => row.key === `impact:load:${WEB}`);
    expect(gap).toMatchObject({
      category: 'impact',
      status: 'unknown',
      severity: 'high',
      required: true,
      executor: 'static',
    });
    expect(gap!.summary).toContain(WEB);
    expect(JSON.stringify(gap)).not.toContain('ghp_');

    const analysis = await analysisOf(run);
    expect(analysis.snapshots.find((snapshot) => snapshot.repoKey === WEB)!.sha).toBeNull();
    expect(analysis.stats.repositories).toBe(1);
    for (const limitations of [analysis.limitations, analysis.impact.limitations]) {
      expect(limitations.filter((text) => text.includes(WEB))).toHaveLength(1);
    }
    // The checks of the own repository ran all the same.
    expect(world.runner.dispatched).toHaveLength(1);
    expect((await tally(world)).events).toEqual({ 'readiness.decided': 1 });
    await expectConsistent(world);
  });

  it('asks a second time after a short interruption', async () => {
    const world = await createWorld();
    world.source.unavailable.set(WEB, new Error('socket hang up'));
    const pull = await pushPull(world, { files: breakingFiles });
    await analyse(pull);
    const timer = setTimeout(() => world.source.unavailable.delete(WEB), 250);
    await settle();
    clearTimeout(timer);

    expect((await reload(pull)).latest.decision).toBe('BLOCKED');
    await expectConsistent(world);
  });

  it('tries again later when the own repository does not answer', async () => {
    const world = await createWorld();
    const pull = await pushPull(world, { files: breakingFiles });
    world.source.unavailable.set(API, upstreamError('github', 'Bad gateway', { status: 502 }));
    await analyse(pull);
    await workDue();

    expect(await reload(pull)).toMatchObject({ pipelineState: 'analysing', pipelineError: null });
    expect(await tally(world)).toMatchObject({ analyses: 0, runs: [], evidence: 0 });

    world.source.unavailable.clear();
    await settle();
    expect((await reload(pull)).latest.decision).toBe('BLOCKED');
    expect(await tally(world)).toMatchObject({
      analyses: 1,
      runs: ['completed'],
      evidence: RENAME_ROWS,
    });
    await expectConsistent(world);
  });

  it('stops at once, and says what to do, when trying again cannot help', async () => {
    const world = await createWorld();
    const pull = await pushPull(world, { files: breakingFiles });
    world.source.unavailable.set(API, upstreamError('github', 'Not Found', { status: 404 }));
    await analyse(pull);
    await workDue();

    const failed = await reload(pull);
    expect(failed.pipelineState).toBe('failed');
    expect(failed.pipelineError).toContain(API);
    expect(failed.pipelineError).toMatch(/run the analysis again\.$/);
    expect((await jobsOf('pr.analyse')).map(({ status, attempts }) => [status, attempts])).toEqual([
      ['dead', 1],
    ]);
    expect(await tally(world)).toEqual({
      analyses: 0,
      runs: [],
      evidence: 0,
      decisions: [],
      releases: 0,
      events: { 'validation.failed': 1 },
      audit: { 'pipeline.failed': 1, 'validation.started': 1 },
      explanations: 0,
    });
  });

  it('fails with the reason when the repository was disconnected meanwhile', async () => {
    const world = await createWorld();
    const pull = await pushPull(world, { files: breakingFiles });
    await analyse(pull);
    await Repository.deleteOne({ _id: world.api._id });
    await settle();

    expect((await reload(pull)).pipelineError).toBe(
      `${API} is no longer connected. Connect the repository again to analyse its pull requests. When that is solved, run the analysis again.`,
    );
  });
});

describe('work that nobody needs any more', () => {
  it('reads nothing for a commit that has been replaced', async () => {
    const world = await createWorld();
    const pull = await pushPull(world, { files: breakingFiles });
    await analyse(pull);
    await pushPull(world, { files: additiveFiles, headSha: sha('head-2') });
    await workDue();

    expect(await tally(world)).toMatchObject({ analyses: 0, runs: [], evidence: 0, decisions: [] });
    expect(await reload(pull)).toMatchObject({ headSha: sha('head-2'), pipelineState: 'received' });
  });

  it('stores nothing when the commit is replaced while it is being read', async () => {
    const world = await createWorld();
    const pull = await pushPull(world, { files: breakingFiles });
    await analyse(pull);
    const read = world.source.mergeBase.bind(world.source);
    world.source.mergeBase = async (...args) => {
      await pushPull(world, { files: additiveFiles, headSha: sha('head-2') });
      return read(...args);
    };
    await workDue();

    expect(await tally(world)).toMatchObject({ analyses: 0, runs: [], evidence: 0 });
    expect((await jobsOf('pr.analyse')).map((job) => job.status)).toEqual(['succeeded']);
  });

  it('compares again when the pull request gets another base meanwhile', async () => {
    const world = await createWorld();
    const pull = await pushPull(world, { files: breakingFiles });
    const release = sha('api-release');
    // On this base the field has been renamed already, so this branch changes no contract.
    world.source.addCommit(API, release, breakingFiles, ['release']);
    const read = world.source.mergeBase.bind(world.source);
    let reads = 0;
    world.source.mergeBase = async (...args) => {
      if (reads++ === 0) await pushPull(world, { files: breakingFiles, baseSha: release });
      return read(...args);
    };
    await analyse(pull);
    await settle();

    expect(reads).toBe(2);
    const run = await newestRun(pull);
    expect((await analysisOf(run)).baseSha).toBe(release);
    expect((await analysisOf(run)).changes).toEqual([]);
    expect(await tally(world)).toMatchObject({ analyses: 1, runs: ['completed'] });
    await expectConsistent(world);
  });

  it('ignores pull requests it does not know', async () => {
    const world = await createWorld();
    await requestAnalysis({
      pullRequestId: '6b2187ee89a334726a59d168',
      headSha: HEAD,
      trigger: 'manual',
    });
    await getJobHandler('pr.analyse')!(
      { pullRequestId: '6b2187ee89a334726a59d168', headSha: HEAD, trigger: 'manual' } as never,
      { jobId: '6b2187ee89a334726a59d169', attempt: 1, deadline: new Date() },
    );
    expect(await jobsOf('pr.analyse')).toEqual([]);
    expect(await tally(world)).toMatchObject({ analyses: 0, runs: [], audit: {} });
  });
});

describe('tenancy', () => {
  it('never mixes the repositories of two organisations', async () => {
    const world = await createWorld();
    const other = await createWorld();
    const theirs = await decide(other, { files: compatibleFiles, headSha: sha('theirs') });
    const ours = await decide(world, { files: breakingFiles });

    expect([ours.latest.decision, theirs.latest.decision]).toEqual([
      'BLOCKED',
      'READY_WITH_WARNINGS',
    ]);
    for (const [pull, { organizationId }] of [
      [ours, world],
      [theirs, other],
    ] as const) {
      const foreign = { pullRequestId: pull._id, organizationId: { $ne: organizationId } };
      expect(await EvidenceRecord.countDocuments(foreign)).toBe(0);
      expect(await ValidationRun.countDocuments(foreign)).toBe(0);
      expect(await ChangeAnalysis.countDocuments(foreign)).toBe(0);
    }
    expect((await eventsOf(other)).map((event) => event.type)).toEqual(['readiness.decided']);
    await expectConsistent(world);
    await expectConsistent(other);
  });
});
