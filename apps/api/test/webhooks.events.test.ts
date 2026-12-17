import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { PullRequest, Repository, WebhookDelivery } from '../src/db/models';
import { resetDatabase } from './helpers';
import { resetFakes } from './setup';
import {
  connect,
  deliver,
  deliveriesOf,
  repositoryPayload,
  sha,
  webhookOf,
  type Connected,
  type RepositoryInput,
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

describe('ping', () => {
  const ping = {
    zen: 'Design for failure.',
    hook_id: 12345678,
    hook: { type: 'Repository', id: 12345678, active: true, events: ['pull_request', 'push'] },
  };

  it('marks the webhook as working', async () => {
    await Repository.updateOne(
      { _id: acme.repositoryId },
      { $set: { 'webhook.status': 'error', 'webhook.lastError': 'did not finish' } },
    );
    const payload = { ...ping, repository: repositoryPayload() };
    const res = await deliver({ event: 'ping', payload });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'processed', reason: null });
    expect(await webhookOf(acme)).toMatchObject({ status: 'active', lastError: null });
  });

  it('from a webhook of a whole GitHub organisation has no repository', async () => {
    setConfigForTests({ GITHUB_WEBHOOK_SECRET: 'secret-of-the-server' });
    const payload = { ...ping, organization: { login: 'acme', id: 1 } };
    const call = { event: 'ping', payload, secret: 'secret-of-the-server', hookId: 31337 };
    expect((await deliver(call)).status).toBe(200);
    expect((await deliver({ ...call, secret: 'guessed' })).status).toBe(401);
    const other = await deliver({ ...call, event: 'organization' });
    expect(other.status).toBe(202);
    expect(other.body.status).toBe('ignored');
    expect(await WebhookDelivery.countDocuments()).toBe(0);
  });
});

describe('push', () => {
  const push = (ref: string, more: object = {}, repository: RepositoryInput = {}) =>
    deliver({
      event: 'push',
      payload: {
        ref,
        before: sha('b'),
        after: sha('c'),
        repository: repositoryPayload(repository),
        pusher: { name: 'mara', email: 'mara@example.test' },
        created: false,
        deleted: false,
        forced: false,
        base_ref: null,
        compare: 'https://github.com/acme/customer-api/compare/bbbbbbbbbbbb...cccccccccccc',
        commits: [{ id: sha('c'), message: 'Merge #12', added: [], removed: [], modified: ['a'] }],
        head_commit: { id: sha('c'), message: 'Merge #12' },
        ...more,
      },
    });

  it('to the default branch requests a new dependency graph', async () => {
    const res = await push('refs/heads/main');
    expect(res.body).toEqual({ status: 'processed', reason: null });
    expect(pipeline.requestGraphSync.mock.calls).toEqual([[acme.projectId]]);
  });

  it.each([
    ['another branch', 'refs/heads/topic', {}],
    ['a branch that ends like the default one', 'refs/heads/feature/main', {}],
    ['a tag named like the default branch', 'refs/tags/main', {}],
    ['the default branch, which deletes it', 'refs/heads/main', { deleted: true, after: sha('0') }],
    ['a branch that is deleted', 'refs/heads/topic', { deleted: true, after: sha('0') }],
  ])('to %s does not', async (_what, ref, more) => {
    const res = await push(ref, more);
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('ignored');
    expect(pipeline.requestGraphSync).not.toHaveBeenCalled();
  });

  it('goes by what GitHub calls the default branch today', async () => {
    const renamed = { defaultBranch: 'trunk' };
    expect((await push('refs/heads/trunk', {}, renamed)).body.status).toBe('processed');
    expect((await push('refs/heads/main', {}, renamed)).body.status).toBe('ignored');
    expect(pipeline.requestGraphSync).toHaveBeenCalledTimes(1);
  });
});

