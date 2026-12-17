import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, Job, PullRequest, type IJob, type IPullRequest } from '../src/db/models';
import { claimNextJob, executeJob } from '../src/jobs/queue';
import { PermanentJobError } from '../src/jobs/types';
import { verifyAuditChain } from '../src/modules/audit/service';
import {
  handlePreviewDeployment,
  handlePullRequestClosed,
  handleRunnerCompleted,
  requestReassessment,
} from '../src/modules/pipeline/service';
import { GITHUB } from '../src/modules/pipeline/heads';
import {
  TINY_READ,
  TINY_ROWS,
  analyse,
  assessmentsOf,
  auditOf,
  connect,
  createWorld,
  decide,
  eventsOf,
  expectConsistent,
  jobsOf,
  newestRun,
  passTime,
  pushPull,
  reload,
  runsOf,
  settle,
  sha,
  startOver,
  tally,
  tinyAddition,
  tinyRename,
  withPreview,
  workDue,
  type World,
} from './pipeline.helpers';
import { fakes } from './setup';

/** Works until nothing is left. `work` does what is due, and time passes when all jobs wait. */
async function settleWith(work: () => Promise<unknown>): Promise<void> {
  for (let i = 0; i < 300; i++) {
    await work();
    const next = await Job.findOne({ status: 'queued' }).sort({ runAt: 1 }).lean<IJob>();
    if (!next) return;
    await passTime(Math.max(1, next.runAt.getTime() - Date.now() + 1));
  }
  throw new Error('The queue does not come to rest');
}

/** Two servers execute every job at the same time, as after a lease that ran out too early. */
const settleTwice = () =>
  settleWith(async () => {
    for (let job = await claimNextJob(); job; job = await claimNextJob()) {
      await Promise.all([executeJob(job), executeJob(job)]);
    }
  });

/** Four workers take whatever is next. */
const settleSideBySide = () =>
  settleWith(() => Promise.all([workDue(), workDue(), workDue(), workDue()]));

let world: World;

beforeEach(async () => {
  await startOver();
  world = await createWorld({ provider: 'github', code: 'tiny' });
  await connect(world.owner, 'github');
});

const started = async (files = tinyRename): Promise<IPullRequest> => {
  const pull = await pushPull(world, { files });
  await analyse(pull);
  return pull;
};

describe.each([
  ['two servers execute every job at the same time', settleTwice],
  ['four workers work side by side', settleSideBySide],
])('when %s', (_name, finish) => {
  it('an analysis leaves one result', async () => {
    const pull = await started();
    await finish();

    expect((await reload(pull)).latest.decision).toBe('BLOCKED');
    expect(await tally(world)).toEqual({
      analyses: 1,
      runs: ['completed'],
      evidence: TINY_ROWS,
      decisions: ['BLOCKED'],
      releases: 0,
      events: { 'pull_request.blocked': 1, 'readiness.decided': 1 },
      audit: { 'decision.recorded': 1, 'validation.started': 1 },
      explanations: 1,
    });
    expect(world.runner.dispatched).toHaveLength(1);
    await expectConsistent(world);
  });

  it('a runner that refuses is reported once', async () => {
    world.runner.dispatchError = new PermanentJobError('The workflow file is missing.');
    const pull = await started(tinyAddition);
    await finish();

    expect((await reload(pull)).latest.decision).toBe('INCOMPLETE');
    expect(await tally(world)).toMatchObject({
      runs: ['failed'],
      evidence: TINY_ROWS,
      decisions: ['INCOMPLETE'],
      events: { 'readiness.decided': 1, 'validation.failed': 1 },
    });
    await expectConsistent(world);
  });

  it('an analysis that is given up is reported once', async () => {
    const pull = await started();
    world.source.unavailable.set(world.api.repoKey, new PermanentJobError('gone for good'));
    await finish();

    expect(await reload(pull)).toMatchObject({
      pipelineState: 'failed',
      pipelineError: expect.stringContaining('gone for good'),
    });
    expect(await tally(world)).toMatchObject({
      analyses: 0,
      runs: [],
      events: { 'validation.failed': 1 },
      audit: { 'pipeline.failed': 1, 'validation.started': 1 },
    });
  });

  it('a preview is written into the evidence that waits for it, and assessed once', async () => {
    const files = withPreview(tinyAddition, [
      { path: '/api/users/1', method: 'GET', expectStatus: 200, expectJsonKeys: ['name'] },
    ]);
    fakes.fetchRoutes = [
      { prefix: 'https://preview.example.com', status: 200, body: { id: '1', name: 'Ada' } },
    ];
    const pull = await started(files);
    const report = () =>
      handlePreviewDeployment({
        repositoryId: String(world.api._id),
        sha: pull.headSha,
        url: 'https://preview.example.com',
        externalId: '991',
        environment: 'Preview',
        state: 'success',
        provider: 'vercel',
      });
    await Promise.all([report(), report(), finish()]);
    await finish();

    expect((await reload(pull)).latest.decision).toBe('READY');
    const { evidence, decisions } = await tally(world);
    expect(evidence).toBe(TINY_ROWS + 1);
    // Depending on who is faster there is a first decision without the preview, or none.
    expect(['READY', 'INCOMPLETE,READY']).toContain(decisions.join(','));
    await expectConsistent(world);
  });
});

