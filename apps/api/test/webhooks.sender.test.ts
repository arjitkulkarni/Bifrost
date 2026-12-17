import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { PullRequest, Repository, WebhookDelivery } from '../src/db/models';
import { createProjectFixture, createRepositoryFixture, resetDatabase, testApp } from './helpers';
import { resetFakes } from './setup';
import {
  ENDPOINT,
  REPOSITORY,
  connect,
  deliver,
  pullRequestOf,
  pullRequestPayload,
  repositoryPayload,
  webhookOf,
  type Connected,
  type Delivery,
} from './webhooks.helpers';

const pipeline = vi.hoisted(() => ({
  requestAnalysis: vi.fn(),
  handlePullRequestClosed: vi.fn(),
  handleRunnerCompleted: vi.fn(),
  handlePreviewDeployment: vi.fn(),
  requestGraphSync: vi.fn(),
}));
vi.mock('../src/modules/pipeline/service', async (original) => ({
  ...(await original<object>()),
  ...pipeline,
}));

let acme: Connected;

beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  for (const mock of Object.values(pipeline)) mock.mockReset();
  acme = await connect();
});
afterEach(() => setConfigForTests({ GITHUB_WEBHOOK_SECRET: undefined }));

const opened = (delivery: Partial<Delivery> = {}) =>
  deliver({ event: 'pull_request', payload: pullRequestPayload('opened'), ...delivery });

async function expectNothingHappened() {
  expect(await PullRequest.countDocuments()).toBe(0);
  expect(await WebhookDelivery.countDocuments()).toBe(0);
  expect(pipeline.requestAnalysis).not.toHaveBeenCalled();
  expect(await Repository.countDocuments({ 'webhook.lastDeliveryAt': { $ne: null } })).toBe(0);
}

/** Everything but the id of the request, which is different each time. */
const answerOf = ({ status, body }: { status: number; body: { error: object } }) => ({
  status,
  error: { ...body.error, requestId: null },
});

describe('a signature', () => {
  it('that is right lets the event in, without a session', async () => {
    const res = await opened();
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ status: 'processed', reason: null });
    expect(await pullRequestOf(acme)).toMatchObject({ number: 12, githubState: 'open' });
    expect(await webhookOf(acme)).toMatchObject({
      status: 'active',
      lastDeliveryAt: expect.any(Date),
      lastError: null,
    });
  });

  it.each<[string, Partial<Delivery>]>([
    ['made with another secret', { secret: 'guessed' }],
    ['made with an empty secret', { secret: '' }],
    ['that is missing', { headers: { 'X-Hub-Signature-256': undefined } }],
    ['that is empty', { headers: { 'X-Hub-Signature-256': 'sha256=' } }],
    ['with the name of another method', { headers: { 'X-Hub-Signature-256': 'sha1=abc' } }],
    ['that is too short', { headers: { 'X-Hub-Signature-256': `sha256=${'0'.repeat(63)}` } }],
    ['for other bytes', { raw: `${JSON.stringify(pullRequestPayload('opened'))} ` }],
  ])('%s is refused', async (what, delivery) => {
    const signed = what.startsWith('for other bytes')
      ? // Signed without the space at the end, sent with it.
        {
          ...delivery,
          headers: {
            'X-Hub-Signature-256': `sha256=${await hmac('secret-of-acme', JSON.stringify(pullRequestPayload('opened')))}`,
          },
        }
      : delivery;
    const res = await opened(signed);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthorized');
    await expectNothingHappened();
  });

  it('is judged before anything else in the request', async () => {
    const broken = { raw: '{"action": "opened", ', headers: { 'X-GitHub-Event': undefined } };
    expect((await opened({ ...broken, secret: 'guessed' })).status).toBe(401);
    expect((await opened({ ...broken })).status).toBe(400);
    expect((await opened({ raw: '{"action": ' })).body.error.message).toMatch(/not JSON/);
    await expectNothingHappened();
  });

  it('gets the same answer as an unknown repository', async () => {
    const wrong = await opened({ secret: 'guessed' });
    const other = { repository: { id: 777, fullName: 'acme/unknown' } };
    const unknown = await opened({
      payload: pullRequestPayload('opened', other),
      hookId: 999,
      secret: 'guessed',
    });
    const unsigned = await opened({ headers: { 'X-Hub-Signature-256': undefined } });
    expect(answerOf(unknown)).toEqual(answerOf(wrong));
    expect(answerOf(unsigned)).toEqual(answerOf(wrong));
    expect(wrong.status).toBe(401);
  });
});

