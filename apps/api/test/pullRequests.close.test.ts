import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IPullRequest } from '../src/db/models';
import { unprocessable } from '../src/lib/errors';
import { createPull, join, reload, sha } from './pullRequests.fixtures';
import {
  close,
  dev,
  fakes,
  github,
  local,
  localDev,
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

describe('POST /pull-requests/:id/close', () => {
  let pull: IPullRequest;
  beforeEach(async () => {
    pull = await createPull(local, { number: 1, headBranch: 'rename-field' });
    fakes.now = new Date('2026-12-02T08:00:00Z');
  });
  const asked = () => pipeline.handlePullRequestClosed.mock.calls.map(([input]) => input as object);
  const common = () => ({
    pullRequestId: String(pull._id),
    closedAt: new Date('2026-12-02T08:00:00Z'),
    actor: { type: 'user', id: String(localDev.userId), name: 'lou' },
  });

  it('takes the base branch as it is now for the merged result', async () => {
    fakes.localSource.addCommit('local/customer-api', sha('merge'), {}, ['main']);
    const res = await close(pull, { merged: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: String(pull._id), githubState: 'merged' });
    expect(asked()).toEqual([{ ...common(), merged: true, mergeSha: sha('merge') }]);
  });

  it('takes the given commit or branch instead', async () => {
    fakes.localSource.addCommit('local/customer-api', sha('release'), {}, ['release']);
    await close(pull, { merged: true, mergeRef: 'release' });
    expect(asked()).toEqual([{ ...common(), merged: true, mergeSha: sha('release') }]);
  });

  it('needs no commit when nothing was merged', async () => {
    fakes.localSource.unavailable.set('local/customer-api', new Error('the disk is gone'));
    const res = await close(pull, { merged: false, mergeRef: 'main' });
    expect(res.body.githubState).toBe('closed');
    expect(asked()).toEqual([{ ...common(), merged: false, mergeSha: null }]);
  });

  it('stays open when the merged commit cannot be found', async () => {
    const reason = 'local/customer-api has no branch, tag or commit "nowhere"';
    fakes.localSource.unavailable.set('local/customer-api', unprocessable(reason));
    const res = await close(pull, { merged: true, mergeRef: 'nowhere' });
    expect([res.status, res.body.error.message]).toEqual([422, reason]);
    expect(asked()).toEqual([]);
    expect((await reload(pull)).githubState).toBe('open');
  });

  it('happens once', async () => {
    await close(pull, { merged: true });
    const res = await close(pull, { merged: false });
    expect(res.status).toBe(409);
    expect((await reload(pull)).githubState).toBe('merged');
    expect(asked()).toHaveLength(1);
  });

  it('is GitHub’s business for a pull request on GitHub', async () => {
    const onGithub = await createPull(github);
    const res = await close(onGithub, { merged: true }, dev);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe(
      'Pull request #184 lives on GitHub. Close or merge it there, and the webhook reports it here.',
    );
    expect(asked()).toEqual([]);
  });

  it('refuses what it cannot understand, and whoever may not do it', async () => {
    expect((await close(pull, {})).status).toBe(400);
    expect((await close(pull, { merged: 'yes' })).status).toBe(400);
    expect((await close(pull, { merged: true, mergeRef: '-x' })).status).toBe(400);
    expect((await close(pull, { merged: true }, await join(local, 'viewer'))).status).toBe(403);
    expect((await close(pull, { merged: true }, dev)).status).toBe(404);
    expect(asked()).toEqual([]);
  });
});
