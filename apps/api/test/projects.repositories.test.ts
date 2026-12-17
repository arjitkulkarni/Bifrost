import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { Component, PullRequest, Repository } from '../src/db/models';
import { setConfigForTests } from '../src/config/env';
import { upstreamError } from '../src/lib/errors';
import {
  handlePullRequestClosed,
  requestGraphSync,
  requestReassessment,
} from '../src/modules/pipeline/service';
import { leaveGitHub } from '../src/modules/projects/leaveGitHub';
import { LocalGitSourceProvider } from '../src/providers/source/localGitSource';
import { setProviders } from '../src/context';
import { client, createProjectFixture, createRepositoryFixture, resetDatabase } from './helpers';
import { fakes, resetFakes } from './setup';
import { TempGitRepository, removeTempFolders } from './source.gitRepository';
import {
  TEST_TOKEN,
  auditEntries,
  candidateDto,
  connectGitHub,
  createComponentRow,
  createPullRequest,
  mockRunnerAvailability,
  people,
  repositoryDto,
} from './projects.support';

vi.mock('../src/modules/pipeline/service');
vi.mock('../src/providers/runners/availability');

const callsOf = (method: string) => fakes.github.calls.filter((call) => call.method === method);

async function setUp() {
  const team = await people();
  await connectGitHub(team.owner);
  const project = await createProjectFixture(team.owner);
  const repository = await createRepositoryFixture(team.owner, project._id, {
    fullName: 'acme/api',
    hookId: 77,
    webhookSecret: 'stored-webhook-secret',
  });
  const base = `/api/v1/projects/${String(project._id)}/repositories`;
  return { ...team, project, repository, base, url: `${base}/${String(repository._id)}` };
}

beforeEach(async () => {
  resetFakes();
  vi.resetAllMocks();
  mockRunnerAvailability();
  setConfigForTests({ PUBLIC_API_URL: 'https://bifrost.example.com', ALLOW_LOCAL_REPOS: 'true' });
  await resetDatabase();
});

describe('the list of repositories', () => {
  it('shows every repository by name with what is known about it', async () => {
    const { owner, viewer, project, repository, base } = await setUp();
    const web = await createRepositoryFixture(owner, project._id, {
      fullName: 'acme/web',
      provider: 'local',
      localPath: 'C:/code/web',
    });
    await Repository.updateOne(
      { _id: repository._id },
      {
        $set: {
          config: { status: 'invalid', issues: ['env: expected object'], raw: null },
          lastSyncError: 'GitHub could not be reached',
          lastSyncedAt: new Date('2026-12-01T00:00:00Z'),
        },
      },
    );
    await createComponentRow(web, { componentKey: 'web' });
    await createComponentRow(web, { componentKey: 'admin' });

    const res = await client(viewer).get(base);
    expect(res.status).toBe(200);
    const [first, second] = res.body.map((item: unknown) => repositoryDto.parse(item));
    expect(res.body).toHaveLength(2);
    expect(first).toMatchObject({
      fullName: 'acme/api',
      configStatus: 'invalid',
      configIssues: ['env: expected object'],
      syncError: 'GitHub could not be reached',
      lastSyncedAt: '2026-12-01T00:00:00.000Z',
      componentCount: 0,
      webhookStatus: 'active',
      runnerStatus: 'github_actions',
    });
    expect(second).toMatchObject({
      fullName: 'acme/web',
      componentCount: 2,
      runnerStatus: 'local',
    });
    expect(res.text).not.toMatch(/stored-webhook-secret|secretEnc|C:\/code/);
  });

  it('says why checks cannot run', async () => {
    const { owner, stranger } = await setUp();
    const project = await createProjectFixture(stranger, 'Without a token');
    await createRepositoryFixture(stranger, project._id, { fullName: 'acme/api' });
    const res = await client(stranger).get(`/api/v1/projects/${String(project._id)}/repositories`);
    expect(res.body[0]).toMatchObject({
      runnerStatus: 'not_configured',
      runnerNote: 'GitHub is not connected',
    });
    expect(owner.organizationId).not.toEqual(stranger.organizationId);
  });

  it('is empty for a project without repositories', async () => {
    const { owner } = await setUp();
    const project = await createProjectFixture(owner, 'Empty');
    const res = await client(owner).get(`/api/v1/projects/${String(project._id)}/repositories`);
    expect([res.status, res.body]).toEqual([200, []]);
  });
});

