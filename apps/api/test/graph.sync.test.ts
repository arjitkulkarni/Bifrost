import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { Component, DependencyEdge, GraphNode, Project, Repository } from '../src/db/models';
import { syncProjectGraph } from '../src/modules/graph/sync';
import { requestReassessment } from '../src/modules/pipeline/service';
import { clearModelCache } from '../src/modules/projects/repoModels';
import { createProjectFixture, resetDatabase } from './helpers';
import { fakes, resetFakes } from './setup';
import { API_FILES, CONSUMES, WEB_FILES, configFile, createWorkspace } from './graph.support';

vi.mock('../src/modules/pipeline/service');

beforeEach(async () => {
  resetFakes();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  clearModelCache();
  await resetDatabase();
});

describe('rebuilding the graph of a project', () => {
  it('reads every repository at its default branch and connects them', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    await space.connect('acme/web', WEB_FILES);
    fakes.now = new Date('2026-12-10T08:00:00Z');

    const result = await syncProjectGraph(space.projectId);

    expect(result).toEqual({ generation: expect.any(Number), repositories: 2, failed: [] });
    expect(await space.edgeIds()).toContain(CONSUMES);
    expect(await space.nodeIds()).toEqual(
      expect.arrayContaining([
        'component:acme/api:api',
        'component:acme/web:web',
        'endpoint:acme/api:GET /api/users',
        'repo:acme/api',
        'repo:acme/web',
      ]),
    );
    const project = await space.storedProject();
    expect(project).toMatchObject({
      graphGeneration: result.generation,
      graphGeneratedAt: fakes.now,
      graphSnapshots: { 'acme/api': 'acme/api@1', 'acme/web': 'acme/web@1' },
      graphLimitations: [],
    });
    // Nobody edited the project.
    expect(project.updatedAt).toEqual(space.project.updatedAt);
    const api = await space.repositoryByKey('acme/api');
    expect(api).toMatchObject({
      lastSyncedAt: fakes.now,
      lastSyncError: null,
      githubRepoId: 9003,
      config: { status: 'valid', issues: [], fetchedSha: 'acme/api@1' },
    });
  });

  it('replaces the previous graph', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    await space.connect('acme/web', WEB_FILES);
    const first = await syncProjectGraph(space.projectId);
    space.push('acme/web', { 'src/other.ts': 'export const x = 1;\n' }, 'acme/web@2');

    const second = await syncProjectGraph(space.projectId);

    expect(second.generation).toBeGreaterThan(first.generation);
    expect(await space.generations()).toEqual([second.generation]);
    expect(await space.edgeIds()).not.toContain(CONSUMES);
    expect(await space.nodeIds()).not.toContain('module:acme/web:src/users.ts');
    expect((await space.storedProject()).graphSnapshots['acme/web']).toBe('acme/web@2');
  });

  it('gives the same graph when it runs again', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    await space.connect('acme/web', WEB_FILES);
    await syncProjectGraph(space.projectId);
    const before = [await space.nodeIds(), await space.edgeIds(), await Component.find().lean()];
    vi.mocked(requestReassessment).mockClear();
    await syncProjectGraph(space.projectId);
    expect([await space.nodeIds(), await space.edgeIds(), await Component.find().lean()]).toEqual(
      before,
    );
    expect(requestReassessment).not.toHaveBeenCalled();
  });

  it('has nothing to map without repositories', async () => {
    const space = await createWorkspace();
    expect(await syncProjectGraph(space.projectId)).toMatchObject({ repositories: 0, failed: [] });
    const project = await space.storedProject();
    expect(project.graphLimitations).toEqual([
      'No repository is connected yet, so there is nothing to map.',
    ]);
    expect(project.graphGeneratedAt).not.toBeNull();
    expect(await space.nodeIds()).toEqual([]);
  });

  it('stores names that have a meaning in the database', async () => {
    const space = await createWorkspace();
    const strange = configFile([{ id: 'api' }], {
      env: { environments: { 'eu.production': ['PORT'], $where: ['PORT'], 'a.$b': ['PORT'] } },
    });
    await space.connect('acme/$where.api', { ...API_FILES, 'bifrost.config.json': strange });
    await syncProjectGraph(space.projectId);
    expect((await space.storedProject()).graphSnapshots).toEqual({
      'acme/$where.api': 'acme/$where.api@1',
    });
    const { config } = await space.repositoryByKey('acme/$where.api');
    const { environments } = (config.raw as { env: { environments: object } }).env;
    expect(Object.keys(environments).sort()).toEqual(['$where', 'a.$b', 'eu.production']);
  });

  it('stores the config file without pasted values', async () => {
    const space = await createWorkspace();
    const token = `ghp_${'a1B2'.repeat(9)}`;
    const file = configFile([{ id: 'api' }], {
      env: { required: ['DATABASE_URL=hunter2'] },
      checks: { test: { command: `npm test --token ${token}` } },
    });
    await space.connect('acme/api', { ...API_FILES, 'bifrost.config.json': file });
    await syncProjectGraph(space.projectId);
    const { config } = await space.repositoryByKey('acme/api');
    expect(config.status).toBe('valid');
    const rows = [config, await GraphNode.find().lean(), await DependencyEdge.find().lean()];
    expect(JSON.stringify(rows)).not.toMatch(/hunter2|ghp_/);
    expect(JSON.stringify(config.raw)).toContain('DATABASE_URL');
  });
});