const hmac = async (secret: string, text: string) => {
  const { createHmac } = await import('node:crypto');
  return createHmac('sha256', secret).update(text).digest('hex');
};

describe('one repository, connected by two organisations', () => {
  let rival: Connected;
  beforeEach(async () => {
    rival = await connect({ secret: 'secret-of-rival', hookId: 87654321 });
  });

  it('reaches only the one whose webhook was called', async () => {
    const deliveryId = '72d3162e-cc78-11e3-81ab-4c9367dc0958';
    expect((await opened({ deliveryId })).status).toBe(202);
    expect(await pullRequestOf(acme)).not.toBeNull();
    expect(await pullRequestOf(rival)).toBeNull();
    expect((await webhookOf(rival)).lastDeliveryAt).toBeNull();

    // GitHub sends the same event to the other webhook, under the same delivery id.
    const second = await opened({ deliveryId, hookId: rival.hookId, secret: rival.secret });
    expect(second.body.status).toBe('processed');
    expect(await pullRequestOf(rival)).toMatchObject({
      organizationId: rival.session.organizationId,
      projectId: expect.anything(),
    });
    expect(pipeline.requestAnalysis).toHaveBeenCalledTimes(2);
    expect(await WebhookDelivery.countDocuments({ deliveryId })).toBe(2);
  });

  it('follows the signature when the id of the webhook says otherwise', async () => {
    const res = await opened({ hookId: rival.hookId, secret: acme.secret });
    expect(res.status).toBe(202);
    expect(await pullRequestOf(acme)).not.toBeNull();
    expect(await pullRequestOf(rival)).toBeNull();
  });

  it('keeps rows apart that belong to two projects of the same organisation', async () => {
    const twin = await connect({ session: acme.session, secret: 'secret-of-twin', hookId: 555 });
    await opened({ hookId: 555, secret: 'secret-of-twin' });
    expect(await pullRequestOf(twin)).not.toBeNull();
    expect(await pullRequestOf(acme)).toBeNull();
  });
});

describe('the secret of another repository', () => {
  let other: Connected;
  beforeEach(async () => {
    other = await connect({
      fullName: 'evil/playground',
      githubRepoId: 666,
      secret: 'secret-of-evil',
      hookId: 6660,
    });
  });

  it.each([
    ['its own webhook', 6660],
    ['the webhook of the victim', 12345678],
    ['a webhook nobody knows', 1],
  ])('opens no door, whether the request names %s', async (_what, hookId) => {
    const res = await opened({ secret: other.secret, hookId });
    expect(res.status).toBe(401);
    await expectNothingHappened();
  });

  it('does not either when a nested object names its own repository first', async () => {
    // The first "repository" in the text decides whose secret is tried, the payload decides the rest.
    const payload = {
      workflow_run: { repository: repositoryPayload({ id: 666, fullName: 'evil/playground' }) },
      ...pullRequestPayload('opened'),
    };
    expect((await opened({ payload, secret: other.secret, hookId: 1 })).status).toBe(401);
    await expectNothingHappened();
  });
});

