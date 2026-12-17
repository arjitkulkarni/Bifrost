import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { Deployment, Job, PullRequest } from '../src/db/models';
import * as deliveries from '../src/modules/webhooks/deliveries';
import {
  client,
  createProjectFixture,
  loadAllJobHandlers,
  loginAs,
  resetDatabase,
  runJobsUntilIdle,
  type TestSession,
} from './helpers';
import { fakes, resetFakes } from './setup';
import {
  REPOSITORY,
  T,
  deliver,
  pullRequestPayload,
  repositoryPayload,
  sha,
  type Delivery,
} from './webhooks.helpers';

/**
 * A webhook from its installation to its end: GitHub gets the address and the secret from the route
 * that connects a repository. The other webhook tests write the stored repository themselves.
 */

interface Installed {
  session: TestSession;
  project: string;
  repository: string;
  repositoryId: string;
  hookId: number;
  /** What GitHub was told. */
  path: string;
  secret: string;
}

const send = (
  { hookId, path, secret }: Pick<Installed, 'hookId' | 'path' | 'secret'>,
  delivery: Omit<Delivery, 'hookId' | 'path' | 'secret'>,
) => deliver({ ...delivery, hookId, path, secret });

const aboutPull = (...about: Parameters<typeof pullRequestPayload>) => ({
  event: 'pull_request',
  payload: pullRequestPayload(...about),
});

/** Connects the repository for a new organisation. GitHub sends a ping before it even answers. */
async function install(hookId: number): Promise<Installed> {
  const session = await loginAs('owner');
  const project = `/api/v1/projects/${String((await createProjectFixture(session))._id)}`;
  let told = { hookId, path: '', secret: '' };
  vi.spyOn(fakes.github, 'createWebhook').mockImplementationOnce(async (_owner, _name, hook) => {
    const { pathname, search } = new URL(hook.url);
    told = { hookId, path: pathname + search, secret: hook.secret };
    const payload = {
      zen: 'Design for failure.',
      hook_id: hookId,
      repository: repositoryPayload(),
    };
    const pong = await send(told, { event: 'ping', payload });
    expect(pong.status).toBe(200);
    expect(pong.body).toEqual({ status: 'processed', reason: null });
    return { hookId };
  });
  const res = await client(session).post(`${project}/repositories`, {
    provider: 'github',
    fullName: REPOSITORY.fullName,
  });
  expect(res.status).toBe(201);
  expect(res.body).toMatchObject({ webhookStatus: 'active', webhookError: null });
  const repositoryId = res.body.id as string;
  const repository = `${project}/repositories/${repositoryId}`;
  return { session, project, repository, repositoryId, ...told };
}

const pulls = () => PullRequest.find().sort({ number: 1 }).lean();
const waitingAnalyses = () => Job.countDocuments({ type: 'pr.analyse', status: 'queued' });

beforeAll(loadAllJobHandlers);
beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  setConfigForTests({
    GITHUB_TOKEN: 'not-a-real-token',
    PUBLIC_API_URL: 'https://bifrost.example.com',
  });
  vi.spyOn(fakes.github, 'getRepository').mockResolvedValue({
    id: REPOSITORY.id,
    fullName: REPOSITORY.fullName,
    defaultBranch: 'main',
    htmlUrl: `https://github.com/${REPOSITORY.fullName}`,
    private: true,
    canAdmin: true,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  setConfigForTests({ GITHUB_TOKEN: undefined, PUBLIC_API_URL: undefined });
});

it('is accepted from the ping on that GitHub sends during the installation', async () => {
  const acme = await install(501);
  const res = await send(acme, aboutPull('opened'));
  expect(res.status).toBe(202);
  expect(res.body).toEqual({ status: 'processed', reason: null });
  expect(await pulls()).toEqual([
    expect.objectContaining({ number: 12, headSha: sha('a'), githubState: 'open' }),
  ]);
  expect(await waitingAnalyses()).toBe(1);
});

