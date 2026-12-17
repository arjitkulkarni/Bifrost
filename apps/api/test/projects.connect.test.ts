import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { Project, Repository } from '../src/db/models';
import { decryptSecret } from '../src/lib/crypto';
import { upstreamError } from '../src/lib/errors';
import { requestGraphSync } from '../src/modules/pipeline/service';
import { isPublicAddress } from '../src/modules/projects/webhookInstall';
import {
  client,
  createProjectFixture,
  createRepositoryFixture,
  loginAs,
  resetDatabase,
  type TestSession,
} from './helpers';
import { fakes, resetFakes } from './setup';
import { setConfigForTests } from '../src/config/env';
import { TempGitRepository, removeTempFolders, tempFolder } from './source.gitRepository';
import {
  TEST_TOKEN,
  auditEntries,
  connectGitHub,
  mockRunnerAvailability,
  repositoryDto,
  storedRepository,
} from './projects.support';

vi.mock('../src/modules/pipeline/service');
vi.mock('../src/providers/runners/availability');

const PUBLIC = 'https://bifrost.example.com';

async function setUp(options: { hasToken?: boolean } = {}) {
  const admin = await loginAs('admin');
  if (options.hasToken !== false) await connectGitHub(admin);
  const project = await createProjectFixture(admin);
  return { admin, project, url: `/api/v1/projects/${String(project._id)}/repositories` };
}

const github = (fullName: string, installWebhook?: boolean) => ({
  provider: 'github',
  fullName,
  ...(installWebhook === undefined ? {} : { installWebhook }),
});

const callsOf = (method: string) => fakes.github.calls.filter((call) => call.method === method);
const refusal = (status: number, message = 'refused') =>
  upstreamError('github', `create webhook failed (HTTP ${status}): ${message}`, { status });

beforeEach(async () => {
  resetFakes();
  vi.resetAllMocks();
  mockRunnerAvailability();
  setConfigForTests({ PUBLIC_API_URL: PUBLIC, ALLOW_LOCAL_REPOS: 'true' });
  await resetDatabase();
});