describe('roles and organisations', () => {
  it('lets each role do what it may do', async () => {
    const { admin, reviewer, developer, viewer, base, url } = await setUp();
    const body = { provider: 'github', fullName: 'acme/new' };
    for (const person of [viewer, developer, reviewer]) {
      expect((await client(person).get(base)).status).toBe(200);
      expect((await client(person).post(base, body)).status).toBe(403);
      expect((await client(person).delete(url)).status).toBe(403);
    }
    expect((await client(viewer).post(`${url}/sync`)).status).toBe(403);
    expect((await client(viewer).get(`${url}/candidates`)).status).toBe(403);
    expect((await client(developer).post(`${url}/sync`)).status).toBe(202);
    expect((await client(developer).get(`${url}/candidates`)).status).toBe(200);
    expect((await client(admin).post(base, body)).status).toBe(201);
    expect((await client(null).get(base)).status).toBe(401);
  });

  it('hides repositories of other organisations and other projects', async () => {
    const { owner, stranger, repository, base, url } = await setUp();
    await connectGitHub(stranger);
    const theirs = await createProjectFixture(stranger, 'Theirs');
    const sibling = await createProjectFixture(owner, 'Sibling');
    const id = String(repository._id);
    const attempts = [
      { session: stranger, root: base, path: url },
      {
        session: stranger,
        root: null,
        path: `/api/v1/projects/${String(theirs._id)}/repositories/${id}`,
      },
      {
        session: owner,
        root: null,
        path: `/api/v1/projects/${String(sibling._id)}/repositories/${id}`,
      },
      { session: owner, root: null, path: `${base}/${String(new Types.ObjectId())}` },
      { session: owner, root: null, path: `${base}/not-an-id` },
    ];
    for (const { session, root, path } of attempts) {
      const api = client(session);
      if (root) {
        expect((await api.get(root)).status).toBe(404);
        const body = { provider: 'github', fullName: 'acme/new' };
        expect((await api.post(root, body)).status).toBe(404);
      }
      expect((await api.delete(path)).status).toBe(404);
      expect((await api.post(`${path}/sync`)).status).toBe(404);
      expect((await api.get(`${path}/candidates`)).status).toBe(404);
    }
    expect(await Repository.countDocuments()).toBe(1);
    expect(fakes.github.calls).toEqual([]);
    expect(requestGraphSync).not.toHaveBeenCalled();
  });
});

describe('synchronising a repository', () => {
  it('asks for a new graph of the project', async () => {
    const { developer, project, repository, url } = await setUp();
    const res = await client(developer).post(`${url}/sync`);
    expect([res.status, res.text]).toEqual([202, '']);
    expect(requestGraphSync).toHaveBeenCalledExactlyOnceWith(String(project._id));
    const entries = await auditEntries(developer);
    expect(entries.map((e) => [e.action, e.target.id, e.metadata])).toEqual([
      ['graph.sync_requested', String(repository._id), { repository: 'acme/api' }],
    ]);
  });
});