describe('workflow_run', () => {
  const run = (change: object = {}, action = 'completed') =>
    deliver({
      event: 'workflow_run',
      payload: {
        action,
        workflow_run: {
          id: 30433642,
          name: 'Bifröst validation',
          node_id: 'MDEyOldvcmtmbG93IFJ1bjI2OTI4OQ==',
          head_branch: 'main',
          head_sha: sha('b'),
          path: '.github/workflows/bifrost-validate.yml',
          display_title: 'Bifröst validation 65a1b2c3d4e5f60718293a4b',
          run_number: 562,
          event: 'workflow_dispatch',
          status: action === 'completed' ? 'completed' : 'in_progress',
          conclusion: action === 'completed' ? 'success' : null,
          workflow_id: 159038,
          html_url: 'https://github.com/acme/customer-api/actions/runs/30433642',
          pull_requests: [],
          repository: repositoryPayload(),
          head_repository: repositoryPayload(),
          ...change,
        },
        workflow: { id: 159038, path: '.github/workflows/bifrost-validate.yml' },
        repository: repositoryPayload(),
      },
    });

  beforeEach(() => {
    pipeline.handleRunnerCompleted.mockImplementation(
      async ({ correlationId }) => correlationId === '65a1b2c3d4e5f60718293a4b',
    );
  });

  it('hands the result of our workflow over', async () => {
    const res = await run();
    expect(res.body).toEqual({ status: 'processed', reason: null });
    expect(pipeline.handleRunnerCompleted.mock.calls).toEqual([
      [
        {
          repositoryId: acme.repositoryId,
          correlationId: '65a1b2c3d4e5f60718293a4b',
          externalRunId: 30433642,
          conclusion: 'success',
          htmlUrl: 'https://github.com/acme/customer-api/actions/runs/30433642',
        },
      ],
    ]);
  });

  it.each([
    ['stands at the start of the title', { display_title: '65a1b2c3d4e5f60718293a4b, checks' }],
    ['stands in brackets', { display_title: 'Checks (65a1b2c3d4e5f60718293a4b)' }],
    ['belongs to a run that was cancelled', { conclusion: 'cancelled' }],
    ['belongs to a path with a branch', { path: '.github/workflows/bifrost-validate.yml@main' }],
  ])('finds the id when it %s', async (_what, change) => {
    expect((await run(change)).body.status).toBe('processed');
  });

  it.each([
    ['another workflow', { path: '.github/workflows/ci.yml' }],
    ['a workflow whose name ends the same', { path: '.github/workflows/x/bifrost-validate.yml' }],
    ['a run that a pull request started', { event: 'pull_request' }],
    ['a run that a push started', { event: 'push' }],
    // The file comes from that branch, so whoever can push to it decides what it does.
    ['a run on the branch of a pull request', { head_branch: 'topic' }],
    ['a run without a branch', { head_branch: null }],
  ])('does not believe %s', async (_what, change) => {
    const res = await run(change);
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('ignored');
    expect(pipeline.handleRunnerCompleted).not.toHaveBeenCalled();
  });

  it('ignores runs that are unknown or not finished', async () => {
    expect((await run({ display_title: 'Started by hand' })).body.status).toBe('ignored');
    expect((await run({ display_title: null })).body.status).toBe('ignored');
    expect((await run({}, 'requested')).body.status).toBe('ignored');
    expect((await run({}, 'in_progress')).body.status).toBe('ignored');
    expect(await deliveriesOf(acme)).toHaveLength(4);
  });

  it('does not try a long title word by word', async () => {
    await run({ display_title: Array.from({ length: 500 }, (_, i) => `word${i}`).join(' ') });
    expect(pipeline.handleRunnerCompleted).toHaveBeenCalledTimes(10);
  });

  it('follows the workflow file that is set for the repository', async () => {
    await Repository.updateOne(
      { _id: acme.repositoryId },
      { $set: { 'runner.workflowFile': 'checks.yml' } },
    );
    expect((await run()).body.status).toBe('ignored');
    const renamed = await run({ path: '.github/workflows/checks.yml' });
    expect(renamed.body.status).toBe('processed');
  });
});

