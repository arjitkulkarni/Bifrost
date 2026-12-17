import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setProviders } from '../src/context';
import { Component, IntegrationConfig, PullRequest, Release, Repository } from '../src/db/models';
import { upstreamError } from '../src/lib/errors';
import { syncProjectGraph } from '../src/modules/graph/sync';
import { clearModelCache } from '../src/modules/projects/repoModels';
import { LocalGitSourceProvider } from '../src/providers/source/localGitSource';
import { createRepositoryFixture, resetDatabase } from './helpers';
import { fakes, resetFakes } from './setup';
import { TempGitRepository, removeTempFolders } from './source.gitRepository';
import { TEST_TOKEN, auditEntries, createPullRequest } from './projects.support';
import { API_FILES, CONSUMES, WEB_FILES, createWorkspace } from './graph.support';

vi.mock('../src/modules/pipeline/service');

const github = (status: number, message = 'no') =>
  upstreamError('github', `read failed (HTTP ${status}): ${message}`, { status });

type GitHubRepository = Awaited<ReturnType<typeof fakes.github.getRepository>>;

/** What GitHub says about a repository from now on. */
function onGitHub(changes: Partial<GitHubRepository>): void {
  const getRepository = fakes.github.getRepository.bind(fakes.github);
  fakes.github.getRepository = async (owner, name) => ({
    ...(await getRepository(owner, name)),
    ...changes,
  });
}

beforeEach(async () => {
  resetFakes();
  vi.resetAllMocks();
  clearModelCache();
  await resetDatabase();
});

describe('a repository that cannot be read', () => {
  it('does not stop the others and stays in the graph as it was', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    await space.connect('acme/web', WEB_FILES);
    fakes.now = new Date('2026-12-10T08:00:00Z');
    await syncProjectGraph(space.projectId);

    fakes.now = new Date('2026-12-11T08:00:00Z');
    fakes.githubSource.unavailable.set('acme/web', github(404));
    space.push(
      'acme/api',
      { ...API_FILES, 'src/more.ts': 'export const more = 1;\n' },
      'acme/api@2',
    );
    const result = await syncProjectGraph(space.projectId);

    expect(result.failed).toEqual(['acme/web']);
    const nodes = await space.nodeIds();
    expect(nodes).toContain('module:acme/api:src/more.ts');
    expect(nodes).toContain('component:acme/web:web');
    expect(await space.edgeIds()).toContain(CONSUMES);
    expect(await space.generations()).toEqual([result.generation]);
    const project = await space.storedProject();
    expect(project.graphSnapshots).toEqual({
      'acme/api': 'acme/api@2',
      'acme/web': 'acme/web@1',
    });
    expect(project.graphLimitations).toEqual([
      expect.stringMatching(/^acme\/web is shown as it was at commit .* was deleted, renamed/),
    ]);
    expect(await space.repositoryByKey('acme/web')).toMatchObject({
      lastSyncedAt: new Date('2026-12-10T08:00:00Z'),
      lastSyncError: expect.stringContaining('Restore the access or disconnect the repository'),
      config: { status: 'valid' },
    });
    expect(await space.repositoryByKey('acme/api')).toMatchObject({
      lastSyncedAt: fakes.now,
      lastSyncError: null,
    });
    expect(await Component.countDocuments()).toBe(2);
  });

  it('drops a connection to something that no longer exists', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    await space.connect('acme/web', WEB_FILES);
    await syncProjectGraph(space.projectId);
    fakes.githubSource.unavailable.set('acme/web', github(500));
    space.push('acme/api', { 'src/other.ts': 'export const x = 1;\n' }, 'acme/api@2');
    await syncProjectGraph(space.projectId);
    const nodes = await space.nodeIds();
    expect(nodes).toContain('module:acme/web:src/users.ts');
    expect(nodes).not.toContain('endpoint:acme/api:GET /api/users');
    const edges = await space.edgeIds();
    expect(edges).not.toContain(CONSUMES);
    for (const edge of edges) {
      const [from = '', , to = ''] = edge.split('|');
      expect(nodes).toEqual(expect.arrayContaining([from, to]));
    }
  });

  it('is missing when it was never read, and the graph says so', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    await space.connect('acme/web', WEB_FILES);
    fakes.githubSource.unavailable.set('acme/web', github(403, 'Resource not accessible'));
    await syncProjectGraph(space.projectId);
    const project = await space.storedProject();
    expect(project.graphSnapshots).toEqual({ 'acme/api': 'acme/api@1' });
    expect(project.graphLimitations).toEqual([
      expect.stringMatching(/^acme\/web is missing from this graph, .* may not read acme\/web/),
    ]);
    expect(await space.repositoryByKey('acme/web')).toMatchObject({ lastSyncedAt: null });
  });

  it('recovers by itself', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    fakes.githubSource.unavailable.set('acme/api', github(500));
    await syncProjectGraph(space.projectId);
    expect((await space.storedProject()).graphLimitations).toHaveLength(1);
    fakes.githubSource.unavailable.clear();
    await syncProjectGraph(space.projectId);
    expect((await space.storedProject()).graphLimitations).toEqual([]);
    expect(await space.repositoryByKey('acme/api')).toMatchObject({ lastSyncError: null });
  });

  it('keeps a secret out of what is stored, when an error contains one', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    fakes.githubSource.unavailable.set('acme/api', new Error(`fetch failed: ${TEST_TOKEN}`));
    await syncProjectGraph(space.projectId);
    const stored = [await space.storedProject(), await space.repositoryByKey('acme/api')];
    expect(JSON.stringify(stored)).toContain('fetch failed');
    expect(JSON.stringify(stored)).not.toContain(TEST_TOKEN);
  });

  it('asks for a connection to GitHub when the token is gone', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    await IntegrationConfig.deleteMany({});
    fakes.githubSource.resolveRef = async (repo) => {
      if (!repo.token) throw github(401, 'GitHub is not connected');
      return 'unused';
    };
    const { failed } = await syncProjectGraph(space.projectId);
    expect(failed).toEqual(['acme/api']);
    expect(fakes.github.calls).toEqual([]);
    const { lastSyncError } = await space.repositoryByKey('acme/api');
    expect(lastSyncError).toContain('Integrations');
  });
});

