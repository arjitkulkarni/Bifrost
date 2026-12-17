import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PullRequest, WebhookDelivery } from '../src/db/models';
import * as upsert from '../src/modules/pullRequests/upsert';
import { resetDatabase } from './helpers';
import { resetFakes } from './setup';
import {
  REPOSITORY,
  T,
  closeRow,
  connect,
  deliver,
  deliveriesOf,
  pullRequestOf,
  pullRequestPayload,
  pushesInAudit,
  reported,
  sha,
  type Connected,
  type PullInput,
} from './webhooks.helpers';

const pipeline = vi.hoisted(() => ({
  requestAnalysis: vi.fn(),
  handlePullRequestClosed: vi.fn(),
}));
vi.mock('../src/modules/pipeline/service', async (original) => ({
  ...(await original<object>()),
  ...pipeline,
}));

let acme: Connected;

beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  pipeline.requestAnalysis.mockReset();
  pipeline.handlePullRequestClosed.mockReset().mockImplementation(closeRow);
  acme = await connect();
});

const send = async (action: string, input: PullInput = {}, expected = 'processed') => {
  const res = await deliver({ event: 'pull_request', payload: pullRequestPayload(action, input) });
  expect(res.status).toBe(202);
  expect(res.body.status).toBe(expected);
  return res.body as { status: string; reason: string | null };
};
/** Commits for which an analysis was requested, in order. */
const analysed = () =>
  pipeline.requestAnalysis.mock.calls.map(([input]) => (input as { headSha: string }).headSha);

describe('a new pull request', () => {
  it('is stored and analysed', async () => {
    await send('opened', { at: T(0), headBranch: 'loyalty', number: 184 });
    const pull = (await pullRequestOf(acme, 184))!;
    expect(pull).toMatchObject({
      organizationId: acme.session.organizationId,
      number: 184,
      repoKey: REPOSITORY.fullName,
      repoFullName: REPOSITORY.fullName,
      title: 'Rename loyaltyPoints to points',
      body: 'The web app reads the new name.',
      author: 'tobias',
      htmlUrl: 'https://github.com/acme/customer-api/pull/184',
      baseBranch: 'main',
      baseSha: sha('b'),
      headBranch: 'loyalty',
      headSha: sha('a'),
      fromFork: false,
      githubState: 'open',
      openedAt: new Date(T(0)),
      lastEventAt: new Date(T(0)),
    });
    expect(String(pull.projectId)).toBe(acme.projectId);
    expect(pipeline.requestAnalysis.mock.calls).toEqual([
      [{ pullRequestId: String(pull._id), headSha: sha('a'), trigger: 'webhook' }],
    ]);
    expect(await deliveriesOf(acme)).toEqual([
      expect.objectContaining({
        event: 'pull_request',
        action: 'opened',
        hookId: 12345678,
        status: 'processed',
        note: null,
      }),
    ]);
    // The first commit comes with the pull request and is not a push to it.
    expect(await pushesInAudit(acme)).toEqual([]);
  });

  it('can be a draft, have no text and belong to a deleted account', async () => {
    await send('opened', { draft: true, body: null, user: null });
    expect(await pullRequestOf(acme)).toMatchObject({ body: '', author: 'unknown' });
    expect(analysed()).toEqual([sha('a')]);
  });

  it('has its title and text cut to what can be stored', async () => {
    await send('opened', { title: 't'.repeat(2_000), body: 'b'.repeat(100_000) });
    const pull = (await pullRequestOf(acme))!;
    expect(pull.title).toHaveLength(500);
    expect(pull.body.length).toBeLessThanOrEqual(65_536);
  });

  it.each<[string, PullInput, boolean]>([
    ['from a fork', { headRepository: { id: 5, fullName: 'stranger/customer-api' } }, true],
    ['from a fork that is gone', { headRepository: null }, true],
    ['from a branch of a repository that is a fork itself', { repository: { fork: true } }, false],
  ])('%s is marked accordingly', async (_what, input, fromFork) => {
    await send('opened', input);
    expect(await pullRequestOf(acme)).toMatchObject({ fromFork });
    expect(analysed()).toEqual([sha('a')]);
  });
});

