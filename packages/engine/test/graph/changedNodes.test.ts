import { nodeId } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { diffEndpointContracts } from '../../src/contracts';
import { buildDependencyGraph } from '../../src/graph/buildGraph';
import { deriveChangedNodes } from '../../src/graph/changedNodes';
import { computeImpact } from '../../src/graph/impact';
import type { DbModelInfo, FileChange, RepoModel } from '../../src/types';
import {
  API,
  apiRepo,
  at,
  change,
  config,
  mod,
  obj,
  readsName,
  repo,
  ROUTES,
  SERVICE,
  shuffled,
  shuffledModels,
  str,
  testFile,
  userShape,
  WEB,
  webRepo,
} from './builders';

const derive = (base: RepoModel[], head: RepoModel[], changes: FileChange[]) =>
  deriveChangedNodes({
    base,
    head,
    changes,
    contractChanges: diffEndpointContracts(base, head),
    graph: buildDependencyGraph(head).graph,
  });
const brief = (nodes: ReturnType<typeof derive>) => nodes.map((n) => `${n.reason} ${n.nodeId}`);

const renamed = obj({ id: str, fullName: str, email: str }, { file: SERVICE, line: 10 });
const user = (fields: DbModelInfo['fields']): DbModelInfo => ({
  name: 'User',
  collection: 'users',
  repoKey: API,
  file: 'src/User.ts',
  location: at(API, 'src/User.ts:1'),
  fields,
});