describe('disconnecting a repository', () => {
  it('removes the webhook, the repository and its components, and keeps the history', async () => {
    const { admin, owner, project, repository, url } = await setUp();
    const web = await createRepositoryFixture(owner, project._id, { fullName: 'acme/web' });
    await createComponentRow(repository, { componentKey: 'api' });
    await createComponentRow(repository, { componentKey: 'own', source: 'manual' });
    await createComponentRow(web, { componentKey: 'web' });
    const open = await createPullRequest(owner, repository, { number: 1 });
    const merged = await createPullRequest(owner, repository, { number: 2, githubState: 'merged' });
    const elsewhere = await createPullRequest(owner, web, { number: 1 });
    vi.mocked(handlePullRequestClosed).mockImplementation(async ({ pullRequestId }) => {
      // The pipeline may still look at the repository while it closes the pull request.
      expect(await Repository.exists({ _id: repository._id })).not.toBeNull();
      await PullRequest.updateOne({ _id: pullRequestId }, { $set: { githubState: 'closed' } });
    });

    const res = await client(admin).delete(url);

    expect([res.status, res.text]).toEqual([204, '']);
    expect(callsOf('deleteWebhook').map((c) => c.args)).toEqual([['acme', 'api', 77]]);
    expect((await Repository.find().lean()).map((r) => r.fullName)).toEqual(['acme/web']);
    expect((await Component.find().lean()).map((c) => c.componentKey)).toEqual(['web']);
    expect(handlePullRequestClosed).toHaveBeenCalledTimes(1);
    expect(vi.mocked(handlePullRequestClosed).mock.calls[0]?.[0]).toMatchObject({
      pullRequestId: String(open._id),
      merged: false,
      mergeSha: null,
      actor: { type: 'user', id: String(admin.userId) },
    });
    const rows = await PullRequest.find().sort({ _id: 1 }).lean();
    expect(rows.map((r) => [String(r._id), r.githubState])).toEqual([
      [String(open._id), 'closed'],
      [String(merged._id), 'merged'],
      [String(elsewhere._id), 'open'],
    ]);
    expect(requestGraphSync).toHaveBeenCalledExactlyOnceWith(String(project._id));
    expect(requestReassessment).toHaveBeenCalledExactlyOnceWith(String(project._id));
    const entries = await auditEntries(admin);
    expect(entries.map((e) => [e.action, e.target.id, e.metadata])).toEqual([
      ['repository.disconnected', String(repository._id), { repository: 'acme/api' }],
    ]);
    expect((await client(admin).delete(url)).status).toBe(404);
  });

  it('ends the checks that GitHub shows as pending', async () => {
    const { admin, owner, project, repository, url } = await setUp();
    const web = await createRepositoryFixture(owner, project._id, { fullName: 'acme/web' });
    const sha = (digit: string) => digit.repeat(40);
    const rows = [
      { number: 1, headSha: sha('1'), pipelineState: 'validating' },
      { number: 2, headSha: sha('2'), pipelineState: 'reported' },
      { number: 3, headSha: sha('3'), pipelineState: 'received', githubState: 'closed' },
    ] as const;
    for (const row of rows) await createPullRequest(owner, repository, row);
    await createPullRequest(owner, web, { pipelineState: 'analysing' });

    await client(admin).delete(url).expect(204);

    expect(fakes.github.statuses).toEqual([
      {
        owner: 'acme',
        name: 'api',
        sha: sha('1'),
        state: 'error',
        context: 'bifrost/readiness',
        description: expect.stringContaining('the repository was disconnected'),
      },
    ]);
    expect(fakes.github.statuses[0]!.description.length).toBeLessThanOrEqual(140);
  });

  it('does not depend on GitHub, and records what had to stay there', async () => {
    const { admin, owner, repository, url } = await setUp();
    await createPullRequest(owner, repository, { number: 8, pipelineState: 'assessing' });
    const down = upstreamError('github', `down ${TEST_TOKEN}`);
    Object.assign(fakes.github.errors, { deleteWebhook: down, setCommitStatus: down });
    expect((await client(admin).delete(url)).status).toBe(204);
    expect(await Repository.countDocuments()).toBe(0);
    const entries = await auditEntries(admin);
    const left = { webhooksLeftOnGitHub: ['acme/api'], pendingOnGitHub: ['acme/api#8'] };
    expect(entries.map((e) => [e.target.id, e.metadata])).toEqual([
      [String(repository._id), { repository: 'acme/api', ...left }],
    ]);
  });

  it('does not wait for GitHub longer than a few seconds', async () => {
    const { owner, repository } = await setUp();
    fakes.github.deleteWebhook = () => new Promise(() => undefined);
    const { organizationId } = owner;
    const rows = Array.from({ length: 6 }, () => repository.toObject());
    const started = Date.now();
    const left = await leaveGitHub(organizationId, rows, [], 200);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(left).toEqual({ webhooksLeftOnGitHub: Array(6).fill('acme/api') });
  });

  it('only records it once when two people do it at the same time', async () => {
    const { admin, owner, url } = await setUp();
    const answers = await Promise.all([client(admin).delete(url), client(owner).delete(url)]);
    for (const { status } of answers) expect([204, 404]).toContain(status);
    expect(await auditEntries(admin, 'repository.disconnected')).toHaveLength(1);
  });

  it('can be connected again afterwards', async () => {
    const { admin, base, url } = await setUp();
    await client(admin).delete(url).expect(204);
    const res = await client(admin).post(base, { provider: 'github', fullName: 'acme/api' });
    expect(res.status).toBe(201);
    expect(res.body.webhookStatus).toBe('active');
  });
});