describe('a push to a pull request', () => {
  it('moves it to the new commit, records that and analyses again', async () => {
    await send('opened');
    await reported(acme);
    await send('synchronize', { headSha: sha('c'), at: T(5) });
    const pull = (await pullRequestOf(acme))!;
    expect(pull).toMatchObject({ headSha: sha('c'), pipelineState: 'received' });
    expect(analysed()).toEqual([sha('a'), sha('c')]);
    expect(await pushesInAudit(acme)).toEqual([
      expect.objectContaining({
        actor: { type: 'webhook', id: null, name: 'github' },
        target: { type: 'pull_request', id: String(pull._id) },
        metadata: { repository: REPOSITORY.fullName, number: 12, headSha: sha('c') },
      }),
    ]);
  });

  it('is enough to learn about a pull request from before the connection', async () => {
    await send('synchronize', { headSha: sha('c'), at: T(5), openedAt: T(0) });
    expect(await pullRequestOf(acme)).toMatchObject({
      headSha: sha('c'),
      openedAt: new Date(T(0)),
    });
    expect(analysed()).toEqual([sha('c')]);
    expect(await pushesInAudit(acme)).toHaveLength(1);
  });

  it('back to an earlier commit counts as a push, too', async () => {
    await send('opened');
    await send('synchronize', { headSha: sha('c'), at: T(5) });
    await send('synchronize', { headSha: sha('a'), at: T(9) });
    expect(await pullRequestOf(acme)).toMatchObject({ headSha: sha('a') });
    expect((await pushesInAudit(acme)).map((entry) => entry.metadata.headSha)).toEqual([
      sha('c'),
      sha('a'),
    ]);
  });
});

describe('an edit', () => {
  it('of the title changes the title and leaves the running checks alone', async () => {
    await send('opened');
    for (const state of ['analysing', 'validating', 'assessing', 'reported']) {
      await reported(acme, state);
      const title = `Title while ${state}`;
      await send('edited', { title, at: T(3), changes: { title: { from: 'Old' } } });
      expect(await pullRequestOf(acme)).toMatchObject({ title, pipelineState: state });
    }
    expect(analysed()).toEqual([sha('a')]);
  });

  it('of the target branch needs a new analysis, because the comparison is another one', async () => {
    await send('opened');
    await reported(acme);
    await send('edited', {
      baseBranch: 'release',
      baseSha: sha('d'),
      at: T(3),
      changes: { base: { ref: { from: 'main' }, sha: { from: sha('b') } } },
    });
    expect(await pullRequestOf(acme)).toMatchObject({ baseBranch: 'release', baseSha: sha('d') });
    expect(analysed()).toEqual([sha('a'), sha('a')]);
  });

  it('shows a change of the target branch whose own event never arrived', async () => {
    await send('opened');
    await reported(acme);
    await send('edited', { title: 'New title', baseBranch: 'release', at: T(5) });
    expect(await pullRequestOf(acme)).toMatchObject({ baseBranch: 'release' });
    expect(analysed()).toEqual([sha('a'), sha('a')]);
  });

  it('is another chance after a failure', async () => {
    await send('opened');
    await reported(acme, 'failed');
    await send('edited', { title: 'Try again', at: T(3), changes: { title: { from: 'x' } } });
    expect(analysed()).toEqual([sha('a'), sha('a')]);
  });

  it('of a closed pull request does not open it again', async () => {
    await send('opened');
    await send('closed', { at: T(5) });
    await send('edited', { state: 'closed', closedAt: T(5), at: T(8), title: 'x' }, 'ignored');
    expect(await pullRequestOf(acme)).toMatchObject({
      githubState: 'closed',
      title: 'Rename loyaltyPoints to points',
    });
  });
});