describe('a decision whose execution stopped before its audit entry', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is recorded once by two executions that find it at the same time', async () => {
    world.runner.dispatchError = new PermanentJobError('The workflow file is missing.');
    // The execution that stores and shows the decision stops just before its audit entry.
    const create = AuditLog.create.bind(AuditLog);
    const crash = { done: false };
    vi.spyOn(AuditLog, 'create').mockImplementation(((entry: { action?: string }) => {
      if (crash.done || entry.action !== 'decision.recorded') return create(entry as never);
      crash.done = true;
      return Promise.reject(new Error('the process stopped here'));
    }) as never);
    const pull = await started(tinyAddition);
    for (let pauses = 0; !crash.done; pauses++) {
      expect(pauses).toBeLessThan(300);
      await workDue();
      const next = await Job.findOne({ status: 'queued' }).sort({ runAt: 1 }).lean<IJob>();
      if (crash.done || !next) break;
      await passTime(Math.max(1, next.runAt.getTime() - Date.now() + 1));
    }
    expect(crash.done).toBe(true);

    // From here on both copies of the job ask whether the decision is recorded, in every round.
    // Neither gets an answer before both have asked.
    const exists = AuditLog.exists.bind(AuditLog);
    let asking: Array<() => void> = [];
    vi.spyOn(AuditLog, 'exists').mockImplementation(((filter: { action?: string }) => {
      if (filter.action !== 'decision.recorded') return exists(filter as never);
      return new Promise<void>((answer) => {
        asking.push(answer);
        if (asking.length < 2) return;
        const both = asking;
        asking = [];
        for (const one of both) one();
      }).then(() => exists(filter as never));
    }) as never);
    await settleTwice();
    vi.restoreAllMocks();

    const [assessment, ...others] = await assessmentsOf(pull);
    expect(others).toEqual([]);
    const recorded = await auditOf(world, 'decision.recorded');
    expect(recorded.map((entry) => String(entry.metadata.assessmentId))).toEqual([
      String(assessment!._id),
    ]);
    expect(await verifyAuditChain(world.organizationId)).toMatchObject({ valid: true });
    await expectConsistent(world);
  });
});

