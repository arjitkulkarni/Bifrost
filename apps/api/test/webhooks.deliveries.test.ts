import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { AuditLog, PullRequest, WebhookDelivery } from '../src/db/models';
import * as audit from '../src/modules/audit/service';
import { resetDatabase } from './helpers';
import { resetFakes } from './setup';
import {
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
  webhookOf,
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

const ID = '72d3162e-cc78-11e3-81ab-4c9367dc0958';
let acme: Connected;

beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  pipeline.requestAnalysis.mockReset();
  pipeline.handlePullRequestClosed.mockReset().mockImplementation(closeRow);
  acme = await connect();
});
afterEach(() => {
  vi.restoreAllMocks();
  setConfigForTests({ GITHUB_WEBHOOK_SECRET: undefined });
});

const send = (action: string, input: PullInput = {}, deliveryId: string | undefined = ID) =>
  deliver({ event: 'pull_request', payload: pullRequestPayload(action, input), deliveryId });

describe('the same delivery again', () => {
  it('changes nothing and says so', async () => {
    expect((await send('opened')).body.status).toBe('processed');
    const before = await pullRequestOf(acme);
    for (let i = 0; i < 2; i++) {
      const res = await send('opened');
      expect(res.status).toBe(202);
      expect(res.body).toEqual({
        status: 'duplicate',
        reason: 'This delivery has been handled before',
      });
    }
    expect(await pullRequestOf(acme)).toEqual(before);
    expect(pipeline.requestAnalysis).toHaveBeenCalledTimes(1);
    expect(await deliveriesOf(acme)).toHaveLength(1);
  });

  it('is recognised when the event was ignored the first time', async () => {
    expect((await send('labeled')).body.status).toBe('ignored');
    expect((await send('labeled')).body.status).toBe('duplicate');
  });

  it('is handled once when it arrives several times at once', async () => {
    await send('opened', {}, 'first');
    const push = { headSha: sha('c'), at: T(5) };
    const answers = await Promise.all(Array.from({ length: 5 }, () => send('synchronize', push)));
    expect(answers.map((res) => res.status)).toEqual([202, 202, 202, 202, 202]);
    expect(answers.map((res) => res.body.status).sort()).toEqual([
      'duplicate',
      'duplicate',
      'duplicate',
      'duplicate',
      'processed',
    ]);
    expect(pipeline.requestAnalysis).toHaveBeenCalledTimes(2);
    expect(await pushesInAudit(acme)).toHaveLength(1);
  });

  it('under another id does no harm either', async () => {
    // Whoever has seen a signed request can send it again and make up the headers.
    await send('opened');
    await send('synchronize', { headSha: sha('c'), at: T(5) }, 'push');
    await reported(acme);
    await send('opened', {}, 'replay-1');
    await send('synchronize', { headSha: sha('c'), at: T(5) }, 'replay-2');
    expect(await pullRequestOf(acme)).toMatchObject({
      headSha: sha('c'),
      pipelineState: 'reported',
    });
    expect(pipeline.requestAnalysis).toHaveBeenCalledTimes(2);
    expect(await pushesInAudit(acme)).toHaveLength(1);
  });
});