describe('connecting a GitHub repository', () => {
  it('stores it, installs a webhook with its own secret and asks for a graph', async () => {
    const { admin, project, url } = await setUp();
    const res = await client(admin).post(url, github('acme/customer-api'));
    expect(res.status).toBe(201);
    expect(repositoryDto.parse(res.body)).toMatchObject({
      projectId: String(project._id),
      provider: 'github',
      repoKey: 'acme/customer-api',
      fullName: 'acme/customer-api',
      defaultBranch: 'main',
      htmlUrl: 'https://github.com/acme/customer-api',
      configStatus: 'unknown',
      webhookStatus: 'active',
      webhookError: null,
      runnerStatus: 'github_actions',
      runnerNote: null,
      lastSyncedAt: null,
      syncError: null,
      componentCount: 0,
    });
    const stored = await storedRepository(res.body.id);
    expect(stored).toMatchObject({
      owner: 'acme',
      name: 'customer-api',
      githubRepoId: 9012,
      runner: { mode: 'github_actions', workflowFile: 'bifrost-validate.yml' },
      webhook: { hookId: 1000, status: 'active' },
    });
    expect(decryptSecret(stored.webhook.secretEnc!)).toMatch(/^[\w-]{43}$/);
    expect(callsOf('createWebhook')[0]?.args).toEqual([
      'acme',
      'customer-api',
      {
        url: `${PUBLIC}/api/v1/webhooks/github?repository=${res.body.id}`,
        secret: '[redacted]',
        events: ['pull_request', 'push', 'workflow_run', 'deployment_status'],
      },
    ]);
    expect(requestGraphSync).toHaveBeenCalledExactlyOnceWith(String(project._id));
    const entries = await auditEntries(admin);
    expect(entries.map((e) => [e.action, e.target, e.metadata])).toEqual([
      [
        'repository.connected',
        { type: 'repository', id: res.body.id },
        { repository: 'acme/customer-api', provider: 'github' },
      ],
    ]);
    const secret = decryptSecret(stored.webhook.secretEnc!);
    expect(JSON.stringify([res.body, entries])).not.toContain(secret);
    expect(JSON.stringify([res.body, entries])).not.toContain(TEST_TOKEN);
  });

  it('says where to connect GitHub when there is no token', async () => {
    const { admin, url } = await setUp({ hasToken: false });
    const res = await client(admin).post(url, github('acme/customer-api'));
    expect(res.status).toBe(422);
    expect(res.body.error.message).toContain('Integrations');
    expect(await Repository.countDocuments()).toBe(0);
  });

  it('uses the spelling of GitHub', async () => {
    const { admin, url } = await setUp();
    const getRepository = fakes.github.getRepository.bind(fakes.github);
    fakes.github.getRepository = async (owner, name) => ({
      ...(await getRepository(owner, name)),
      fullName: 'acme/customer-service',
    });
    const res = await client(admin).post(url, github('ACME/Customer-API'));
    expect(res.body).toMatchObject({
      repoKey: 'acme/customer-service',
      fullName: 'acme/customer-service',
    });
    // The webhook goes to the repository as it is called now.
    expect(callsOf('createWebhook')[0]?.args.slice(0, 2)).toEqual(['acme', 'customer-service']);
  });

  it.each([
    [404, 422, 'GitHub shows no repository acme/api to this token'],
    [401, 422, 'GitHub does not accept the access token any more'],
    [403, 422, 'may not read acme/api'],
    [500, 502, 'GitHub could not be reached'],
  ])('explains an answer %i of GitHub', async (status, expected, text) => {
    const { admin, url } = await setUp();
    fakes.github.errors.getRepository = refusal(status);
    const res = await client(admin).post(url, github('acme/api'));
    expect(res.status).toBe(expected);
    expect(res.body.error.message).toContain(text);
    expect(await Repository.countDocuments()).toBe(0);
  });

  it('keeps a token out of an error, even when GitHub repeats it', async () => {
    const { admin, url } = await setUp();
    for (const [error, status] of [
      [refusal(500, `no service for ${TEST_TOKEN}`), 502],
      [new Error(`unexpected ${TEST_TOKEN}`), 500],
    ] as const) {
      fakes.github.errors.getRepository = error;
      const res = await client(admin).post(url, github('acme/api'));
      expect(res.status).toBe(status);
      expect(res.text).not.toContain(TEST_TOKEN);
    }
  });

  it.each(['acme', 'acme/api/more', 'a b/c', '../user', 'acme/..', `acme/${'x'.repeat(250)}`])(
    'refuses the name %s',
    async (fullName) => {
      const { admin, url } = await setUp();
      const res = await client(admin).post(url, github(fullName));
      expect(res.status).toBe(400);
      expect(fakes.github.calls).toEqual([]);
    },
  );

  it('does not connect the same repository twice', async () => {
    const { admin, url } = await setUp();
    await client(admin).post(url, github('acme/api')).expect(201);
    const again = await client(admin).post(url, github('Acme/API'));
    expect(again.status).toBe(409);
    expect(again.body.error.message).toBe('acme/api is already connected to this project.');
    expect(callsOf('createWebhook')).toHaveLength(1);
  });

  it('connects once when two requests arrive at the same time', async () => {
    const { admin, url } = await setUp();
    const answers = await Promise.all(
      [1, 2, 3].map(() => client(admin).post(url, github('acme/api'))),
    );
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await Repository.countDocuments()).toBe(1);
    expect(callsOf('createWebhook')).toHaveLength(1);
  });

  it('recognises a repository that was renamed after it was connected', async () => {
    const { admin, project, url } = await setUp();
    // The fake numbers repositories by the length of their name.
    await createRepositoryFixture(admin, project._id, {
      fullName: 'acme/old-nam',
      githubRepoId: 9007,
    });
    const res = await client(admin).post(url, github('acme/new-nam'));
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain('under its earlier name acme/old-nam');
  });

  it('explains a name that another repository of the project still uses as its key', async () => {
    const { admin, project, url } = await setUp();
    const moved = await createRepositoryFixture(admin, project._id, { fullName: 'acme/api' });
    await Repository.updateOne({ _id: moved._id }, { $set: { fullName: 'acme/api-archive' } });
    const res = await client(admin).post(url, github('acme/api'));
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain('acme/api-archive was connected as acme/api');
  });

  it('connects one repository to several projects and organisations, each with its own secret', async () => {
    const first = await setUp();
    const other = await createProjectFixture(first.admin, 'Second project');
    const second = await setUp();
    const urls: [TestSession, string][] = [
      [first.admin, first.url],
      [first.admin, `/api/v1/projects/${String(other._id)}/repositories`],
      [second.admin, second.url],
    ];
    const secrets = new Set<string>();
    for (const [session, url] of urls) {
      const res = await client(session).post(url, github('acme/shared'));
      expect(res.status).toBe(201);
      const stored = await storedRepository(res.body.id);
      secrets.add(decryptSecret(stored.webhook.secretEnc!));
    }
    expect(secrets.size).toBe(3);
    const addresses = callsOf('createWebhook').map((c) => (c.args[2] as { url: string }).url);
    expect(new Set(addresses).size).toBe(3);
  });

  it('leaves nothing behind when the project is deleted at the same time', async () => {
    const { admin, project, url } = await setUp();
    const getRepository = fakes.github.getRepository.bind(fakes.github);
    fakes.github.getRepository = async (owner, name) => {
      await Project.deleteOne({ _id: project._id });
      return getRepository(owner, name);
    };
    const res = await client(admin).post(url, github('acme/api'));
    expect(res.status).toBe(404);
    expect(await Repository.countDocuments()).toBe(0);
    expect(callsOf('createWebhook')).toEqual([]);
  });
});

