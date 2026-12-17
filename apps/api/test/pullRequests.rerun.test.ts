import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { Job, PullRequest, Repository } from '../src/db/models';
import {
  READY,
  createPull,
  createStage,
  join,
  reload,
  sha,
  storeRun,
} from './pullRequests.fixtures';
import {
  BASE,
  HEAD,
  NEXT,
  auditOf,
  fakes,
  github,
  local,
  localDev,
  rerun,
  setTheStage,
  startOver,
} from './pullRequests.analyse.helpers';

const pipeline = vi.hoisted(() => ({ requestAnalysis: vi.fn(), handlePullRequestClosed: vi.fn() }));
vi.mock('../src/modules/pipeline/service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/pipeline/service')>()),
  ...pipeline,
}));

beforeAll(setTheStage);
beforeEach(() => startOver(pipeline));

describe('POST /pull-requests/:id/rerun', () => {
  it('reads the commit again and keeps the result when it is the same', async () => {
    const pull = await createPull(github, { baseSha: BASE });
    await storeRun(pull, READY);
    fakes.github.addPullRequest('acme/customer-api', {
      number: 184,
      headSha: HEAD,
      updatedAt: '2026-12-01T09:00:00Z',
    });
    const res = await rerun(pull);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ decision: 'READY', pipelineState: 'received' });
    expect(pipeline.requestAnalysis.mock.calls).toEqual([
      [{ pullRequestId: String(pull._id), headSha: HEAD, trigger: 'rerun' }],
    ]);
    expect((await auditOf(pull)).map((e) => [e.action, e.metadata.trigger])).toEqual([
      ['analysis.requested', 'rerun'],
    ]);
    expect((await rerun(pull)).status).toBe(409);
  });

  it('picks up a commit that no webhook has reported', async () => {
    const pull = await createPull(github);
    await storeRun(pull, READY);
    fakes.github.addPullRequest('acme/customer-api', {
      number: 184,
      headSha: NEXT,
      updatedAt: '2026-12-01T12:00:00Z',
    });
    const res = await rerun(pull);
    expect(res.body).toMatchObject({ headSha: NEXT, decision: null });
    expect(pipeline.requestAnalysis.mock.calls[0]![0]).toMatchObject({ headSha: NEXT });
  });

  it('picks up a new commit of a local branch', async () => {
    const pull = await createPull(local, { number: 1, headBranch: 'rename-field', baseSha: BASE });
    await storeRun(pull, READY);
    fakes.localSource.addCommit('local/customer-api', NEXT, {}, ['rename-field']);
    const res = await rerun(pull, localDev);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      headSha: NEXT,
      author: 'ada',
      title: pull.title,
      openedAt: pull.openedAt.toISOString(),
    });
    expect(await reload(pull)).toMatchObject({ body: pull.body, fromFork: false, htmlUrl: null });
  });

  it('compares with the base branch as it is now', async () => {
    const pull = await createPull(local, { number: 1, headBranch: 'rename-field', baseSha: BASE });
    await storeRun(pull, READY);
    fakes.localSource.addCommit('local/customer-api', sha('main-2'), {}, ['main']);
    expect((await rerun(pull, localDev)).status).toBe(202);
    const after = await reload(pull);
    expect(after).toMatchObject({ baseSha: sha('main-2'), headSha: HEAD });
    // The commit is the same, so its result stays until there is a new one.
    expect(after.latest.decision).toBe('READY');
  });

  it('is possible after a failure and after a request that got lost', async () => {
    const pull = await createPull(github);
    fakes.github.addPullRequest('acme/customer-api', {
      number: 184,
      headSha: HEAD,
      updatedAt: '2026-12-01T09:00:00Z',
    });
    // Stored as 'received', but nobody has ever queued the analysis.
    expect((await rerun(pull)).status).toBe(202);
    await Job.deleteMany({});
    await PullRequest.updateOne(
      { _id: pull._id },
      { $set: { pipelineState: 'failed', pipelineError: 'GitHub did not answer' } },
    );
    const res = await rerun(pull);
    expect(res.body).toMatchObject({ pipelineState: 'received', pipelineError: null });
  });

  it.each(['analysing', 'validating', 'assessing'] as const)(
    'has to wait while the pipeline is %s',
    async (pipelineState) => {
      const pull = await createPull(github, { pipelineState });
      fakes.github.addPullRequest('acme/customer-api', {
        number: 184,
        headSha: HEAD,
        updatedAt: '2026-12-01T09:00:00Z',
      });
      expect((await rerun(pull)).status).toBe(409);
      expect(pipeline.requestAnalysis).not.toHaveBeenCalled();
    },
  );

  it.each(['closed', 'merged'] as const)('is over once it is %s', async (githubState) => {
    const pull = await createPull(github, { githubState });
    const res = await rerun(pull);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain(`#184 is ${githubState}`);
    expect(fakes.github.calls).toEqual([]);
  });

  it('closes the row when GitHub says that it is over', async () => {
    const pull = await createPull(github);
    fakes.github.addPullRequest('acme/customer-api', {
      number: 184,
      headSha: HEAD,
      state: 'closed',
      updatedAt: '2026-12-01T12:00:00Z',
      closedAt: '2026-12-01T12:00:00Z',
    });
    expect((await rerun(pull)).status).toBe(409);
    expect((await reload(pull)).githubState).toBe('closed');
  });

  it('needs the repository to be connected', async () => {
    const other = await createStage({ owner: github.owner, fullName: 'acme/legacy' });
    const pull = await createPull(other, { number: 7 });
    await Repository.deleteOne({ _id: other.repository._id });
    const res = await rerun(pull);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe(
      'acme/legacy is no longer connected. Connect it again to work on pull request #7.',
    );
  });

  it('is for developers of the same organisation', async () => {
    const pull = await createPull(github);
    expect((await rerun(pull, null)).status).toBe(401);
    expect((await rerun(pull, await join(github, 'viewer'))).status).toBe(403);
    expect((await rerun(pull, localDev)).status).toBe(404);
    expect((await rerun({ _id: new Types.ObjectId() })).status).toBe(404);
    expect(pipeline.requestAnalysis).not.toHaveBeenCalled();
  });
});