describe('a failure in the middle', () => {
  const push = { headSha: sha('c'), at: T(5) };

  it('is reported to GitHub and to the team, and finished by a redelivery', async () => {
    await send('opened', {}, 'first');
    await reported(acme);
    pipeline.requestAnalysis.mockRejectedValueOnce(
      new Error('connect ECONNREFUSED mongodb://admin:hunter2@10.0.0.5:27017'),
    );
    const failed = await send('synchronize', push);
    expect(failed.status).toBe(500);
    expect(failed.body.error).toMatchObject({
      code: 'delivery_failed',
      message: expect.stringContaining('Redeliver it'),
    });
    // The commit was stored before it went wrong.
    expect(await pullRequestOf(acme)).toMatchObject({ headSha: sha('c') });
    const row = (await deliveriesOf(acme)).find((delivery) => delivery.deliveryId === ID)!;
    expect(row).toMatchObject({ status: 'failed', note: expect.stringContaining('ECONNREFUSED') });
    expect(row.note).not.toContain('hunter2');
    const webhook = await webhookOf(acme);
    expect(webhook).toMatchObject({ status: 'active', lastError: expect.stringContaining(ID) });
    // This text is shown to people who do not run the server.
    expect(webhook.lastError).not.toMatch(/10\.0\.0\.5|ECONNREFUSED/);

    const started = Date.now();
    const again = await send('synchronize', push);
    expect(again.status).toBe(202);
    expect(again.body.status).toBe('processed');
    // Nobody is working on it any more, so there is nothing to wait for.
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(pipeline.requestAnalysis.mock.calls.map(([input]) => input.headSha)).toEqual([
      sha('a'),
      sha('c'),
      sha('c'),
    ]);
    expect(await pushesInAudit(acme)).toHaveLength(1);
    expect((await webhookOf(acme)).lastError).toBeNull();
    expect((await send('synchronize', push)).body.status).toBe('duplicate');
    expect(await WebhookDelivery.countDocuments({ deliveryId: ID })).toBe(1);
  });

  it('before the audit entry leaves no gap in the log', async () => {
    await send('opened', {}, 'first');
    await reported(acme);
    vi.spyOn(audit, 'recordAudit').mockRejectedValueOnce(new Error('no connection'));
    expect((await send('synchronize', push)).status).toBe(500);
    expect(await pushesInAudit(acme)).toEqual([]);

    expect((await send('synchronize', push)).status).toBe(202);
    expect((await pushesInAudit(acme)).map((entry) => entry.metadata.headSha)).toEqual([sha('c')]);
    expect(pipeline.requestAnalysis).toHaveBeenCalledTimes(2);
  });

  it('can be repaired although something newer has arrived since', async () => {
    pipeline.requestAnalysis.mockRejectedValue(new Error('no connection'));
    expect((await send('opened')).status).toBe(500);
    expect((await send('edited', { at: T(3), title: 'New title' }, 'edit')).status).toBe(500);
    pipeline.requestAnalysis.mockReset();
    // The older of the two is the one somebody redelivers.
    expect((await send('opened')).body.status).toBe('processed');
    expect(pipeline.requestAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({ headSha: sha('a') }),
    );
    expect(await pullRequestOf(acme)).toMatchObject({ title: 'New title' });
    // Opening a pull request is no push, however often it takes to handle it.
    expect(await pushesInAudit(acme)).toEqual([]);
  });

  it.each([
    ['a new target branch', 'edited', { baseBranch: 'release', changes: { base: {} } }],
    ['a reopening', 'reopened', {}],
  ])('of %s can be repaired after a later edit', async (_what, action, input) => {
    await send('opened', {}, 'first');
    await reported(acme);
    if (action === 'reopened') await send('closed', { at: T(2) }, 'closing');
    pipeline.requestAnalysis.mockRejectedValueOnce(new Error('no connection'));
    expect((await send(action, { ...input, at: T(3) })).status).toBe(500);
    // This one finds everything in place and cannot know what is still missing.
    const later = { ...input, changes: { title: {} }, title: 'New title', at: T(6) };
    expect((await send('edited', later, 'edit')).body.status).toBe('processed');
    const before = pipeline.requestAnalysis.mock.calls.length;

    expect((await send(action, { ...input, at: T(3) })).body.status).toBe('processed');
    expect(pipeline.requestAnalysis).toHaveBeenCalledTimes(before + 1);
    expect(await pullRequestOf(acme)).toMatchObject({ title: 'New title' });
  });

  it('of a merge is finished, although the pull request does not change any more', async () => {
    await send('opened', {}, 'first');
    pipeline.handlePullRequestClosed.mockImplementationOnce(async (input) => {
      await closeRow(input);
      throw new Error('the release could not be stored');
    });
    const merge = { at: T(5, 2), closedAt: T(5), merged: true, mergeSha: sha('f') };
    expect((await send('closed', merge)).status).toBe(500);
    expect(await pullRequestOf(acme)).toMatchObject({ githubState: 'merged' });
    expect((await send('closed', merge)).body.status).toBe('processed');
    const [first, second] = pipeline.handlePullRequestClosed.mock.calls;
    expect(second).toEqual(first);
  });

  it('of the closing is finished without opening the pull request again', async () => {
    await send('opened', {}, 'first');
    pipeline.handlePullRequestClosed.mockImplementationOnce(async (input) => {
      await closeRow(input);
      throw new Error('the release could not be stored');
    });
    // GitHub may touch a pull request a moment after it was closed.
    const closing = { at: T(5, 2), closedAt: T(5) };
    expect((await send('closed', closing)).status).toBe(500);
    expect(await pullRequestOf(acme)).toMatchObject({ githubState: 'closed' });
    expect((await send('closed', closing)).status).toBe(202);
    expect(await pullRequestOf(acme)).toMatchObject({
      githubState: 'closed',
      closedAt: new Date(T(5)),
    });
    expect(pipeline.handlePullRequestClosed).toHaveBeenCalledTimes(2);
    expect(await AuditLog.countDocuments({ action: 'pull_request.synchronized' })).toBe(0);
  });

  it('for one organisation does not keep the event from another', async () => {
    setConfigForTests({ GITHUB_WEBHOOK_SECRET: 'secret-of-the-server' });
    const first = await connect({ secret: null, hookId: null });
    const second = await connect({ secret: null, hookId: null });
    const bySomeHook = {
      event: 'pull_request',
      payload: pullRequestPayload('opened'),
      deliveryId: ID,
      secret: 'secret-of-the-server',
      hookId: 31337,
    };
    pipeline.requestAnalysis.mockImplementation(async ({ pullRequestId }) => {
      const pull = await PullRequest.findById(pullRequestId).lean();
      if (String(pull!.repositoryId) === first.repositoryId) throw new Error('not now');
    });
    expect((await deliver(bySomeHook)).status).toBe(500);
    expect((await deliveriesOf(first))[0]!.status).toBe('failed');
    expect((await deliveriesOf(second))[0]!.status).toBe('processed');

    pipeline.requestAnalysis.mockReset();
    const again = await deliver(bySomeHook);
    expect(again.body.status).toBe('processed');
    expect(pipeline.requestAnalysis).toHaveBeenCalledTimes(1);
    expect((await deliveriesOf(first))[0]!.status).toBe('processed');
  });
});

