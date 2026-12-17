import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphEdge, ProjectGraphDTO } from '@bifrost/shared';
import { setProviders } from '../src/context';
import { syncProjectGraph } from '../src/modules/graph/sync';
import { requestGraphSync } from '../src/modules/pipeline/service';
import { clearModelCache } from '../src/modules/projects/repoModels';
import { LocalGitSourceProvider } from '../src/providers/source/localGitSource';
import { client, loginAs, resetDatabase } from './helpers';
import { resetFakes } from './setup';
import { TempGitRepository, removeTempFolders } from './source.gitRepository';
import { mockRunnerAvailability } from './projects.support';

vi.mock('../src/modules/pipeline/service');
vi.mock('../src/providers/runners/availability');

/**
 * The demo repositories, committed to git and read like any other local repository. This is the
 * promise of the product in one place: the graph knows which page shows what which endpoint sends.
 */

const EXAMPLES = fileURLToPath(new URL('../../../examples/', import.meta.url));
const GENERATED = new Set(['node_modules', 'dist', 'package-lock.json', 'bifrost-results.json']);

async function commitExample(name: string) {
  const root = join(EXAMPLES, name);
  const files: Record<string, Buffer> = {};
  const collect = async (folder: string) => {
    for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
      if (GENERATED.has(entry.name)) continue;
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await collect(path);
      else files[path] = await readFile(join(root, path));
    }
  };
  await collect('');
  const repository = await TempGitRepository.create();
  const sha = await repository.commit('Example', files);
  return { repository, sha };
}

beforeEach(async () => {
  resetFakes();
  vi.resetAllMocks();
  mockRunnerAvailability();
  clearModelCache();
  await resetDatabase();
});

afterAll(removeTempFolders);

describe('the demo repositories', () => {
  it('are connected from the page in the browser to the route of the API', async () => {
    setProviders({ source: () => new LocalGitSourceProvider() });
    const [api, web] = await Promise.all([commitExample('demo-api'), commitExample('demo-web')]);
    const admin = client(await loginAs('admin'));
    const project = await admin.post('/api/v1/projects', { name: 'Accounts' });
    const url = `/api/v1/projects/${project.body.id}`;
    for (const [fullName, { repository }] of [
      ['acme/customer-api', api],
      ['acme/customer-web', web],
    ] as const) {
      const input = { provider: 'local', fullName, localPath: repository.path };
      expect((await admin.post(`${url}/repositories`, input)).status).toBe(201);
    }
    expect(requestGraphSync).toHaveBeenCalledTimes(2);
    await syncProjectGraph(project.body.id);

    const res = await admin.get(`${url}/graph`);
    const { graph, snapshots, limitations } = res.body as ProjectGraphDTO;
    expect(snapshots).toEqual({ 'acme/customer-api': api.sha, 'acme/customer-web': web.sha });
    expect(limitations).toEqual([]);

    const LIST = 'endpoint:acme/customer-api:GET /api/users';
    const ONE = 'endpoint:acme/customer-api:GET /api/users/:param';
    const module = (file: string) => `module:acme/customer-web:${file}`;
    const consumers = (endpoint: string): GraphEdge[] =>
      graph.edges.filter((edge) => edge.kind === 'consumes' && edge.to === endpoint);

    // The client that sends the request, and the pages that show what comes back.
    expect(consumers(LIST).map((edge) => edge.from)).toEqual(
      expect.arrayContaining([module('src/api/users.ts'), module('src/components/UserList.tsx')]),
    );
    expect(consumers(ONE).map((edge) => edge.from)).toEqual(
      expect.arrayContaining([module('src/api/users.ts'), module('src/components/UserCard.tsx')]),
    );
    const request = consumers(ONE).find((edge) => edge.from === module('src/api/users.ts'));
    const source = await web.repository.git('show', 'HEAD:src/api/users.ts');
    const line = source.split('\n').findIndex((text) => text.includes('encodeURIComponent')) + 1;
    expect(request).toMatchObject({
      provenance: { location: { repoKey: 'acme/customer-web', file: 'src/api/users.ts', line } },
    });

    // Both ends belong to a component, so a change of the one is a change for the other.
    const node = (id: string) => graph.nodes.find((candidate) => candidate.id === id);
    expect(node(ONE)?.componentId).toBe('component:acme/customer-api:api');
    expect(node(module('src/components/UserCard.tsx'))?.componentId).toBe(
      'component:acme/customer-web:web',
    );
    const handlers = graph.edges.filter((edge) => edge.kind === 'serves' && edge.from === ONE);
    expect(handlers.map((edge) => edge.to)).toContain(
      'module:acme/customer-api:src/routes/users.ts',
    );

    const components = await admin.get(`${url}/components`);
    expect(components.body).toMatchObject([
      { name: 'Accounts API', criticality: 'high', source: 'config' },
      { name: 'Accounts web app', criticality: 'high', source: 'config' },
    ]);
    const repositories = await admin.get(`${url}/repositories`);
    expect(repositories.body).toMatchObject([
      { fullName: 'acme/customer-api', configStatus: 'valid', componentCount: 1, syncError: null },
      { fullName: 'acme/customer-web', configStatus: 'valid', componentCount: 1, syncError: null },
    ]);
    // Starting git and the compiler takes long on a machine that runs all the other tests as well.
  }, 120_000);
});