describe('several requests for the same commit', () => {
  it('at the same moment start one analysis', async () => {
    const pull = await pushPull(world, { files: tinyRename });
    await Promise.all(Array.from({ length: 8 }, () => analyse(pull, 'webhook')));
    expect(await jobsOf('pr.analyse')).toHaveLength(1);
    await settle();

    expect(await tally(world)).toMatchObject({
      analyses: 1,
      runs: ['completed'],
      decisions: ['BLOCKED'],
      audit: { 'decision.recorded': 1, 'validation.started': 1 },
    });
    await expectConsistent(world);
  });

  it('while its checks run start again, and the first run is called off', async () => {
    world.runner.pendingPolls = 1_000;
    const pull = await started();
    await workDue();
    const [first] = await runsOf(pull);
    await analyse(pull, 'rerun');
    world.runner.pendingPolls = 0;
    await settle();

    const [old, current] = await runsOf(pull);
    expect(old).toMatchObject({ _id: first!._id, status: 'cancelled' });
    expect(current).toMatchObject({ status: 'completed', trigger: 'rerun' });
    expect(await tally(world)).toMatchObject({
      analyses: 2,
      evidence: TINY_READ + TINY_ROWS,
      decisions: ['BLOCKED'],
      events: { 'pull_request.blocked': 1, 'readiness.decided': 1 },
    });
    await expectConsistent(world);
  });

  it('after the decision give a second one, and the first stays until then', async () => {
    const pull = await decide(world, { files: tinyRename });
    const firstAssessment = pull.latest.assessmentId!;
    await analyse(pull, 'rerun');
    expect(await reload(pull)).toMatchObject({
      pipelineState: 'received',
      latest: { assessmentId: firstAssessment, decision: 'BLOCKED' },
    });
    await settle();

    const now = await reload(pull);
    expect(now.latest.decision).toBe('BLOCKED');
    expect(now.latest.assessmentId).not.toEqual(firstAssessment);
    expect(await tally(world)).toMatchObject({
      runs: ['completed', 'completed'],
      decisions: ['BLOCKED', 'BLOCKED'],
      events: { 'pull_request.blocked': 2, 'readiness.decided': 2 },
    });
    await expectConsistent(world);
  });

  it('are not lost when the analysis has just stopped looking at the pull request', async () => {
    const pull = await started();
    // The job has stored its run and has moved the pull request on, but it is not over yet.
    const job = (await claimNextJob())!;
    await executeJob(job);
    await Job.updateOne(
      { _id: job._id },
      { $set: { status: 'running', lockedUntil: new Date(Date.now() + 60_000) } },
    );
    await analyse(pull, 'rerun');
    const queued = await Job.find({ type: 'pr.analyse', status: 'queued' }).lean<IJob[]>();
    expect(queued.map((one) => one.dedupeKey)).toEqual([
      `analyse:${String(pull._id)}:${pull.headSha}:after:${String(job._id)}`,
    ]);
    await Job.updateOne({ _id: job._id }, { $set: { status: 'succeeded' } });
    await settle();

    expect((await runsOf(pull)).map((run) => run.status)).toEqual(['cancelled', 'completed']);
    expect((await reload(pull)).latest.decision).toBe('BLOCKED');
    await expectConsistent(world);
  });
});

describe('two reports of the same merge at the same moment', () => {
  it('make one release', async () => {
    const pull = await decide(world, { files: tinyAddition });
    const merge = () =>
      handlePullRequestClosed({
        pullRequestId: String(pull._id),
        merged: true,
        mergeSha: sha('merge'),
        closedAt: new Date('2026-12-10T10:00:00Z'),
        actor: GITHUB,
      });
    await Promise.all([merge(), merge(), merge(), merge()]);
    await merge();
    await settle();

    expect(await tally(world)).toMatchObject({
      releases: 1,
      events: { 'readiness.decided': 1, 'release.created': 1 },
      audit: { 'pull_request.closed': 1, 'release.created': 1 },
    });
    await expectConsistent(world);
  });
});

/** The same numbers for the same seed, so that a failure can be repeated. */
function randomOf(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
}

const SEEDS = process.env.PIPELINE_SEEDS
  ? process.env.PIPELINE_SEEDS.split(',').map(Number)
  : [1, 2, 3, 4, 5, 6];