describe('the webhook of a new repository', () => {
  async function connect(installWebhook?: boolean) {
    const { admin, url } = await setUp();
    const res = await client(admin).post(url, github('acme/api', installWebhook));
    expect(res.status).toBe(201);
    return { body: repositoryDto.parse(res.body), stored: await storedRepository(res.body.id) };
  }

  it('is missing when nobody asked for it', async () => {
    const { body, stored } = await connect(false);
    expect(body.webhookStatus).toBe('missing');
    expect(body.webhookError).toContain('No webhook was requested');
    expect(stored.webhook).toMatchObject({ hookId: null, secretEnc: null });
    expect(callsOf('createWebhook')).toEqual([]);
  });

  it('is missing when GitHub cannot reach the server', async () => {
    setConfigForTests({ PUBLIC_API_URL: 'http://localhost:4000' });
    const { body, stored } = await connect();
    expect(body.webhookStatus).toBe('missing');
    expect(body.webhookError).toContain('PUBLIC_API_URL');
    expect(body.webhookError).toContain('http://localhost:4000');
    expect(stored.webhook.secretEnc).toBeNull();
    expect(callsOf('createWebhook')).toEqual([]);
  });

  it('is an error when the account is no administrator', async () => {
    fakes.github.canAdmin = false;
    const { body } = await connect();
    expect(body.webhookStatus).toBe('error');
    expect(body.webhookError).toContain('not an administrator of acme/api');
    expect(callsOf('createWebhook')).toEqual([]);
  });

  it.each([
    [404, 'right to administer webhooks'],
    [422, 'GitHub refused the webhook for acme/api'],
    [500, 'could not be installed'],
  ])(
    'is an error when GitHub answers %i, and the repository stays connected',
    async (status, text) => {
      fakes.github.errors.createWebhook = refusal(status, `because of ${TEST_TOKEN}`);
      const { body, stored } = await connect();
      expect(body.webhookStatus).toBe('error');
      expect(body.webhookError).toContain(text);
      expect(body.webhookError).not.toContain(TEST_TOKEN);
      // A webhook that is added by hand is checked with the secret of the server.
      expect(stored.webhook).toMatchObject({ hookId: null, secretEnc: null });
    },
  );

  it('is removed again when the repository was disconnected during the installation', async () => {
    const { admin, url } = await setUp();
    const createWebhook = fakes.github.createWebhook.bind(fakes.github);
    fakes.github.createWebhook = async (...args) => {
      const created = await createWebhook(...args);
      await Repository.deleteMany({});
      return created;
    };
    const res = await client(admin).post(url, github('acme/api'));
    expect(res.status).toBe(409);
    expect(callsOf('deleteWebhook').map((c) => c.args)).toEqual([['acme', 'api', 1000]]);
  });

  it.each([
    ['https://bifrost.example.com', true],
    ['https://8.8.8.8', true],
    ['https://[2606:4700::1111]', true],
    ['http://localhost:4000', false],
    ['http://app.localhost', false],
    ['http://127.0.0.1:4000', false],
    ['http://127.1', false],
    ['http://[::1]:4000', false],
    ['http://[fd00::1]', false],
    ['http://10.1.2.3', false],
    ['http://192.168.0.10', false],
    ['http://172.20.0.2', false],
    ['http://172.32.0.2', true],
    ['http://100.64.12.1:4000', false],
    ['http://[::ffff:10.1.2.3]', false],
    ['http://api:4000', false],
    ['http://printer.local', false],
  ])('knows whether %s can be reached from outside', (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected);
  });
});

