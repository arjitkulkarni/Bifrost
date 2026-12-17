import { expect, type Mock } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { AuditLog, Job, PullRequest, type IPullRequest } from '../src/db/models';
import { enqueue } from '../src/jobs/queue';
import type { PullRequestClosedInput, RequestAnalysisInput } from '../src/modules/pipeline/service';
import type { Fakes } from './fakes';
import { client, resetDatabase, type TestSession } from './helpers';
import {
  BLOCKED,
  createStage,
  join,
  reload,
  sha,
  storeRun,
  type Stage,
} from './pullRequests.fixtures';
import { resetFakes } from './setup';

/**
 * Starting, repeating and ending an analysis by hand, with one repository on GitHub and one on disk.
 * The pipeline is replaced by two functions that do to the database what its contract says, so the
 * tests show what it is asked for. Replacing it takes a `vi.mock` in the test file itself.
 */

export let fakes: Fakes;
export let github: Stage;
export let local: Stage;
export let dev: TestSession;
export let localDev: TestSession;

export const BASE = sha('base');
export const HEAD = sha('head-1');
export const NEXT = sha('head-2');

/** For `beforeAll`. */
export async function setTheStage(): Promise<void> {
  await resetDatabase();
  github = await createStage();
  dev = await join(github, 'developer', 'dev');
  local = await createStage({ provider: 'local', fullName: 'local/customer-api' });
  localDev = await join(local, 'developer', 'lou');
}

/** For `beforeEach`: no pull requests, the branches as they were, and a pipeline that was not asked. */
export async function startOver(
  pipeline: Record<'requestAnalysis' | 'handlePullRequestClosed', Mock>,
): Promise<void> {
  await Promise.all([PullRequest.deleteMany({}), Job.deleteMany({})]);
  setConfigForTests({ GITHUB_TOKEN: 'not-a-real-token' });
  fakes = resetFakes();
  fakes.localSource
    .addCommit('local/customer-api', BASE, {}, ['main'])
    .addCommit('local/customer-api', HEAD, {}, ['rename-field'])
    .addCommit('local/customer-api', NEXT, {});
  pipeline.requestAnalysis
    .mockReset()
    .mockImplementation(async ({ pullRequestId, headSha, trigger }: RequestAnalysisInput) => {
      await PullRequest.updateOne(
        { _id: pullRequestId, headSha },
        { $set: { pipelineState: 'received', pipelineError: null } },
      );
      const dedupeKey = `analyse:${pullRequestId}:${headSha}`;
      await enqueue('pr.analyse', { pullRequestId, headSha, trigger }, { dedupeKey });
    });
  pipeline.handlePullRequestClosed
    .mockReset()
    .mockImplementation(
      async ({ pullRequestId, merged, mergeSha, closedAt }: PullRequestClosedInput) => {
        const githubState = merged ? 'merged' : 'closed';
        await PullRequest.updateOne(
          { _id: pullRequestId },
          { $set: { githubState, closedAt, mergedAt: merged ? closedAt : null, mergeSha } },
        );
      },
    );
}

export const analyse = (input: object, session: TestSession | null = dev) =>
  client(session).post('/api/v1/pull-requests/analyse', {
    repositoryId: String((session === localDev ? local : github).repository._id),
    ...input,
  });
export const rerun = (pull: Pick<IPullRequest, '_id'>, session: TestSession | null = dev) =>
  client(session).post(`/api/v1/pull-requests/${String(pull._id)}/rerun`);
export const close = (pull: Pick<IPullRequest, '_id'>, input: object, session = localDev) =>
  client(session).post(`/api/v1/pull-requests/${String(pull._id)}/close`, input);

export const onlyPull = async (): Promise<IPullRequest> => {
  const rows = await PullRequest.find().lean<IPullRequest[]>();
  expect(rows).toHaveLength(1);
  return rows[0]!;
};

export const auditOf = async (pull: Pick<IPullRequest, '_id'>) =>
  (
    await AuditLog.find({ 'target.id': String(pull._id) })
      .sort({ seq: 1 })
      .lean()
  ).map(({ action, actor, metadata }) => ({ action, by: actor.name, type: actor.type, metadata }));

/** The pipeline is done: no job is waiting and there is a result. */
export const finishAnalysis = async (pull: IPullRequest) => {
  await Job.deleteMany({});
  await storeRun(pull, BLOCKED);
  return reload(pull);
};