describe('finding the repository', () => {
  const cases: Array<[string, Parameters<typeof connect>[0], Partial<Delivery>]> = [
    // GitHub sends the first ping while the request that creates the webhook is still running.
    ['by its id, before the id of the webhook is known', { hookId: null }, {}],
    [
      'by its id in the headers alone',
      { hookId: null },
      { form: true, headers: { 'X-GitHub-Hook-ID': undefined } },
    ],
    [
      'by its id in the body alone',
      { hookId: null },
      {
        headers: {
          'X-GitHub-Hook-ID': undefined,
          'X-GitHub-Hook-Installation-Target-ID': undefined,
          'X-GitHub-Hook-Installation-Target-Type': undefined,
        },
      },
    ],
    [
      'by its name, when its id was never stored',
      { hookId: null, githubRepoId: null },
      { headers: { 'X-GitHub-Hook-ID': undefined } },
    ],
    [
      'when the webhook belongs to the GitHub organisation',
      { hookId: null },
      { headers: { 'X-GitHub-Hook-Installation-Target-Type': 'organization' } },
    ],
  ];
  it.each(cases)('%s', async (_what, row, delivery) => {
    const beta = await connect({ ...row, secret: 'secret-of-beta' });
    const res = await opened({ ...delivery, secret: 'secret-of-beta' });
    expect(res.status).toBe(202);
    expect(await pullRequestOf(beta)).not.toBeNull();
    expect(await pullRequestOf(acme)).toBeNull();
  });

  it('after it was renamed or moved', async () => {
    const payload = pullRequestPayload('opened', {
      repository: { fullName: 'acme-corp/customers' },
    });
    expect((await opened({ payload })).status).toBe(202);
    expect(await pullRequestOf(acme)).not.toBeNull();
  });

  it('but not a new one that took over the old name', async () => {
    const payload = pullRequestPayload('opened', { repository: { id: 4711 } });
    expect((await opened({ payload })).status).toBe(401);
    await expectNothingHappened();
  });

  it('but not a local one of the same name', async () => {
    const { session } = acme;
    const project = await createProjectFixture(session, 'Local work');
    const local = await createRepositoryFixture(session, project._id, {
      fullName: REPOSITORY.fullName,
      provider: 'local',
      webhookSecret: 'secret-of-acme',
      localPath: 'C:/work/customer-api',
    });
    expect((await opened()).status).toBe(202);
    expect(await PullRequest.countDocuments({ repositoryId: local._id })).toBe(0);
  });

  it('is not misled by text that looks like a repository', async () => {
    const trap = '"repository":{"id":1,"full_name":"a/b"}, \\"repository\\":{\\"id\\":1';
    const payload = pullRequestPayload('opened', { title: trap, body: trap });
    const beta = await connect({ hookId: null, secret: 'secret-of-beta' });
    const res = await opened({
      payload,
      secret: 'secret-of-beta',
      headers: { 'X-GitHub-Hook-ID': undefined, 'X-GitHub-Hook-Installation-Target-ID': undefined },
    });
    expect(res.status).toBe(202);
    expect(await pullRequestOf(beta)).toMatchObject({ title: trap });
  });
});