describe('connecting a local repository', () => {
  afterAll(removeTempFolders);

  const local = (localPath: string, fullName = 'acme/demo') => ({
    provider: 'local',
    localPath,
    fullName,
  });

  it('takes the branch that is checked out as the default one', async () => {
    const { admin, project, url } = await setUp({ hasToken: false });
    const folder = await TempGitRepository.create(undefined, 'trunk');
    await folder.commit('first', { 'a.txt': 'a' });
    const res = await client(admin).post(url, local(folder.path));
    expect(res.status).toBe(201);
    expect(repositoryDto.parse(res.body)).toMatchObject({
      provider: 'local',
      fullName: 'acme/demo',
      defaultBranch: 'trunk',
      htmlUrl: null,
      webhookStatus: 'not_applicable',
      webhookError: null,
      runnerStatus: 'local',
    });
    const stored = await storedRepository(res.body.id);
    expect(stored).toMatchObject({ localPath: folder.path, runner: { mode: 'local' } });
    expect(fakes.github.calls).toEqual([]);
    expect(requestGraphSync).toHaveBeenCalledExactlyOnceWith(String(project._id));
    const [entry] = await auditEntries(admin);
    expect(entry?.metadata).toEqual({ repository: 'acme/demo', provider: 'local' });
    // The path of a folder on the server is nobody's business.
    expect(res.text).not.toContain('bifrost-test-');
  });

  it('is refused when the server does not allow it', async () => {
    setConfigForTests({ ALLOW_LOCAL_REPOS: 'false' });
    const { admin, url } = await setUp();
    const res = await client(admin).post(url, local(await tempFolder()));
    expect(res.status).toBe(403);
    expect(res.body.error.message).toContain('ALLOW_LOCAL_REPOS');
  });

  it('explains what is wrong with the folder', async () => {
    const { admin, url } = await setUp();
    const folder = await tempFolder();
    const relative = await client(admin).post(url, local('some/folder'));
    expect(relative.status).toBe(400);
    expect(relative.body.error.message).toContain('absolute path');
    const missing = await client(admin).post(url, local(join(folder, 'nothing')));
    expect(missing.status).toBe(422);
    expect(missing.body.error.message).toContain('There is no folder');
    const plain = await client(admin).post(url, local(folder));
    expect(plain.status).toBe(422);
    expect(plain.body.error.message).toContain('is not a git repository');
    const outer = await TempGitRepository.create();
    await outer.commit('first', { 'a.txt': 'a' });
    await mkdir(join(outer.path, 'inner'));
    const inner = await client(admin).post(url, local(join(outer.path, 'inner')));
    expect(inner.status).toBe(422);
    expect(inner.body.error.message).toContain('inside another repository');
    expect(await Repository.countDocuments()).toBe(0);
    expect(await auditEntries(admin)).toEqual([]);
  });

  it('does not connect the same folder or name twice', async () => {
    const { admin, url } = await setUp();
    const [folder, other] = [await TempGitRepository.create(), await TempGitRepository.create()];
    await folder.commit('first', { 'a.txt': 'a' });
    await other.commit('first', { 'a.txt': 'a' });
    await client(admin).post(url, local(folder.path)).expect(201);
    const sameFolder = await client(admin).post(url, local(folder.path, 'acme/other'));
    expect(sameFolder.status).toBe(409);
    expect(sameFolder.body.error.message).toContain('This folder is already connected');
    const sameName = await client(admin).post(url, local(other.path));
    expect(sameName.status).toBe(409);
    expect(sameName.body.error.message).toContain('acme/demo is already connected');
  });
});
