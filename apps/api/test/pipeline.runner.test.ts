import { beforeEach, describe, expect, it } from 'vitest';
import { runnerRequestSchema } from '@bifrost/shared';
import { Job, Repository, type IPullRequest, type IValidationRun } from '../src/db/models';
import { claimNextJob, executeJob } from '../src/jobs/queue';
import { PermanentJobError } from '../src/jobs/types';
import { handleRunnerCompleted } from '../src/modules/pipeline/service';
import type { RunnerDispatchInput } from '../src/providers/types';
import {
  API,
  HEAD,
  TINY_READ,
  TINY_ROWS,
  TYPECHECK,
  UNIT_TESTS,
  analyse,
  assessmentsOf,
  createWorld,
  decide,
  evidenceByKey,
  evidenceOf,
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
  workDue,
  type World,
} from './pipeline.helpers';

const MINUTE = 60_000;

let world: World;

beforeEach(async () => {
  await startOver();
  world = await createWorld({ code: 'tiny' });
});

/** Opens a pull request and works until its checks have been handed to a runner that is busy. */
async function startChecks(files = tinyAddition): Promise<IPullRequest> {
  world.runner.pendingPolls = 1_000;
  const pull = await pushPull(world, { files });
  await analyse(pull);
  await workDue();
  expect((await newestRun(pull)).status).toBe('running');
  return pull;
}

describe('handing the checks to the runner', () => {
  it('asks for the planned checks of exactly this commit, once', async () => {
    const pull = await startChecks();
    const run = await newestRun(pull);

    expect(world.runner.dispatched).toHaveLength(1);
    const [{ request, correlationId }] = world.runner.dispatched as [RunnerDispatchInput];
    expect(runnerRequestSchema.parse(request)).toEqual({
      protocolVersion: 1,
      runId: String(run._id),
      repoKey: API,
      headSha: HEAD,
      checks: [
        {
          checkId: TYPECHECK,
          kind: 'typecheck',
          command: 'npm run typecheck',
          required: true,
          timeoutSeconds: expect.any(Number),
        },
        {
          checkId: UNIT_TESTS,
          kind: 'unit_tests',
          command: 'npm test',
          testFiles: ['tests/app.test.ts'],
          required: true,
          timeoutSeconds: expect.any(Number),
        },
      ],
    });
    expect(run.runnerRequest).toEqual(request);
    expect(run.correlationId).toBe(correlationId);
    expect(run.deadlineAt!.getTime() - run.startedAt!.getTime()).toBe(30 * MINUTE);
    expect((await reload(pull)).pipelineState).toBe('validating');
    // What nobody has tested yet has no evidence, so nobody can take it for a result.
    expect(await evidenceOf(run)).toHaveLength(TINY_READ);
    expect(run).toMatchObject({ checksPlanned: TINY_ROWS, checksCompleted: TINY_READ });
  });

  it('asks what became of the first attempt before it starts a second one', async () => {
    const dispatch = world.runner.dispatch.bind(world.runner);
    // The workflow was started, and the answer got lost.
    world.runner.dispatch = async (input) => {
      await dispatch(input);
      throw new Error('socket hang up');
    };
    const poll = world.runner.poll.bind(world.runner);
    let questions = 0;
    world.runner.poll = async (input) => {
      questions += 1;
      return { ...(await poll(input)), externalRunId: 'found-by-its-name' };
    };
    const pull = await decide(world, { files: tinyAddition });

    expect(world.runner.dispatched).toHaveLength(1);
    expect(questions).toBeGreaterThan(0);
    expect((await newestRun(pull)).externalRunId).toBe('found-by-its-name');
    expect(pull.latest.decision).toBe('READY');
    expect((await tally(world)).runs).toEqual(['completed']);
    await expectConsistent(world);
  });

  it('starts again when the first attempt has not reached the runner', async () => {
    world.runner.dispatchError = new Error('connect ETIMEDOUT');
    world.runner.pendingPolls = 1;
    const pull = await pushPull(world, { files: tinyAddition });
    await analyse(pull);
    await workDue();
    expect((await newestRun(pull)).status).toBe('running');
    expect(world.runner.dispatched).toHaveLength(0);

    world.runner.dispatchError = null;
    await settle();
    expect(world.runner.dispatched).toHaveLength(1);
    expect((await reload(pull)).latest.decision).toBe('READY');
    await expectConsistent(world);
  });

  it('keeps what was read in the code when the runner refuses for good', async () => {
    const reason = 'The workflow bifrost-validate.yml does not exist on main. Add it there.';
    world.runner.dispatchError = new PermanentJobError(reason);
    const pull = await decide(world, { files: tinyRename });

    expect(pull).toMatchObject({ pipelineState: 'reported', latest: { decision: 'BLOCKED' } });
    expect(await newestRun(pull)).toMatchObject({ status: 'failed', error: reason });
    const evidence = await evidenceByKey(pull);
    for (const key of [TYPECHECK, UNIT_TESTS]) {
      expect(evidence[key]).toMatchObject({ status: 'not_run', summary: reason });
    }
    expect((await tally(world)).events).toEqual({
      'pull_request.blocked': 1,
      'readiness.decided': 1,
      'validation.failed': 1,
    });
    const failed = (await eventsOf(world)).find((event) => event.type === 'validation.failed');
    expect(failed!.data).toMatchObject({
      runStatus: 'failed',
      error: reason,
      failedChecks: [],
      repository: API,
      headSha: HEAD,
    });
    expect((await jobsOf('validation.dispatch')).map((job) => job.status)).toEqual(['succeeded']);
    await expectConsistent(world);
  });

  it('notices that the runner was switched off after the analysis', async () => {
    const pull = await pushPull(world, { files: tinyAddition });
    await analyse(pull);
    await executeJob((await claimNextJob())!);
    expect((await newestRun(pull)).status).toBe('queued');
    await Repository.updateOne({ _id: world.api._id }, { $set: { 'runner.mode': 'none' } });
    await settle();

    expect(world.runner.dispatched).toHaveLength(0);
    expect((await newestRun(pull)).error).toContain(`No runner is set up for ${API}`);
    expect((await reload(pull)).latest.decision).toBe('INCOMPLETE');
    await expectConsistent(world);
  });
});