it('analyses the end of a draft only when there is no result yet', async () => {
  await send('opened', { draft: true });
  await reported(acme, 'validating');
  await send('ready_for_review', { at: T(2) });
  expect(analysed()).toEqual([sha('a')]);

  await send('ready_for_review', { number: 13 });
  expect(analysed()).toEqual([sha('a'), sha('a')]);
});

it.each(['labeled', 'assigned', 'review_requested', 'converted_to_draft', 'locked', 'enqueued'])(
  'ignores the action %s',
  async (action) => {
    const { reason } = await send(action, {}, 'ignored');
    expect(reason).toMatch(/does not change what is analysed/);
    expect(await PullRequest.countDocuments()).toBe(0);
    expect((await deliveriesOf(acme))[0]).toMatchObject({ status: 'ignored', note: reason });
  },
);

describe('the end', () => {
  it('without a merge', async () => {
    await send('opened');
    await send('closed', { at: T(5) });
    const pull = (await pullRequestOf(acme))!;
    expect(pipeline.handlePullRequestClosed.mock.calls).toEqual([
      [
        {
          pullRequestId: String(pull._id),
          merged: false,
          // GitHub's test merge, which is no commit of any branch.
          mergeSha: null,
          closedAt: new Date(T(5)),
          actor: { type: 'webhook', id: null, name: 'github' },
        },
      ],
    ]);
    expect(pull.githubState).toBe('closed');
    expect(analysed()).toEqual([sha('a')]);
  });

  it('with a merge', async () => {
    await send('opened');
    await send('closed', { at: T(5), merged: true, mergeSha: sha('f') });
    expect(pipeline.handlePullRequestClosed).toHaveBeenCalledWith(
      expect.objectContaining({ merged: true, mergeSha: sha('f'), closedAt: new Date(T(5)) }),
    );
  });

  it('brings a last push along that was missed', async () => {
    await send('opened');
    await reported(acme);
    await send('closed', { at: T(5), merged: true, headSha: sha('c') });
    expect(await pullRequestOf(acme)).toMatchObject({ headSha: sha('c'), githubState: 'merged' });
    expect((await pushesInAudit(acme)).map((entry) => entry.metadata.headSha)).toEqual([sha('c')]);
    // There is nothing to check any more.
    expect(analysed()).toEqual([sha('a')]);
  });

  it('of a pull request nobody has heard of is stored', async () => {
    await send('closed', { at: T(5), merged: true, openedAt: T(0) });
    expect(await pullRequestOf(acme)).toMatchObject({
      githubState: 'merged',
      openedAt: new Date(T(0)),
    });
    expect(analysed()).toEqual([]);
  });

  it('can be undone', async () => {
    await send('opened');
    await reported(acme);
    await send('closed', { at: T(5) });
    await send('reopened', { at: T(9) });
    expect(await pullRequestOf(acme)).toMatchObject({ githubState: 'open', closedAt: null });
    // The base may have moved while it was closed.
    expect(analysed()).toEqual([sha('a'), sha('a')]);

    await send('closed', { at: T(12), merged: true });
    expect(await pullRequestOf(acme)).toMatchObject({ githubState: 'merged' });
    expect(pipeline.handlePullRequestClosed).toHaveBeenCalledTimes(2);
  });
});

