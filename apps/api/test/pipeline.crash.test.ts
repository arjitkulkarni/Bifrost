import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import type { IPullRequest } from '../src/db/models';
import { GITHUB } from '../src/modules/pipeline/heads';
import { handlePreviewDeployment, handlePullRequestClosed } from '../src/modules/pipeline/service';
import type { TestSession } from './helpers';
import { dieAt, listWrites, startAnotherServer } from './pipeline.crash';
import {
  analyse,
  assessmentsOf,
  connect,
  createWorld,
  decide,
  evidenceOf,
  expectConsistent,
  jobsOf,
  newestRun,
  pushPull,
  reload,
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

/**
 * A job runs at least once, so a server may die at any moment of it. Here it dies at every single
 * write, one after the other, and each time another server has to come to the same result as one
 * that was never interrupted: the same rows, the same numbers, and every event exactly once.
 */

interface Stage {
  world: World;
  pull: IPullRequest;
  /** What the server does that dies. The one that replaces it does the same again. */
  work: () => Promise<unknown>;
}

const LONG = 10 * 60_000;

/** A GitHub project of somebody who never logs in, because that takes the most time. */
async function createQuickWorld(): Promise<World> {
  await startOver();
  const owner = {
    userId: new Types.ObjectId(),
    organizationId: new Types.ObjectId(),
  } as TestSession;
  const world = await createWorld({ provider: 'github', code: 'tiny', owner });
  await connect(owner, 'github');
  return world;
}

/** Everything that has to be equal. Ids and times differ from one execution to the next. */
async function outcome({ world, pull }: Stage) {
  const run = await newestRun(pull);
  const { latest, pipelineState, pipelineError, githubState } = await reload(pull);
  return {
    tally: await tally(world),
    pull: { pipelineState, pipelineError, githubState },
    result: [latest.headSha, latest.decision, latest.riskScore, latest.impactCoveragePercent],
    run: [run.headSha, run.status, run.error, run.checksCompleted],
    evidence: (await evidenceOf(run)).map((r) => [r.evidenceId, r.key, r.status, r.title]),
  };
}

async function expectSameAfterEveryCrash(
  prepare: () => Promise<Stage>,
  check: (stage: Stage) => Promise<void>,
): Promise<void> {
  const calm = await prepare();
  const writes = await listWrites(calm.work);
  const expected = await outcome(calm);
  await expectConsistent(calm.world);
  await check(calm);

  const moments = writes.flatMap((name, i) => [
    { n: i + 1, isHalfWay: false },
    ...(name === 'insertMany' ? [{ n: i + 1, isHalfWay: true }] : []),
  ]);
  expect(moments.length).toBeGreaterThan(5);
  for (const { n, isHalfWay } of moments) {
    const stage = await prepare();
    const place = `${isHalfWay ? 'in the middle of' : 'before'} write ${n} of ${writes.length}`;
    expect(await dieAt(n, stage.work, { isHalfWay }), place).toBe(true);
    await startAnotherServer();
    await stage.work();
    expect(await outcome(stage), place).toEqual(expected);
    await expectConsistent(stage.world);
    await check(stage);
  }
}

describe('a server that dies at any moment', () => {
  it(
    'of an analysis with checks',
    () =>
      expectSameAfterEveryCrash(
        async () => {
          const world = await createQuickWorld();
          const pull = await pushPull(world, { files: tinyRename });
          await analyse(pull);
          return { world, pull, work: settle };
        },
        async ({ world, pull }) => {
          expect((await reload(pull)).latest.decision).toBe('BLOCKED');
          // The execution that was started first is found again and not started a second time,
          // unless the server died before it could know that there is one.
          expect(world.runner.dispatched.length).toBeLessThanOrEqual(2);
          // The decision is published, also when the server died while it told others about it.
          const [assessment] = await assessmentsOf(pull);
          expect((await jobsOf('github.publish')).at(-1)!.dedupeKey).toContain(
            `:decided:${String(assessment!._id)}:`,
          );
        },
      ),
    LONG,
  );

  it(
    'of an analysis whose runner fails',
    () =>
      expectSameAfterEveryCrash(
        async () => {
          const world = await createQuickWorld();
          world.runner.failure = 'The workflow was cancelled';
          const pull = await pushPull(world, { files: tinyAddition });
          await analyse(pull);
          return { world, pull, work: settle };
        },
        async ({ world }) => {
          expect((await tally(world)).events).toEqual({
            'readiness.decided': 1,
            'validation.failed': 1,
          });
        },
      ),
    LONG,
  );

  it(
    'of the request for a new commit while the checks of the last one run',
    () =>
      expectSameAfterEveryCrash(
        async () => {
          const world = await createQuickWorld();
          world.runner.pendingPolls = 1_000;
          await analyse(await pushPull(world, { files: tinyRename }));
          await workDue();
          world.runner.pendingPolls = 0;
          const pull = await pushPull(world, { files: tinyAddition, headSha: sha('head-2') });
          return {
            world,
            pull,
            // GitHub sends the event again, because the first delivery was not answered.
            work: async () => {
              if ((await reload(pull)).pipelineState === 'received') await analyse(pull, 'webhook');
              await settle();
            },
          };
        },
        async ({ world }) => {
          expect(await tally(world)).toMatchObject({
            runs: ['cancelled', 'completed'],
            decisions: ['READY'],
          });
        },
      ),
    LONG,
  );

  it(
    'of a preview check',
    () =>
      expectSameAfterEveryCrash(
        async () => {
          const world = await createQuickWorld();
          const files = withPreview(tinyAddition, [
            { path: '/api/users/1', method: 'GET', expectStatus: 200, expectJsonKeys: ['name'] },
          ]);
          fakes.fetchRoutes = [
            { prefix: 'https://preview.example.com', status: 200, body: { id: '1', name: 'Ada' } },
          ];
          const pull = await decide(world, { files });
          expect(pull.latest.decision).toBe('INCOMPLETE');
          return {
            world,
            pull,
            work: async () => {
              await handlePreviewDeployment({
                repositoryId: String(world.api._id),
                sha: pull.headSha,
                url: 'https://preview.example.com',
                externalId: '991',
                environment: 'Preview',
                state: 'success',
                provider: 'vercel',
              });
              await settle();
            },
          };
        },
        async ({ world }) => {
          expect((await tally(world)).decisions).toEqual(['INCOMPLETE', 'READY']);
        },
      ),
    LONG,
  );

  it(
    'of a merge while the checks run',
    () =>
      expectSameAfterEveryCrash(
        async () => {
          const world = await createQuickWorld();
          world.runner.pendingPolls = 1_000;
          const pull = await pushPull(world, { files: tinyRename });
          await analyse(pull);
          await workDue();
          const closedAt = new Date('2026-12-10T10:00:00Z');
          return {
            world,
            pull,
            work: async () => {
              await handlePullRequestClosed({
                pullRequestId: String(pull._id),
                merged: true,
                mergeSha: sha('merge'),
                closedAt,
                actor: GITHUB,
              });
              await settle();
            },
          };
        },
        async ({ world, pull }) => {
          expect(await tally(world)).toMatchObject({
            runs: ['cancelled'],
            releases: 1,
            events: { 'release.created': 1 },
            audit: { 'pull_request.closed': 1, 'release.created': 1 },
          });
          expect((await reload(pull)).pipelineError).toContain('was merged before its analysis');
        },
      ),
    LONG,
  );
});