describe('waiting for the runner', () => {
  it('asks again after a pause that grows from 5 to 30 seconds', async () => {
    const pull = await startChecks();
    const pauses: number[] = [];
    for (let i = 0; i < 24; i++) {
      const next = (await Job.findOne({ type: 'validation.poll', status: 'queued' }).lean())!;
      const wait = next.runAt.getTime() - Date.now();
      pauses.push(Math.round(wait / 1_000));
      await passTime(wait + 50);
      await workDue();
    }
    expect(pauses[0]).toBe(5);
    expect(pauses).toEqual([...pauses].sort((a, b) => a - b));
    expect(pauses.at(-1)).toBe(30);
    expect(await jobsOf('validation.poll')).toHaveLength(1);

    world.runner.pendingPolls = 0;
    await settle();
    expect((await reload(pull)).latest.decision).toBe('READY');
    await expectConsistent(world);
  });

  it('gives up after the time limit and says so for every check', async () => {
    const pull = await startChecks();
    await settle();

    const run = await newestRun(pull);
    const error = 'The runner sent no result within 30 minutes';
    expect(run).toMatchObject({ status: 'timed_out', error });
    const evidence = await evidenceByKey(pull);
    for (const key of [TYPECHECK, UNIT_TESTS]) {
      expect(evidence[key]).toMatchObject({ status: 'not_run', summary: `${error}.` });
    }
    expect((await reload(pull)).latest.decision).toBe('INCOMPLETE');
    expect((await tally(world)).events).toEqual({
      'readiness.decided': 1,
      'validation.failed': 1,
    });
    await expectConsistent(world);
  });

  it('accepts a result that is there at the last look', async () => {
    const pull = await startChecks();
    await passTime(31 * MINUTE);
    world.runner.pendingPolls = 0;
    await settle();

    expect((await newestRun(pull)).status).toBe('completed');
    expect((await reload(pull)).latest.decision).toBe('READY');
    await expectConsistent(world);
  });

  it('keeps waiting when the runner cannot be reached for a while', async () => {
    const pull = await startChecks();
    world.runner.pollError = new Error('getaddrinfo ENOTFOUND api.github.com');
    for (let i = 0; i < 5; i++) {
      await passTime(30_000);
      await workDue();
    }
    expect((await newestRun(pull)).status).toBe('running');

    world.runner.pollError = null;
    world.runner.pendingPolls = 0;
    await settle();
    expect((await reload(pull)).latest.decision).toBe('READY');
    await expectConsistent(world);
  });

  it('passes on the reason of a runner that failed, without the secret in it', async () => {
    const pull = await startChecks();
    world.runner.failure =
      'The workflow was cancelled. Log: https://bot:hunter2hunter2@ci.example.test/1';
    await settle();

    const run = await newestRun(pull);
    expect(run.status).toBe('failed');
    expect(run.error).toContain('The workflow was cancelled.');
    const stored = JSON.stringify([run, await evidenceOf(run), await eventsOf(world)]);
    expect(stored).not.toContain('hunter2');
    expect((await evidenceByKey(pull))[TYPECHECK]!.summary).toContain('was cancelled');
    expect((await reload(pull)).latest.decision).toBe('INCOMPLETE');
    await expectConsistent(world);
  });
});