describe('events in the wrong order', () => {
  it('a push before the opening, even within the same second', async () => {
    for (const [number, at] of [
      [1, T(5)],
      [2, T(0)],
    ] as const) {
      await send('synchronize', { number, headSha: sha('c'), at, openedAt: T(0) });
      await send('opened', { number, headSha: sha('a'), at: T(0) }, 'ignored');
      expect(await pullRequestOf(acme, number)).toMatchObject({ headSha: sha('c') });
    }
    expect(analysed()).toEqual([sha('c'), sha('c')]);
  });

  it('two pushes', async () => {
    await send('opened');
    await send('synchronize', { headSha: sha('d'), at: T(7) });
    const { reason } = await send('synchronize', { headSha: sha('c'), at: T(5) }, 'ignored');
    expect(reason).toMatch(/newer/);
    expect(await pullRequestOf(acme)).toMatchObject({ headSha: sha('d') });
    expect(analysed()).toEqual([sha('a'), sha('d')]);
    expect(await pushesInAudit(acme)).toHaveLength(1);
  });

  it('an edit after a later one', async () => {
    await send('opened');
    await reported(acme);
    await send('edited', { title: 'Final title', at: T(7) });
    await send('edited', { title: 'Second title', at: T(5) }, 'ignored');
    expect(await pullRequestOf(acme)).toMatchObject({ title: 'Final title' });
  });

  it('an edit from before the target branch changed', async () => {
    await send('opened');
    await reported(acme);
    await send('edited', {
      baseBranch: 'release',
      at: T(7),
      changes: { base: { ref: { from: 'main' } } },
    });
    await reported(acme);
    await send('edited', { title: 'Second title', at: T(5) }, 'ignored');
    expect(await pullRequestOf(acme)).toMatchObject({ baseBranch: 'release' });
    expect(analysed()).toEqual([sha('a'), sha('a')]);
  });

  it('a reopening after an edit that followed it', async () => {
    await send('opened');
    await reported(acme);
    await send('closed', { at: T(5) });
    await send('edited', { title: 'Second attempt', at: T(10) });
    expect(await pullRequestOf(acme)).toMatchObject({ githubState: 'open', closedAt: null });
    // The edit shows that it is open again. Whether the reopening ever arrives is unknown.
    expect(analysed()).toEqual([sha('a'), sha('a')]);
    await reported(acme);
    await send('reopened', { at: T(8) });
    expect(await pullRequestOf(acme)).toMatchObject({ title: 'Second attempt' });
  });

  it('anything after the end', async () => {
    await send('closed', { at: T(9), merged: true, headSha: sha('d'), openedAt: T(0) });
    await send('opened', { at: T(0) }, 'ignored');
    await send('opened', { at: T(0), headSha: sha('d') }, 'ignored');
    await send('synchronize', { at: T(8), headSha: sha('c') }, 'ignored');
    await send('reopened', { at: T(7) }, 'ignored');
    await send('edited', { at: T(8, 30) }, 'ignored');
    expect(await pullRequestOf(acme)).toMatchObject({ githubState: 'merged', headSha: sha('d') });
    expect(analysed()).toEqual([]);
  });

  it('a closing after the reopening that followed it', async () => {
    await send('opened');
    await send('reopened', { at: T(9) });
    await send('closed', { at: T(8) }, 'ignored');
    expect(await pullRequestOf(acme)).toMatchObject({ githubState: 'open' });
    expect(pipeline.handlePullRequestClosed).not.toHaveBeenCalled();
  });

  it('an earlier closing after the final one', async () => {
    await send('opened');
    await send('closed', { at: T(9) });
    await send('closed', { at: T(5) }, 'ignored');
    expect(await pullRequestOf(acme)).toMatchObject({ closedAt: new Date(T(9)) });
    expect(pipeline.handlePullRequestClosed).toHaveBeenCalledTimes(1);
  });

  it('a merge whose reopening never arrived', async () => {
    await send('opened');
    await send('closed', { at: T(5) });
    await send('closed', { at: T(12), merged: true });
    expect(await pullRequestOf(acme)).toMatchObject({ githubState: 'merged' });
  });
});