describe('anything in any order', () => {
  it.each(SEEDS)('ends with the result for the last commit (seed %i)', async (seed) => {
    const random = randomOf(seed);
    const preview = [{ path: '/', method: 'GET', expectStatus: 200, expectJsonKeys: [] }];
    const versions = [withPreview(tinyRename, preview), withPreview(tinyAddition, preview)];
    fakes.fetchRoutes = [{ prefix: 'https://preview.example.com', status: 200, body: 'ok' }];
    const firstPush = Date.UTC(2026, 11, 2);
    let head = 0;
    let pull = await pushPull(world, {
      files: versions[0]!,
      headSha: sha('random-0'),
      eventAt: new Date(firstPush),
    });
    await analyse(pull, 'webhook');

    const steps: Array<() => Promise<unknown>> = [
      async () => {
        head += 1;
        pull = await pushPull(world, {
          files: versions[head % 2]!,
          headSha: sha(`random-${head}`),
          // Two pushes can be reported side by side, and their times say which one came first.
          eventAt: new Date(firstPush + head * 1_000),
        });
        await analyse(pull, 'webhook');
      },
      () => analyse(pull, 'rerun'),
      () => Promise.all([analyse(pull, 'webhook'), analyse(pull, 'rerun')]),
      async () => {
        const run = await newestRun(pull);
        if (!run) return;
        await handleRunnerCompleted({
          repositoryId: String(world.api._id),
          correlationId: run.correlationId,
          externalRunId: 1,
          conclusion: 'success',
          htmlUrl: 'https://github.com/acme/customer-api/actions/runs/1',
        });
      },
      () =>
        handlePreviewDeployment({
          repositoryId: String(world.api._id),
          sha: pull.headSha,
          url: 'https://preview.example.com',
          externalId: `deployment-${head}-${random(2)}`,
          environment: 'Preview',
          state: (['pending', 'success', 'failure', 'inactive'] as const)[random(4)]!,
          provider: 'vercel',
        }),
      () => requestReassessment(String(world.projectId)),
      () => passTime([500, 5_000, 40_000][random(3)]!),
      async () => {
        world.runner.pendingPolls = random(3);
      },
      workDue,
      () => Promise.all([workDue(), workDue(), workDue()]),
      async () => {
        const job = await claimNextJob();
        if (job) await Promise.all([executeJob(job), executeJob(job)]);
      },
    ];
    const inBackground: Array<Promise<unknown>> = [];
    for (let i = 0; i < 45; i++) {
      const step = steps[random(steps.length)]!();
      // Some steps begin before the one before them is over.
      if (random(3) === 0) inBackground.push(step);
      else await step;
    }
    await Promise.all(inBackground);
    pull = await reload(pull);
    world.runner.pendingPolls = 0;
    await handlePreviewDeployment({
      repositoryId: String(world.api._id),
      sha: pull.headSha,
      url: 'https://preview.example.com',
      externalId: 'the-last-one',
      environment: 'Preview',
      state: 'success',
      provider: 'vercel',
    });
    await settle();

    const dead = await Job.find({ status: 'dead' }).lean<IJob[]>();
    expect(dead.map((job) => [job.type, job.lastError])).toEqual([]);
    const now = (await PullRequest.findById(pull._id).lean<IPullRequest>())!;
    expect(now).toMatchObject({
      headSha: sha(`random-${head}`),
      pipelineState: 'reported',
      pipelineError: null,
      latest: { headSha: now.headSha, decision: head % 2 === 0 ? 'BLOCKED' : 'READY' },
    });
    const runs = await runsOf(pull);
    expect(runs.at(-1)!._id).toEqual(now.latest.validationRunId);
    expect(runs.filter((run) => !run.finishedAt)).toEqual([]);
    expect((await eventsOf(world)).length).toBeGreaterThan(0);
    await expectConsistent(world);
  });
});