describe('the report of GitHub that a workflow has ended', () => {
  const completed = (run: IValidationRun, repositoryId = String(world.api._id)) =>
    handleRunnerCompleted({
      repositoryId,
      correlationId: run.correlationId,
      externalRunId: 4711,
      conclusion: 'success',
      htmlUrl: 'https://github.com/acme/customer-api/actions/runs/4711',
    });

  it('makes the result visible at once, and only once', async () => {
    const pull = await startChecks();
    world.runner.pendingPolls = 0;
    const run = await newestRun(pull);
    const reports = await Promise.all([completed(run), completed(run), completed(run)]);
    expect(reports).toEqual([true, true, true]);
    expect(await jobsOf('validation.ingest')).toHaveLength(1);
    await workDue();

    expect((await reload(pull)).latest.decision).toBe('READY');
    // The job that was waiting finds the run finished, and so does a repeated report.
    await settle();
    expect(await completed(run)).toBe(true);
    await settle();
    expect(await tally(world)).toMatchObject({
      runs: ['completed'],
      evidence: TINY_ROWS,
      decisions: ['READY'],
      events: { 'readiness.decided': 1 },
    });
    expect(await jobsOf('validation.ingest')).toHaveLength(1);
    await expectConsistent(world);
  });

  it('does not decide which execution counts', async () => {
    const pull = await startChecks();
    const run = await newestRun(pull);
    await completed(run);
    // The number that the start returned stays. Another one could belong to a copied workflow.
    expect((await newestRun(pull)).externalRunId).toBe(`fake-${String(run._id)}`);
  });

  it('goes on waiting when the results cannot be fetched yet', async () => {
    const pull = await startChecks();
    await completed(await newestRun(pull));
    await workDue();
    expect((await newestRun(pull)).status).toBe('running');
    expect(await jobsOf('validation.poll')).toHaveLength(1);

    world.runner.pendingPolls = 0;
    await settle();
    expect((await reload(pull)).latest.decision).toBe('READY');
    await expectConsistent(world);
  });

  it('changes nothing for another repository or an unknown run', async () => {
    const pull = await startChecks();
    const run = await newestRun(pull);
    const stranger = await createWorld({ code: 'tiny' });

    expect(await completed(run, String(world.web._id))).toBe(false);
    expect(await completed(run, String(stranger.api._id))).toBe(false);
    expect(await completed({ ...run, correlationId: 'bifrost-unknown' })).toBe(false);
    expect(await jobsOf('validation.ingest')).toEqual([]);
  });
});

describe('a new commit while the checks of the last one run', () => {
  it('stops the old run quietly and reports only about the new commit', async () => {
    const old = await startChecks(tinyRename);
    const oldRun = await newestRun(old);
    const pull = await pushPull(world, { files: tinyAddition, headSha: sha('head-2') });
    await analyse(pull, 'webhook');
    expect((await runsOf(pull))[0]).toMatchObject({
      status: 'cancelled',
      error: 'Stopped, because a newer analysis of this pull request was started',
      finishedAt: expect.any(Date),
    });

    world.runner.pendingPolls = 0;
    // The answer of the old execution arrives all the same.
    await handleRunnerCompleted({
      repositoryId: String(world.api._id),
      correlationId: oldRun.correlationId,
      externalRunId: 1,
      conclusion: 'success',
      htmlUrl: 'https://github.com/acme/customer-api/actions/runs/1',
    });
    await settle();

    expect(await reload(pull)).toMatchObject({
      headSha: sha('head-2'),
      pipelineState: 'reported',
      latest: { headSha: sha('head-2'), decision: 'READY' },
    });
    expect(await tally(world)).toEqual({
      analyses: 2,
      runs: ['cancelled', 'completed'],
      evidence: TINY_READ + TINY_ROWS,
      decisions: ['READY'],
      releases: 0,
      events: { 'readiness.decided': 1 },
      audit: { 'decision.recorded': 1, 'validation.started': 2 },
      explanations: 1,
    });
    expect((await assessmentsOf(pull)).map((a) => a.headSha)).toEqual([sha('head-2')]);
    await expectConsistent(world);
  });

  it('is noticed by the jobs of the old run, even before anybody asks for a new analysis', async () => {
    const pull = await startChecks();
    await pushPull(world, { files: tinyRename, headSha: sha('head-2') });
    world.runner.pendingPolls = 0;
    await settle();

    expect((await runsOf(pull)).map((run) => [run.status, run.error])).toEqual([
      ['cancelled', expect.stringContaining('has a newer commit')],
    ]);
    expect(await tally(world)).toMatchObject({ decisions: [], events: {}, evidence: TINY_READ });
  });
});
