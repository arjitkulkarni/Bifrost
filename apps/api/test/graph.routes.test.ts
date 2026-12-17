import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectGraphDTO } from '@bifrost/shared';
import { Component, Project } from '../src/db/models';
import { syncProjectGraph } from '../src/modules/graph/sync';
import { deleteGenerations, swapGeneration, writeGeneration } from '../src/modules/graph/store';
import { requestGraphSync } from '../src/modules/pipeline/service';
import { clearModelCache } from '../src/modules/projects/repoModels';
import { client, loginAs, resetDatabase } from './helpers';
import { resetFakes } from './setup';
import { auditEntries } from './projects.support';
import { API_FILES, CONSUMES, WEB_FILES, createWorkspace } from './graph.support';

vi.mock('../src/modules/pipeline/service');

async function setUp() {
  const space = await createWorkspace();
  const { organizationId } = space.owner;
  const [viewer, developer, stranger] = await Promise.all([
    loginAs('viewer', { organizationId }),
    loginAs('developer', { organizationId }),
    loginAs('owner'),
  ]);
  return {
    ...space,
    viewer,
    developer,
    stranger,
    url: `/api/v1/projects/${space.projectId}/graph`,
  };
}

beforeEach(async () => {
  resetFakes();
  vi.resetAllMocks();
  clearModelCache();
  await resetDatabase();
});

describe('GET /projects/:id/graph', () => {
  it('returns the stored graph with its origin and its numbers', async () => {
    const { viewer, url, projectId, connect } = await setUp();
    await connect('acme/api', API_FILES);
    await connect('acme/web', WEB_FILES);
    await syncProjectGraph(projectId);
    const res = await client(viewer).get(url);
    expect(res.status).toBe(200);
    const body = res.body as ProjectGraphDTO;
    expect(Object.keys(body).sort()).toEqual([
      'generatedAt',
      'graph',
      'limitations',
      'snapshots',
      'stats',
    ]);
    expect(body.generatedAt).toMatch(/^\d{4}-/);
    expect(body.snapshots).toEqual({ 'acme/api': 'acme/api@1', 'acme/web': 'acme/web@1' });
    expect(body.limitations).toEqual([]);
    const { nodes, edges } = body.graph;
    expect(body.stats).toEqual({
      nodes: nodes.length,
      edges: edges.length,
      byKind: expect.objectContaining({ repository: 2, component: 2, endpoint: 1, module: 2 }),
      inferredEdges: edges.filter((edge) => edge.confidence === 'inferred').length,
    });
    expect(edges.find((edge) => edge.id === CONSUMES)).toMatchObject({
      from: 'module:acme/web:src/users.ts',
      to: 'endpoint:acme/api:GET /api/users',
      kind: 'consumes',
      provenance: { location: { repoKey: 'acme/web', file: 'src/users.ts', line: 2 } },
    });
    // Nothing of how it is stored.
    expect(res.text).not.toMatch(/"(_id|organizationId|generation|nodeId|edgeId)"/);
  });

  it('shows names and criticality as people set them since', async () => {
    const { viewer, url, projectId, connect } = await setUp();
    await connect('acme/api', API_FILES);
    await syncProjectGraph(projectId);
    await Component.updateOne(
      { nodeId: 'component:acme/api:api' },
      { $set: { name: 'Accounts', criticality: 'critical' } },
    );
    const { body } = await client(viewer).get(url);
    const node = (body as ProjectGraphDTO).graph.nodes.find((n) => n.kind === 'component');
    expect(node).toMatchObject({ label: 'Accounts', meta: { criticality: 'critical' } });
  });

  it('says why it is empty', async () => {
    const { viewer, url, connect } = await setUp();
    const empty = { graph: { nodes: [], edges: [] }, generatedAt: null, snapshots: {} };
    const without = await client(viewer).get(url);
    expect(without.body).toEqual({
      ...empty,
      stats: { nodes: 0, edges: 0, byKind: {}, inferredEdges: 0 },
      limitations: ['No repository is connected yet, so there is nothing to map.'],
    });
    await connect('acme/api', API_FILES);
    const waiting = await client(viewer).get(url);
    expect(waiting.body).toMatchObject(empty);
    expect(waiting.body.limitations).toEqual([expect.stringContaining('has not been built yet')]);
  });

  it('never shows a graph that is half written or half deleted', async () => {
    const { viewer, url, ref, storedProject } = await setUp();
    const graphOf = (label: string) => ({
      nodes: Array.from({ length: 300 }, (_, i) => ({
        id: `module:acme/api:${i}`,
        kind: 'module' as const,
        label,
        repoKey: 'acme/api',
      })),
      edges: [],
    });
    const replace = async (label: string) => {
      const { graphGeneration: previous } = await storedProject();
      const graphGeneration = previous + 1;
      await writeGeneration(ref, graphGeneration, graphOf(label));
      const facts = { graphGeneratedAt: new Date(), graphSnapshots: {}, graphLimitations: [] };
      await swapGeneration(ref, previous, { graphGeneration, ...facts });
      await deleteGenerations(ref, { before: graphGeneration });
    };
    await replace('graph 0');
    let isDone = false;
    const writer = (async () => {
      for (let i = 1; i <= 25; i++) await replace(`graph ${i}`);
      isDone = true;
    })();
    const sizes = new Set<number>();
    const labels: number[] = [];
    while (!isDone) {
      const res = await client(viewer).get(url);
      expect([200, 503]).toContain(res.status);
      if (res.status === 503) continue;
      sizes.add(res.body.graph.nodes.length);
      labels.push(new Set(res.body.graph.nodes.map((n: { label: string }) => n.label)).size);
    }
    await writer;
    expect([...sizes]).toEqual([300]);
    expect(new Set(labels)).toEqual(new Set([1]));
  });
});

describe('POST /projects/:id/graph/sync', () => {
  it('queues a rebuild and records who asked for it', async () => {
    const { developer, viewer, url, project, projectId } = await setUp();
    expect((await client(viewer).post(`${url}/sync`)).status).toBe(403);
    const res = await client(developer).post(`${url}/sync`);
    expect([res.status, res.text]).toEqual([202, '']);
    expect(requestGraphSync).toHaveBeenCalledExactlyOnceWith(projectId);
    const entries = await auditEntries(developer);
    expect(entries.map((e) => [e.action, e.actor.id, e.target, e.metadata])).toEqual([
      [
        'graph.sync_requested',
        String(developer.userId),
        { type: 'project', id: projectId },
        { name: project.name },
      ],
    ]);
  });
});

describe('the graph of another organisation', () => {
  it('does not exist for anybody else', async () => {
    const { stranger, url, projectId } = await setUp();
    expect((await client(stranger).get(url)).status).toBe(404);
    expect((await client(stranger).post(`${url}/sync`)).status).toBe(404);
    expect((await client(null).get(url)).status).toBe(401);
    expect((await client(stranger).get('/api/v1/projects/not-an-id/graph')).status).toBe(404);
    expect(requestGraphSync).not.toHaveBeenCalled();
    expect(await Project.exists({ _id: projectId })).not.toBeNull();
  });
});