describe('deployment_status', () => {
  const status = (change: object = {}, deployment: object = {}) =>
    deliver({
      event: 'deployment_status',
      payload: {
        action: 'created',
        deployment_status: {
          id: 115168,
          state: 'success',
          creator: { login: 'vercel[bot]', id: 35613825, type: 'Bot' },
          description: '',
          environment: 'Preview',
          target_url: 'https://vercel.com/acme/web/9f8e7d',
          environment_url: 'https://customer-api-git-topic-acme.vercel.app',
          log_url: 'https://vercel.com/acme/web/9f8e7d',
          created_at: '2026-01-05T09:10:00Z',
          ...change,
        },
        deployment: {
          id: 145988746,
          sha: sha('a'),
          ref: 'topic',
          task: 'deploy',
          payload: {},
          original_environment: 'Preview',
          environment: 'Preview',
          creator: { login: 'vercel[bot]', id: 35613825, type: 'Bot' },
          created_at: '2026-01-05T09:09:00Z',
          ...deployment,
        },
        repository: repositoryPayload(),
      },
    });
  const handed = () => pipeline.handlePreviewDeployment.mock.calls.map(([input]) => input);

  it('hands the address of a finished deployment over', async () => {
    const res = await status();
    expect(res.body).toEqual({ status: 'processed', reason: null });
    expect(handed()).toEqual([
      {
        repositoryId: acme.repositoryId,
        sha: sha('a'),
        url: 'https://customer-api-git-topic-acme.vercel.app/',
        externalId: '145988746',
        environment: 'Preview',
        state: 'success',
        provider: 'vercel',
      },
    ]);
  });

  it.each([
    ['queued', 'pending'],
    ['waiting', 'pending'],
    ['pending', 'pending'],
    ['in_progress', 'pending'],
    ['failure', 'failure'],
    ['error', 'error'],
    ['inactive', 'inactive'],
  ])('%s means %s', async (state, expected) => {
    expect((await status({ state })).body.status).toBe('processed');
    expect(handed()[0]).toMatchObject({ state: expected });
  });

  it.each([
    ['github-actions[bot]', 'github'],
    ['mara', 'github'],
    ['netlify[bot]', 'other'],
    [undefined, 'github'],
  ])('made by %s counts as %s', async (login, provider) => {
    await status({}, { creator: login === undefined ? null : { login } });
    expect(handed()[0]).toMatchObject({ provider });
  });

  it.each([
    ['nothing', { environment_url: '' }],
    ['no field', { environment_url: undefined }],
    ['a script', { environment_url: 'javascript:alert(1)' }],
    ['a word', { environment_url: 'preview' }],
  ])('has no address when there is %s', async (_what, change) => {
    await status(change);
    // The page with the log would answer every check with 200.
    expect(handed()[0]).toMatchObject({ url: null });
  });

  it('is ignored with a state that does not exist', async () => {
    for (const state of ['exploded', 'constructor', '__proto__']) {
      expect((await status({ state })).body.status).toBe('ignored');
    }
    expect(handed()).toEqual([]);
  });

  it('is refused without a full commit id', async () => {
    const res = await status({}, { sha: 'main' });
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].path).toBe('deployment.sha');
  });
});

it.each([
  ['delete', { ref: 'topic', ref_type: 'branch' }],
  ['create', { ref: 'topic', ref_type: 'branch' }],
  ['issues', { action: 'opened' }],
  ['star', { action: 'created' }],
  ['constructor', {}],
])('accepts and ignores the event %s', async (event, payload) => {
  const res = await deliver({
    event,
    payload: { ...payload, repository: repositoryPayload() },
  });
  expect(res.status).toBe(202);
  expect(res.body).toEqual({ status: 'ignored', reason: 'Bifröst does not use this event' });
  expect(await deliveriesOf(acme)).toEqual([expect.objectContaining({ event, status: 'ignored' })]);
  expect(await PullRequest.countDocuments()).toBe(0);
  for (const mock of Object.values(pipeline)) expect(mock).not.toHaveBeenCalled();
});
