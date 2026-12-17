import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Component } from '../src/db/models';
import { syncProjectGraph } from '../src/modules/graph/sync';
import { requestReassessment } from '../src/modules/pipeline/service';
import { clearModelCache } from '../src/modules/projects/repoModels';
import { client, resetDatabase } from './helpers';
import { resetFakes } from './setup';
import { createComponentRow } from './projects.support';
import { configFile, createWorkspace } from './graph.support';

vi.mock('../src/modules/pipeline/service');

type Declared = Parameters<typeof configFile>[0];

let version = 0;
const files = (components: Declared) => ({
  'bifrost.config.json': configFile(components),
  'src/app.ts': 'export const app = 1;\n',
  'src/billing/index.ts': 'export const billing = 1;\n',
});

/** A connected repository; `declare` commits another config file and rebuilds the graph. */
async function setUp(components: Declared) {
  const space = await createWorkspace();
  const repository = await space.connect('acme/api', files(components), `v${++version}`);
  await syncProjectGraph(space.projectId);
  vi.mocked(requestReassessment).mockClear();
  const declare = async (next: Declared) => {
    space.push('acme/api', files(next), `v${++version}`);
    await syncProjectGraph(space.projectId);
  };
  const rows = async () => Component.find(space.ref).sort({ componentKey: 1 }).lean();
  const url = `/api/v1/projects/${space.projectId}/components`;
  return { ...space, repository, declare, rows, url };
}

/** Does something after the stored components were read and before the new ones are written. */
function beforeWriting(action: () => PromiseLike<unknown>): void {
  const { collection } = Component;
  const bulkWrite = collection.bulkWrite.bind(collection);
  vi.spyOn(collection, 'bulkWrite').mockImplementationOnce(async (...args) => {
    await action();
    return bulkWrite(...args);
  });
}

beforeEach(async () => {
  resetFakes();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  clearModelCache();
  await resetDatabase();
});

describe('components of the config file after a synchronisation', () => {
  it('are added, changed and removed like in the file', async () => {
    const { repository, declare, rows } = await setUp([
      { id: 'api', name: 'API', criticality: 'high' },
      { id: 'old', name: 'Old' },
    ]);
    const [api] = await rows();
    expect(await rows()).toMatchObject([
      {
        organizationId: repository.organizationId,
        projectId: repository.projectId,
        repositoryId: repository._id,
        repoKey: 'acme/api',
        componentKey: 'api',
        nodeId: 'component:acme/api:api',
        name: 'API',
        kind: 'backend',
        paths: ['src/**'],
        criticality: 'high',
        criticalityOverridden: false,
        source: 'config',
      },
      { componentKey: 'old', criticality: 'medium' },
    ]);

    await declare([
      { id: 'api', name: 'Public API', kind: 'service', paths: ['src/app.ts'], criticality: 'low' },
      { id: 'billing', paths: ['src/billing/**'] },
    ]);

    const after = await rows();
    expect(after).toMatchObject([
      {
        _id: api!._id,
        name: 'Public API',
        kind: 'service',
        paths: ['src/app.ts'],
        criticality: 'low',
        createdAt: api!.createdAt,
      },
      { componentKey: 'billing', source: 'config' },
    ]);
    expect(after).toHaveLength(2);
    expect(requestReassessment).toHaveBeenCalledExactlyOnceWith(String(repository.projectId));
  });

  it('only start an assessment when the criticality of something changed', async () => {
    const { declare } = await setUp([{ id: 'api', name: 'API' }]);
    await declare([{ id: 'api', name: 'Another name', paths: ['src/app.ts'] }]);
    expect(requestReassessment).not.toHaveBeenCalled();
    await declare([{ id: 'api', name: 'Another name', criticality: 'critical' }]);
    expect(requestReassessment).toHaveBeenCalledTimes(1);
  });

  it('keep the criticality that somebody set, until it is the one of the file again', async () => {
    const { owner, declare, rows, url } = await setUp([{ id: 'api', criticality: 'high' }]);
    const [row] = await rows();
    const set = (criticality: string) =>
      client(owner)
        .patch(`${url}/${String(row!._id)}`, { criticality })
        .expect(200);

    await set('critical');
    await declare([{ id: 'api', name: 'Renamed', criticality: 'low' }]);
    expect(await rows()).toMatchObject([
      { name: 'Renamed', criticality: 'critical', criticalityOverridden: true },
    ]);

    await set('low');
    await declare([{ id: 'api', name: 'Renamed', criticality: 'medium' }]);
    expect(await rows()).toMatchObject([{ criticality: 'medium', criticalityOverridden: false }]);
  });

  it('keep it as well when it is set at the moment of writing', async () => {
    const { declare, rows } = await setUp([{ id: 'api', criticality: 'high' }]);
    beforeWriting(() =>
      Component.updateMany({}, { criticality: 'critical', criticalityOverridden: true }),
    );
    await declare([{ id: 'api', criticality: 'low' }]);
    expect(await rows()).toMatchObject([{ criticality: 'critical', criticalityOverridden: true }]);
  });

  it('do not touch components that were added by hand', async () => {
    const { owner, repository, declare, rows, url, nodeIds, storedProject } = await setUp([
      { id: 'api' },
    ]);
    await client(owner)
      .post(url, {
        repositoryId: String(repository._id),
        componentKey: 'billing',
        name: 'Billing',
        kind: 'service',
        paths: ['src/billing/**'],
        criticality: 'critical',
      })
      .expect(201);
    await declare([]);
    // An empty list is no valid file, so nothing is removed because of it.
    expect((await rows()).map((c) => c.componentKey)).toEqual(['api', 'billing']);

    await declare([{ id: 'web' }, { id: 'billing', name: 'From the file', criticality: 'low' }]);
    expect(await rows()).toMatchObject([
      { componentKey: 'billing', name: 'Billing', criticality: 'critical', source: 'manual' },
      { componentKey: 'web', source: 'config' },
    ]);
    expect(await nodeIds()).toContain('component:acme/api:billing');
    expect((await storedProject()).graphLimitations).toEqual([
      'The component "billing" of acme/api is declared in bifrost.config.json and was also added by hand. The one added by hand is used.',
    ]);
  });

  it('are written once when a component with the same key is added at the same moment', async () => {
    const space = await createWorkspace();
    const repository = await space.connect('acme/api', files([{ id: 'api' }, { id: 'own' }]), 'r1');
    beforeWriting(() => createComponentRow(repository, { componentKey: 'own', source: 'manual' }));
    await syncProjectGraph(space.projectId);
    const rows = await Component.find().sort({ componentKey: 1 }).lean();
    expect(rows.map((c) => [c.componentKey, c.source])).toEqual([
      ['api', 'config'],
      ['own', 'manual'],
    ]);
  });

  it('disappear with the file, and one that is declared twice is stored once', async () => {
    const { push, projectId, declare, rows } = await setUp([
      { id: 'api', paths: ['src/app.ts'] },
      { id: 'api', name: 'Again', paths: ['src/billing/**'], criticality: 'low' },
    ]);
    expect(await rows()).toMatchObject([
      { name: 'api', paths: ['src/app.ts', 'src/billing/**'], criticality: 'medium' },
    ]);
    await declare([{ id: 'api' }]);
    push('acme/api', { 'src/app.ts': 'export const app = 1;\n' }, 'without');
    await syncProjectGraph(projectId);
    expect(await rows()).toEqual([]);
  });
});