describe('a repository that changed on GitHub', () => {
  it('takes over a new name and keeps its place in the graph', async () => {
    const space = await createWorkspace();
    const api = await space.connect('acme/api', API_FILES);
    await space.connect('acme/web', WEB_FILES);
    await syncProjectGraph(space.projectId);
    const before = await space.nodeIds();
    const pull = await createPullRequest(space.owner, api, { number: 3 });
    await Release.create({
      ...space.ref,
      repositoryId: api._id,
      pullRequestId: pull._id,
      prNumber: 3,
      repoFullName: 'acme/api',
      title: 'Change 3',
      mergeSha: 'abc',
      mergedAt: new Date(),
    });
    const { getRepository } = fakes.github;
    fakes.github.getRepository = async (owner, name) => ({
      ...(await getRepository.call(fakes.github, owner, name)),
      ...(name === 'web'
        ? {}
        : {
            id: 9003,
            fullName: 'acme-corp/accounts',
            htmlUrl: 'https://github.com/acme-corp/accounts',
          }),
    });

    await syncProjectGraph(space.projectId);

    expect(await space.repositoryByKey('acme/api')).toMatchObject({
      fullName: 'acme-corp/accounts',
      owner: 'acme-corp',
      name: 'accounts',
      htmlUrl: 'https://github.com/acme-corp/accounts',
      githubRepoId: 9003,
      lastSyncError: null,
    });
    expect(await space.nodeIds()).toEqual(before);
    const stored = await PullRequest.findById(pull._id).lean().orFail();
    expect(stored).toMatchObject({ repoFullName: 'acme-corp/accounts', repoKey: 'acme/api' });
    expect(stored.updatedAt).toEqual(pull.updatedAt);
    expect((await Release.findOne().lean())?.repoFullName).toBe('acme-corp/accounts');
    const entries = await auditEntries(space.owner, 'repository.updated');
    expect(entries.map((e) => [e.actor.type, e.target.id, e.metadata])).toEqual([
      [
        'system',
        String(api._id),
        { repository: 'acme-corp/accounts', changed: ['name'], previousName: 'acme/api' },
      ],
    ]);
    // Once is enough.
    await syncProjectGraph(space.projectId);
    expect(await auditEntries(space.owner, 'repository.updated')).toHaveLength(1);
  });

  it('follows a new default branch', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    await syncProjectGraph(space.projectId);
    fakes.githubSource.addCommit('acme/api', 'trunk@1', { 'src/trunk.ts': '' }, ['trunk']);
    onGitHub({ defaultBranch: 'trunk' });
    await syncProjectGraph(space.projectId);
    expect(await space.repositoryByKey('acme/api')).toMatchObject({
      defaultBranch: 'trunk',
      config: { fetchedSha: 'trunk@1' },
    });
    expect(await space.nodeIds()).toContain('module:acme/api:src/trunk.ts');
    const entries = await auditEntries(space.owner, 'repository.updated');
    expect(entries.map((e) => e.metadata)).toEqual([
      {
        repository: 'acme/api',
        changed: ['defaultBranch'],
        previousBranch: 'main',
        defaultBranch: 'trunk',
      },
    ]);
  });

  it('is not mixed up with another repository that got its name', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    await syncProjectGraph(space.projectId);
    onGitHub({ id: 4711 });
    space.push('acme/api', { 'src/foreign.ts': '' }, 'foreign@1');
    const { failed } = await syncProjectGraph(space.projectId);
    expect(failed).toEqual(['acme/api']);
    const nodes = await space.nodeIds();
    expect(nodes).toContain('module:acme/api:src/app.ts');
    expect(nodes).not.toContain('module:acme/api:src/foreign.ts');
    expect(await space.repositoryByKey('acme/api')).toMatchObject({
      githubRepoId: 9003,
      lastSyncError: expect.stringContaining('a different repository under the name acme/api'),
    });
  });
});