describe('deriveChangedNodes', () => {
  it('reports the edited file and the contract it changed', () => {
    const web = webRepo([readsName()]);
    const nodes = derive([apiRepo(userShape()), web], [apiRepo(renamed), web], [change(SERVICE)]);
    expect(nodes).toEqual([
      {
        nodeId: nodeId.endpoint(API, 'GET', '/api/users/:param'),
        reason: 'contract_changed',
        detail: 'removed name; added fullName',
      },
      { nodeId: nodeId.module(API, SERVICE), reason: 'file_modified' },
    ]);
  });

  it('keeps removed files and endpoints although the head graph no longer has them', () => {
    const base = apiRepo(userShape());
    const head = apiRepo(undefined, {
      endpoints: [base.endpoints[0]!],
      modules: [base.modules[0]!],
    });
    expect(brief(derive([base], [head], [change(ROUTES, 'removed')]))).toEqual([
      `contract_changed ${nodeId.endpoint(API, 'GET', '/api/users/:param')}`,
      `file_removed ${nodeId.module(API, ROUTES)}`,
    ]);
  });

  it('treats a rename as one removed and one added file', () => {
    const base = repo(API, { modules: [mod(API, 'src/old.ts')] });
    const head = repo(API, { modules: [mod(API, 'src/new.ts')] });
    const nodes = derive(
      [base],
      [head],
      [change('src/new.ts', 'renamed', { previousPath: './src\\old.ts' })],
    );
    expect(nodes).toEqual([
      {
        nodeId: nodeId.module(API, 'src/new.ts'),
        reason: 'file_added',
        detail: 'renamed from src/old.ts',
      },
      {
        nodeId: nodeId.module(API, 'src/old.ts'),
        reason: 'file_removed',
        detail: 'renamed to src/new.ts',
      },
    ]);
  });

  it('uses the test suite node for test files', () => {
    const model = repo(API, { tests: [testFile(API, 'test/a.test.ts', [])] });
    expect(brief(derive([model], [model], [change('test/a.test.ts')]))).toEqual([
      `file_modified ${nodeId.testSuite(API, 'test/a.test.ts')}`,
    ]);
  });

  it('attributes files without a node to their component, the whole repository, or nothing for prose', () => {
    const model = repo(API, {
      config: config([
        { id: 'api', paths: ['src/**'] },
        { id: 'jobs', paths: ['jobs/**'] },
      ]),
    });
    expect(
      derive(
        [model],
        [model],
        [change('src/a.css'), change('src/b.css', 'modified'), change('README.md')],
      ),
    ).toEqual([
      {
        nodeId: nodeId.component(API, 'api'),
        reason: 'file_modified',
        detail: 'src/a.css and src/b.css',
      },
    ]);
    expect(brief(derive([model], [model], [change('package-lock.json')]))).toEqual([
      `file_modified ${nodeId.component(API, 'api')}`,
      `file_modified ${nodeId.component(API, 'jobs')}`,
    ]);
    const unowned = derive([model], [model], [change('.github/workflows/ci.yml')]);
    expect(brief(unowned)).toEqual([`file_modified ${nodeId.repository(API)}`]);
    const impact = computeImpact(buildDependencyGraph([model]).graph, unowned);
    expect(impact.affectedComponents).toEqual([]);
    expect(impact.limitations.join()).toContain('.github/workflows/ci.yml');
  });

  it('marks new migrations and the collections they touch, so readers become impacted', () => {
    const migration = {
      repoKey: API,
      file: 'migrations/002.js',
      location: at(API, 'migrations/002.js'),
      operations: [
        {
          kind: 'renameField' as const,
          collection: 'users',
          field: 'name',
          to: 'fullName',
          destructive: true,
          line: 3,
        },
      ],
      hasDown: true,
    };
    const access = { collection: 'users', mode: 'read' as const, fields: [] };
    const reports = repo('acme/reports', {
      dbAccesses: [
        {
          ...access,
          repoKey: 'acme/reports',
          file: 'src/r.ts',
          location: at('acme/reports', 'src/r.ts'),
        },
      ],
    });
    const head = repo(API, { migrations: [migration] });
    const nodes = derive(
      [repo(API), reports],
      [head, reports],
      [change('migrations/002.js', 'added')],
    );
    expect(brief(nodes)).toEqual([
      `schema_changed ${nodeId.collection('users')}`,
      `migration_added ${nodeId.migration(API, 'migrations/002.js')}`,
    ]);
    const impact = computeImpact(buildDependencyGraph([head, reports]).graph, nodes);
    expect(impact.impacted.map((n) => n.nodeId)).toContain(
      nodeId.module('acme/reports', 'src/r.ts'),
    );
  });

  it('notices changed models and environment keys', () => {
    const base = repo(API, {
      dbModels: [
        user({
          name: { type: 'String', required: false },
          age: { type: 'Number', required: false },
        }),
      ],
      config: config([{ id: 'api', paths: ['src/**'] }], { env: { required: ['OLD_KEY'] } }),
    });
    const head = repo(API, {
      dbModels: [
        user({
          name: { type: 'String', required: true },
          email: { type: 'String', required: false },
        }),
      ],
      config: config([{ id: 'api', paths: ['src/**'] }]),
      envRefs: [
        {
          key: 'NEW_KEY',
          repoKey: API,
          file: 'src/a.ts',
          location: at(API, 'src/a.ts'),
          kind: 'process.env',
        },
      ],
    });
    expect(derive([base], [head], [])).toEqual([
      {
        nodeId: nodeId.collection('users'),
        reason: 'schema_changed',
        detail: 'User.age removed, User.email added and User.name changed',
      },
      { nodeId: nodeId.envVar(API, 'NEW_KEY'), reason: 'env_added' },
      { nodeId: nodeId.envVar(API, 'OLD_KEY'), reason: 'env_removed' },
    ]);
  });

  it('names variables without pasted values, and leaves out what the runtime always sets', () => {
    const ref = (key: string, kind: 'process.env' | 'import.meta.env' = 'process.env') => ({
      key,
      repoKey: API,
      file: 'src/a.ts',
      location: at(API, 'src/a.ts'),
      kind,
    });
    const env = { required: ['API_KEY=sk_live_secret', 'NODE_ENV'] };
    const head = repo(API, {
      config: config([{ id: 'api', paths: ['src/**'] }], { env }),
      envRefs: [ref('NODE_ENV'), ref('MODE', 'import.meta.env'), ref('TOKEN')],
    });
    expect(derive([repo(API)], [head], [])).toEqual([
      { nodeId: nodeId.envVar(API, 'API_KEY'), reason: 'env_added' },
      { nodeId: nodeId.envVar(API, 'TOKEN'), reason: 'env_added' },
    ]);
  });

  it('is deterministic and reports nothing when nothing changed', () => {
    const web = webRepo([readsName()]);
    const base = [apiRepo(userShape()), web];
    const head = [apiRepo(renamed), web];
    const changes = [
      change(SERVICE),
      change(ROUTES),
      change('src/x.css'),
      change('a.css', 'modified', { repoKey: WEB }),
    ];
    const expected = derive(base, head, changes);
    for (let seed = 1; seed <= 10; seed += 1) {
      expect(
        derive(shuffledModels(base, seed), shuffledModels(head, seed + 1), shuffled(changes, seed)),
      ).toEqual(expected);
    }
    expect(derive(base, structuredClone(base), [])).toEqual([]);
  });
});