describe('the secret of the server', () => {
  beforeEach(() => setConfigForTests({ GITHUB_WEBHOOK_SECRET: 'secret-of-the-server' }));
  const bySomeHook = { secret: 'secret-of-the-server', hookId: 31337 };

  it('speaks for every connection without a secret of its own, and only for those', async () => {
    const first = await connect({ secret: null, hookId: null });
    const second = await connect({ secret: null, hookId: null });
    const elsewhere = await connect({
      secret: null,
      hookId: null,
      fullName: 'acme/billing',
      githubRepoId: 2,
    });
    const res = await opened(bySomeHook);
    expect(res.status).toBe(202);
    // The sender does not learn how many organisations have connected the repository.
    expect(res.body).toEqual({ status: 'processed', reason: null });
    expect(await pullRequestOf(first)).not.toBeNull();
    expect(await pullRequestOf(second)).not.toBeNull();
    expect(await pullRequestOf(acme)).toBeNull();
    expect(await pullRequestOf(elsewhere)).toBeNull();
  });

  it('turns a connection without a webhook into a working one', async () => {
    const row = await connect({ secret: null, hookId: null });
    await Repository.updateOne(
      { _id: row.repositoryId },
      { $set: { 'webhook.status': 'missing', 'webhook.lastError': 'No webhook was requested' } },
    );
    await opened(bySomeHook);
    expect(await webhookOf(row)).toMatchObject({ status: 'active', hookId: null, lastError: null });
  });

  it('finds a connection by name when its id was never stored', async () => {
    const row = await connect({ secret: null, hookId: null, githubRepoId: null });
    expect((await opened(bySomeHook)).status).toBe(202);
    expect(await pullRequestOf(row)).not.toBeNull();
  });

  it('is refused for a repository that nobody has connected', async () => {
    const payload = pullRequestPayload('opened', { repository: { id: 9, fullName: 'acme/new' } });
    const res = await opened({ ...bySomeHook, payload });
    expect(answerOf(res)).toEqual(answerOf(await opened({ secret: 'guessed' })));
    await expectNothingHappened();
  });

  it('does not open rows without a secret when none is configured', async () => {
    setConfigForTests({ GITHUB_WEBHOOK_SECRET: undefined });
    await connect({ secret: null, hookId: 31337 });
    for (const secret of ['secret-of-the-server', '', 'undefined', 'null']) {
      expect((await opened({ secret, hookId: 31337 })).status).toBe(401);
    }
    setConfigForTests({ GITHUB_WEBHOOK_SECRET: '' });
    expect((await opened({ secret: '', hookId: 31337 })).status).toBe(401);
    await expectNothingHappened();
  });
});

describe('the body', () => {
  it('may be a form, which is what GitHub suggests for a webhook made by hand', async () => {
    const payload = pullRequestPayload('opened', { title: 'Füge + & % hinzu = „gut“' });
    const res = await opened({ payload, form: true });
    expect(res.status).toBe(202);
    expect(await pullRequestOf(acme)).toMatchObject({ title: 'Füge + & % hinzu = „gut“' });
  });

  it.each([
    ['a form without a payload', { form: false, raw: 'x=1', headers: formHeaders() }],
    ['nothing', { raw: '' }],
    ['no object', { raw: 'null' }],
    ['a list', { raw: '[]' }],
  ])('that is %s gets a 400', async (_what, delivery) => {
    const res = await opened(delivery);
    expect(res.status).toBe(400);
    await expectNothingHappened();
  });

  it('is refused above the limit', async () => {
    const res = await opened({ raw: JSON.stringify({ filler: 'x'.repeat(5 * 1024 * 1024) }) });
    expect(res.status).toBe(413);
  });
});

function formHeaders() {
  return { 'Content-Type': 'application/x-www-form-urlencoded' };
}

it('asks for the headers that identify the event', async () => {
  for (const headers of [
    { 'X-GitHub-Event': undefined },
    { 'X-GitHub-Delivery': undefined },
    { 'X-GitHub-Event': 'pull_request; drop' },
    { 'X-GitHub-Delivery': 'x'.repeat(101) },
  ]) {
    const res = await opened({ headers });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/X-GitHub-Event and X-GitHub-Delivery/);
  }
  await expectNothingHappened();
});

it('shows in the web app when the stored secret cannot be read any more', async () => {
  await Repository.updateOne(
    { _id: acme.repositoryId },
    { $set: { 'webhook.secretEnc': 'v1:bm90:aGlt:ZWxm' } },
  );
  expect((await opened()).status).toBe(401);
  expect(await webhookOf(acme)).toMatchObject({
    status: 'error',
    lastError: expect.stringContaining('connect it again'),
  });
});

it('never writes a secret or a payload down', async () => {
  await opened({ payload: pullRequestPayload('opened', { body: 'private plans' }) });
  const rows = JSON.stringify(await WebhookDelivery.find().lean());
  expect(rows).not.toContain('private plans');
  expect(rows).not.toContain('secret-of-acme');
});

it('listens to nothing but POST', async () => {
  expect((await request(testApp()).get(ENDPOINT)).status).toBe(404);
});