describe('analysis candidates on GitHub', () => {
  it('lists open pull requests and the reports that exist for their commit', async () => {
    const { developer, owner, repository, url } = await setUp();
    const head = (n: number) => String(n).repeat(40);
    fakes.github.addPullRequest('acme/api', {
      number: 5,
      headSha: head(5),
      title: 'x'.repeat(400),
    });
    fakes.github.addPullRequest('acme/api', {
      number: 6,
      headSha: head(6),
      title: 'Rename name to fullName',
      author: 'ada',
      baseBranch: 'release',
      headBranch: 'feature/rename',
      updatedAt: '2026-12-01T10:00:00Z',
    });
    // Another pull request with the same head, and one that moved on since its analysis.
    fakes.github.addPullRequest('acme/api', { number: 7, headSha: head(6) });
    fakes.github.addPullRequest('acme/api', { number: 8, headSha: head(8) });
    fakes.github.addPullRequest('acme/api', { number: 9, headSha: head(9), state: 'closed' });
    const analysed = await createPullRequest(owner, repository, { number: 6, headSha: head(6) });
    await createPullRequest(owner, repository, { number: 8, headSha: head(1) });

    const res = await client(developer).get(`${url}/candidates`);
    expect(res.status).toBe(200);
    const list = res.body.map((item: unknown) => candidateDto.parse(item));
    expect(list.map((c: { number: number }) => c.number)).toEqual([5, 6, 7, 8]);
    expect(list[0].title).toHaveLength(300);
    expect(list[1]).toEqual({
      number: 6,
      title: 'Rename name to fullName',
      headRef: 'feature/rename',
      headSha: head(6),
      baseRef: 'release',
      author: 'ada',
      updatedAt: '2026-12-01T10:00:00Z',
      pullRequestId: String(analysed._id),
    });
    expect([list[0], list[2], list[3]].map((c) => c.pullRequestId)).toEqual([null, null, null]);
  });

  it.each([
    [404, 422, 'was deleted, renamed or made private'],
    [401, 422, 'does not accept the access token'],
    [429, 502, 'request limit of GitHub'],
    [503, 502, 'GitHub could not be reached'],
  ])('explains an answer %i of GitHub', async (status, expected, text) => {
    const { developer, url } = await setUp();
    fakes.github.errors.listOpenPullRequests = upstreamError('github', 'no', { status });
    const res = await client(developer).get(`${url}/candidates`);
    expect(res.status).toBe(expected);
    expect(res.body.error.message).toContain(text);
  });

  it('does not blame GitHub for a mistake of the server', async () => {
    const { developer, url } = await setUp();
    fakes.github.errors.listOpenPullRequests = new TypeError('pulls is not iterable');
    const res = await client(developer).get(`${url}/candidates`);
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('internal_error');
    expect(res.text).not.toContain('iterable');
  });

  it('needs a token', async () => {
    const { stranger } = await setUp();
    const project = await createProjectFixture(stranger, 'Without a token');
    const { _id } = await createRepositoryFixture(stranger, project._id, { fullName: 'acme/api' });
    const url = `/api/v1/projects/${String(project._id)}/repositories/${String(_id)}/candidates`;
    const res = await client(stranger).get(url);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toContain('Integrations');
  });
});

describe('analysis candidates of a local repository', () => {
  afterAll(removeTempFolders);

  it('lists the branches with new commits, newest first', async () => {
    const { owner, developer, project, base } = await setUp();
    setProviders({ source: () => new LocalGitSourceProvider() });
    const repo = await TempGitRepository.create();
    await repo.commit('first', { 'a.txt': 'a' });
    await repo.git('branch', 'untouched');
    await repo.git('checkout', '--quiet', '-b', 'feature/older');
    const older = await repo.commit('Add a field\n\nWith a long explanation', { 'a.txt': 'b' });
    await repo.git('checkout', '--quiet', '-b', 'feature/newer', 'main');
    const newer = await repo.commit('Rename name to fullName', { 'b.txt': 'b' });
    await repo.git('branch', 'same-commit');
    await repo.git('checkout', '--quiet', 'main');
    await repo.commit('main goes on', { 'c.txt': 'c' });
    const { _id } = await createRepositoryFixture(owner, project._id, {
      fullName: 'acme/local',
      provider: 'local',
      localPath: repo.path,
    });
    const row = { _id, projectId: project._id, repoKey: 'acme/local', fullName: 'acme/local' };
    const analysed = await createPullRequest(owner, row, {
      headSha: newer,
      headBranch: 'feature/newer',
    });

    const res = await client(developer).get(`${base}/${String(_id)}/candidates`);
    expect(res.status).toBe(200);
    const list = res.body.map((item: unknown) => candidateDto.parse(item));
    expect(list.map((c: { headRef: string }) => c.headRef).sort()).toEqual([
      'feature/newer',
      'feature/older',
      'same-commit',
    ]);
    expect(list.at(-1)).toEqual({
      number: null,
      title: 'Add a field',
      headRef: 'feature/older',
      headSha: older,
      baseRef: 'main',
      author: 'Ada Author',
      updatedAt: expect.stringContaining('2026-01-01'),
      pullRequestId: null,
    });
    for (const candidate of list.slice(0, 2)) {
      expect(candidate).toMatchObject({
        headSha: newer,
        title: 'Rename name to fullName',
        pullRequestId: String(analysed._id),
      });
    }
  });

  it('says what is wrong when the folder is gone or no longer allowed', async () => {
    const { owner, developer, project, base } = await setUp();
    setProviders({ source: () => new LocalGitSourceProvider() });
    const { _id } = await createRepositoryFixture(owner, project._id, {
      fullName: 'acme/local',
      provider: 'local',
      localPath: 'C:/does/not/exist',
    });
    const url = `${base}/${String(_id)}/candidates`;
    const gone = await client(developer).get(url);
    expect(gone.status).toBe(422);
    expect(gone.body.error.message).toContain('does not exist');
    setConfigForTests({ ALLOW_LOCAL_REPOS: 'false' });
    const refused = await client(developer).get(url);
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toContain('ALLOW_LOCAL_REPOS');
  });
});