describe('several events at the same moment', () => {
  it('end with the newest commit and one request for each', async () => {
    await send('opened');
    const commits = ['1', '2', '3', '4', '5'].map(sha);
    await Promise.all(
      commits.map((headSha, i) =>
        deliver({
          event: 'pull_request',
          payload: pullRequestPayload('synchronize', { headSha, at: T(1 + i) }),
        }).then((res) => expect(res.status).toBe(202)),
      ),
    );
    expect(await pullRequestOf(acme)).toMatchObject({ headSha: sha('5') });
    expect(await PullRequest.countDocuments()).toBe(1);
    expect(analysed()).toContain(sha('5'));
    expect(new Set(analysed()).size).toBe(analysed().length);
  });

  it('do not open a pull request again that was closed in between', async () => {
    await send('opened');
    // The second request has seen the open pull request, and goes on when the first one is done.
    let goOn = () => {};
    const firstIsDone = new Promise<void>((resolve) => (goOn = resolve));
    const { upsertPullRequest } = upsert;
    const storing = vi.spyOn(upsert, 'upsertPullRequest');
    storing.mockImplementationOnce(upsertPullRequest).mockImplementationOnce(async (input) => {
      await firstIsDone;
      return upsertPullRequest(input);
    });
    // GitHub can change a pull request a moment after it was closed.
    const payload = pullRequestPayload('closed', { at: T(5, 2), closedAt: T(5) });
    const both = [1, 2].map(() => deliver({ event: 'pull_request', payload }).then((res) => res));
    await Promise.race(both);
    goOn();
    const answers = (await Promise.all(both)).map((res) => res.body.status);
    storing.mockRestore();
    expect(answers.sort()).toEqual(['ignored', 'processed']);
    expect(pipeline.handlePullRequestClosed).toHaveBeenCalledTimes(1);
    expect(await pullRequestOf(acme)).toMatchObject({ githubState: 'closed' });
  });

  it('create the pull request once', async () => {
    const actions = ['opened', 'edited', 'ready_for_review', 'edited'];
    await Promise.all(actions.map((action) => send(action)));
    expect(await PullRequest.countDocuments()).toBe(1);
  });
});

describe('a payload that GitHub would not send', () => {
  const broken: Array<[string, (p: ReturnType<typeof pullRequestPayload>) => void, string]> = [
    ['a short commit id', (p) => (p.pull_request.head.sha = 'abc123'), 'pull_request.head.sha'],
    ['an option as a commit', (p) => (p.pull_request.base.sha = '--output=x'), 'base.sha'],
    ['a time that is none', (p) => (p.pull_request.updated_at = 'yesterday'), 'updated_at'],
    ['a script as a link', (p) => (p.pull_request.html_url = 'javascript:alert(1)'), 'html_url'],
    ['number zero', (p) => (p.number = 0), 'number'],
    ['no branch', (p) => (p.pull_request.head.ref = ''), 'head.ref'],
  ];
  it.each(broken)('with %s is refused with the reason', async (_what, change, path) => {
    const payload = pullRequestPayload('opened');
    change(payload);
    const res = await deliver({ event: 'pull_request', payload });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(res.body.error.details).toEqual([
      expect.objectContaining({ path: expect.stringContaining(path) }),
    ]);
    expect(await PullRequest.countDocuments()).toBe(0);
    expect(await WebhookDelivery.countDocuments()).toBe(0);
    expect(pipeline.requestAnalysis).not.toHaveBeenCalled();
  });

  it('cannot smuggle fields in', async () => {
    const payload = pullRequestPayload('opened') as Record<string, unknown>;
    payload.organizationId = 'f'.repeat(24);
    Object.assign(payload.pull_request as object, { githubState: 'merged', pipelineState: 'x' });
    const raw = JSON.stringify(payload).replace('{', '{"__proto__":{"admin":true},');
    expect((await deliver({ event: 'pull_request', payload, raw })).status).toBe(202);
    expect(await pullRequestOf(acme)).toMatchObject({
      organizationId: acme.session.organizationId,
      githubState: 'open',
      pipelineState: 'received',
    });
    expect(({} as { admin?: boolean }).admin).toBeUndefined();
  });
});