describe('things that happen during a rebuild', () => {
  /** Runs something at the moment when the repository has been read and nothing is stored yet. */
  const whileReading = (repoKey: string, action: () => Promise<unknown>) => {
    const { getSnapshot } = fakes.githubSource;
    vi.spyOn(fakes.githubSource, 'getSnapshot').mockImplementation(async (repo, sha) => {
      const snapshot = await getSnapshot.call(fakes.githubSource, repo, sha);
      if (repo.repoKey === repoKey) await action();
      return snapshot;
    });
  };

  it('two rebuilds at once leave one complete graph', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    await space.connect('acme/web', WEB_FILES);
    const results = await Promise.all([
      syncProjectGraph(space.projectId),
      syncProjectGraph(space.projectId),
      syncProjectGraph(space.projectId),
    ]);
    const { graphGeneration } = await space.storedProject();
    expect(results.map((r) => r.generation)).toContain(graphGeneration);
    expect(await space.generations()).toEqual([graphGeneration]);
    const nodes = await space.nodeIds();
    expect(new Set(nodes).size).toBe(nodes.length);
    expect(await space.edgeIds()).toContain(CONSUMES);
    expect(await Component.countDocuments()).toBe(2);
  });

  it('a slow rebuild does not bring an old state back', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    let isOvertaken = false;
    whileReading('acme/api', async () => {
      if (isOvertaken) return;
      isOvertaken = true;
      space.push('acme/api', { 'src/new.ts': 'export const x = 1;\n' }, 'acme/api@2');
      await syncProjectGraph(space.projectId);
    });
    await syncProjectGraph(space.projectId);
    expect((await space.storedProject()).graphSnapshots).toEqual({ 'acme/api': 'acme/api@2' });
    expect(await space.nodeIds()).toContain('module:acme/api:src/new.ts');
    expect(await space.nodeIds()).not.toContain('module:acme/api:src/app.ts');
    const api = await space.repositoryByKey('acme/api');
    expect(api.config).toMatchObject({ status: 'missing', fetchedSha: 'acme/api@2' });
    expect(await Component.countDocuments()).toBe(0);
  });

  it('leaves nothing behind when the project is deleted', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    whileReading('acme/api', async () => {
      await Promise.all([Repository.deleteMany(space.ref), Project.deleteOne(space.project._id)]);
    });
    expect(await syncProjectGraph(space.projectId)).toEqual({
      generation: 0,
      repositories: 0,
      failed: [],
    });
    expect(await GraphNode.countDocuments()).toBe(0);
    expect(await DependencyEdge.countDocuments()).toBe(0);
    expect(await Component.countDocuments()).toBe(0);
  });

  it('does not bring back the components of a repository that was disconnected', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    const web = await space.connect('acme/web', WEB_FILES);
    whileReading('acme/web', () => Repository.deleteOne({ _id: web._id }));
    await syncProjectGraph(space.projectId);
    const components = await Component.find().lean();
    expect(components.map((c) => c.nodeId)).toEqual(['component:acme/api:api']);
    // Disconnecting asks for another rebuild, which then also forgets the files.
    vi.restoreAllMocks();
    await syncProjectGraph(space.projectId);
    expect((await space.nodeIds()).filter((id) => id.includes('acme/web'))).toEqual([]);
  });

  it('does nothing for a project that does not exist', async () => {
    const result = await syncProjectGraph(String(new Types.ObjectId()));
    expect(result).toEqual({ generation: 0, repositories: 0, failed: [] });
  });

  it('stays inside the project', async () => {
    const space = await createWorkspace();
    await space.connect('acme/api', API_FILES);
    const other = await createProjectFixture(space.owner, 'Other');
    await GraphNode.create({
      organizationId: space.owner.organizationId,
      projectId: other._id,
      generation: 1,
      nodeId: 'repo:acme/other',
      kind: 'repository',
      label: 'acme/other',
    });
    await syncProjectGraph(space.projectId);
    expect(await GraphNode.countDocuments({ projectId: other._id })).toBe(1);
  });
});