describe('a config file that became invalid', () => {
  it('is reported, and the known components stay', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    await syncProjectGraph(space.projectId);
    space.push('acme/api', { ...API_FILES, 'bifrost.config.json': '{ "components": ' }, 'api@2');
    const { failed } = await syncProjectGraph(space.projectId);
    expect(failed).toEqual([]);
    expect(await space.repositoryByKey('acme/api')).toMatchObject({
      lastSyncError: null,
      config: {
        status: 'invalid',
        issues: [expect.stringContaining('not valid JSON')],
        raw: null,
        fetchedSha: 'api@2',
      },
    });
    const components = await Component.find().lean();
    expect(components.map((c) => [c.name, c.criticality])).toEqual([['Public API', 'high']]);
    const { graphLimitations } = await space.storedProject();
    expect(graphLimitations.join('\n')).toContain('bifrost.config.json');

    space.push('acme/api', API_FILES, 'api@3');
    await syncProjectGraph(space.projectId);
    expect((await space.repositoryByKey('acme/api')).config).toMatchObject({
      status: 'valid',
      issues: [],
    });
    expect((await space.storedProject()).graphLimitations).toEqual([]);
  });
});

describe('a local repository', () => {
  afterAll(removeTempFolders);

  async function connectFolder() {
    const space = await createWorkspace();
    setProviders({ source: () => new LocalGitSourceProvider() });
    const repo = await TempGitRepository.create();
    await repo.commit('first', API_FILES as Record<string, string>);
    const row = await createRepositoryFixture(space.owner, space.project._id, {
      fullName: 'acme/api',
      provider: 'local',
      localPath: repo.path,
    });
    return { space, repo, row };
  }

  it('is read at its default branch, whatever is checked out', async () => {
    const { space, repo } = await connectFolder();
    const main = await repo.git('rev-parse', 'HEAD');
    await repo.git('checkout', '--quiet', '-b', 'feature');
    await repo.commit('work in progress', { 'src/wip.ts': 'export const wip = 1;\n' });
    await syncProjectGraph(space.projectId);
    expect(await space.nodeIds()).toContain('endpoint:acme/api:GET /api/users');
    expect(await space.nodeIds()).not.toContain('module:acme/api:src/wip.ts');
    expect((await space.storedProject()).graphSnapshots).toEqual({ 'acme/api': main });
    expect((await space.repositoryByKey('acme/api')).defaultBranch).toBe('main');
  });

  it('follows its default branch when that was renamed', async () => {
    const { space, repo } = await connectFolder();
    await repo.git('branch', '-m', 'main', 'trunk');
    await syncProjectGraph(space.projectId);
    expect(await space.repositoryByKey('acme/api')).toMatchObject({
      defaultBranch: 'trunk',
      lastSyncError: null,
    });
  });

  it('says that its folder is gone', async () => {
    const { space, row } = await connectFolder();
    await Repository.updateOne({ _id: row._id }, { $set: { localPath: 'C:/gone/away' } });
    const { failed } = await syncProjectGraph(space.projectId);
    expect(failed).toEqual(['acme/api']);
    const { lastSyncError } = await space.repositoryByKey('acme/api');
    expect(lastSyncError).toContain('does not exist');
  });
});