it('speaks for its own organisation, also at the address of another one', async () => {
  const acme = await install(501);
  const globex = await install(502);
  expect(acme.path).not.toBe(globex.path);
  await send(acme, aboutPull('opened', { number: 1 }));
  await send(globex, aboutPull('opened', { number: 2 }));
  // Whoever sends a request chooses its address. What counts is whose secret signed it.
  await send({ ...acme, path: globex.path }, aboutPull('opened', { number: 3 }));
  const found = (await pulls()).map((pull) => [pull.number, String(pull.repositoryId)]);
  expect(found).toEqual([
    [1, acme.repositoryId],
    [2, globex.repositoryId],
    [3, acme.repositoryId],
  ]);
});

describe.each([
  ['the repository was disconnected', 'repository'],
  ['the project was deleted', 'project'],
] as const)('when %s', (_title, what) => {
  const remove = async (installed: Installed) => {
    const res = await client(installed.session).delete(installed[what]);
    expect(res.status).toBe(204);
  };

  /** The signature has been checked and the event is about to be handled when it happens. */
  const removeMeanwhile = (installed: Installed) => {
    const { claimDelivery } = deliveries;
    vi.spyOn(deliveries, 'claimDelivery').mockImplementationOnce(async (info) => {
      const claim = await claimDelivery(info);
      await remove(installed);
      return claim;
    });
  };
  const tooLate = { status: 'ignored', reason: 'The repository is no longer connected' };

  it('events are refused like those of any unknown repository', async () => {
    const acme = await install(501);
    const payload = pullRequestPayload('opened', { repository: { id: 1, fullName: 'a/unknown' } });
    const unknown = await send(acme, { event: 'pull_request', payload });
    await remove(acme);
    const res = await send(acme, aboutPull('opened'));
    expect(res.status).toBe(401);
    expect(res.body.error.message).toBe(unknown.body.error.message);
    expect(await pulls()).toEqual([]);
  });

  it.each([
    ['opened', {}],
    ['closed', { merged: true }],
  ] as const)('a pull request that was %s at that moment leaves nothing', async (action, input) => {
    const acme = await install(501);
    removeMeanwhile(acme);
    const res = await send(acme, aboutPull(action, input));
    expect(res.status).toBe(202);
    expect(res.body).toEqual(tooLate);
    // Nobody would ever report its end, so it would wait in every list for good.
    expect(await pulls()).toEqual([]);
    expect(await waitingAnalyses()).toBe(0);
  });

  it.each([
    ['push', { ref: 'refs/heads/main', deleted: false }],
    [
      'workflow_run',
      {
        action: 'completed',
        workflow_run: {
          id: 30433642,
          path: '.github/workflows/bifrost-validate.yml',
          event: 'workflow_dispatch',
          head_branch: 'main',
          display_title: 'Bifröst validation 65a1b2c3d4e5f60718293a4b',
          conclusion: 'success',
          html_url: 'https://github.com/acme/customer-api/actions/runs/30433642',
        },
      },
    ],
    [
      'deployment_status',
      {
        action: 'created',
        deployment: { id: 145988746, sha: sha('a'), environment: 'Preview', creator: null },
        deployment_status: { state: 'success', environment_url: 'https://topic-acme.vercel.app' },
      },
    ],
  ])('a %s event at that moment ends quietly', async (event, about) => {
    const acme = await install(501);
    await send(acme, aboutPull('opened'));
    removeMeanwhile(acme);
    const payload = { ...about, repository: repositoryPayload() };
    expect((await send(acme, { event, payload })).status).toBe(202);
    await runJobsUntilIdle();
    expect(await Job.find({ status: { $ne: 'succeeded' } }).lean()).toEqual([]);
    expect(await Deployment.countDocuments()).toBe(0);
  });

  it('a pull request that was reopened at that moment does not stay open', async () => {
    const acme = await install(501);
    await send(acme, aboutPull('opened'));
    await send(acme, aboutPull('closed', { at: T(1) }));
    await runJobsUntilIdle();
    removeMeanwhile(acme);
    const res = await send(acme, aboutPull('reopened', { at: T(2) }));
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('ignored');
    // Deleting a project takes the history along, disconnecting a repository keeps it.
    const left = (await pulls()).map(({ githubState }) => githubState);
    expect(left).toEqual(what === 'project' ? [] : ['closed']);
    expect(await waitingAnalyses()).toBe(0);
  });
});