describe('a process that died while it worked', () => {
  const abandon = (ageMs: number) =>
    WebhookDelivery.create({
      deliveryId: ID,
      event: 'pull_request',
      action: 'opened',
      hookId: acme.hookId,
      repositoryId: acme.repositoryId,
      organizationId: acme.session.organizationId,
      status: 'accepted',
      receivedAt: new Date(Date.now() - ageMs),
    });

  it('has its work done by a redelivery', async () => {
    await abandon(60_000);
    const started = Date.now();
    expect((await send('opened')).body.status).toBe('processed');
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(await pullRequestOf(acme)).not.toBeNull();
    expect(await deliveriesOf(acme)).toEqual([expect.objectContaining({ status: 'processed' })]);
  });

  it('is given a moment when it may still be alive', async () => {
    const row = await abandon(0);
    const answer = send('opened').then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await PullRequest.countDocuments()).toBe(0);
    // The first request finishes after all, so the second has nothing left to do.
    await WebhookDelivery.updateOne({ _id: row._id }, { $set: { status: 'processed' } });
    expect((await answer).body.status).toBe('duplicate');
    expect(await PullRequest.countDocuments()).toBe(0);
  });

  it('is not waited for longer than GitHub waits', async () => {
    await abandon(0);
    const started = Date.now();
    const res = await send('opened');
    expect(res.body.status).toBe('processed');
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('is replaced by one request only', async () => {
    await abandon(60_000);
    const answers = await Promise.all([send('opened'), send('opened'), send('opened')]);
    expect(answers.map((res) => res.body.status).sort()).toEqual([
      'duplicate',
      'duplicate',
      'processed',
    ]);
    expect(pipeline.requestAnalysis).toHaveBeenCalledTimes(1);
  });
});

it('answers with an error when not even the delivery can be written down', async () => {
  vi.spyOn(WebhookDelivery, 'create').mockRejectedValueOnce(new Error('no connection'));
  const res = await send('opened');
  expect(res.status).toBe(500);
  expect(JSON.stringify(res.body)).not.toContain('no connection');
  expect((await send('opened')).body.status).toBe('processed');
});
