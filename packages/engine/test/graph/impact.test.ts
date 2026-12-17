import {
  edgeId,
  nodeId,
  type ChangedNode,
  type Confidence,
  type DependencyGraph,
  type EdgeKind,
} from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { buildDependencyGraph } from '../../src/graph/buildGraph';
import { computeImpact } from '../../src/graph/impact';
import type { RepoModel } from '../../src/types';
import {
  API,
  apiRepo,
  call,
  CARD,
  CLIENT,
  diagnostic,
  endpoint,
  mod,
  obj,
  readsName,
  repo,
  ROUTES,
  SERVICE,
  shuffled,
  str,
  testFile,
  USER_ROUTE,
  userShape,
  WEB,
  webRepo,
} from './builders';

const m = (file: string, repoKey = API) => nodeId.module(repoKey, file);
const changed = (...ids: string[]): ChangedNode[] =>
  ids.map((id) => ({ nodeId: id, reason: 'file_modified' }));
const userEndpoint = nodeId.endpoint(API, 'GET', '/api/users/:param');
const healthEndpoint = nodeId.endpoint(API, 'GET', '/api/health');

const impactOf = (models: RepoModel[], ...ids: string[]) =>
  computeImpact(buildDependencyGraph(models).graph, changed(...ids));
const project = () => [apiRepo(userShape()), webRepo([readsName()])];

/** Bare graph from "a -imports-> b" lines. */
function graphOf(...lines: string[]): DependencyGraph {
  const edges = lines.map((line) => {
    const [from, kind, to, confidence = 'static'] = line.split(' ') as [
      string,
      EdgeKind,
      string,
      Confidence?,
    ];
    return {
      id: edgeId(from, kind, to),
      from,
      to,
      kind,
      confidence,
      provenance: { extractor: 'test' },
    };
  });
  const ids = [...new Set(edges.flatMap((e) => [e.from, e.to]))];
  return {
    nodes: ids.map((id) => ({
      id,
      kind: id.startsWith('component') ? 'component' : 'module',
      label: id,
    })),
    edges,
  };
}

describe('computeImpact', () => {
  it('follows a service change to the endpoint and on to the web component in another repository', () => {
    const impact = impactOf(project(), m(SERVICE));
    const byId = new Map(impact.impacted.map((n) => [n.nodeId, n]));
    expect(byId.get(m(CARD, WEB))).toEqual({
      nodeId: m(CARD, WEB),
      distance: 2,
      path: [m(SERVICE), userEndpoint, m(CARD, WEB)],
      via: ['serves', 'consumes'],
      confidence: 'static',
    });
    expect(byId.get(nodeId.component(WEB, 'web'))).toMatchObject({
      distance: 3,
      via: ['serves', 'consumes', 'contains'],
    });
    expect(impact.affectedComponents).toEqual([
      nodeId.component(API, 'api'),
      nodeId.component(WEB, 'web'),
    ]);
    expect(byId.get(m(SERVICE))).toEqual({
      nodeId: m(SERVICE),
      distance: 0,
      path: [m(SERVICE)],
      via: [],
      confidence: 'declared',
    });
  });

  it('does not spread from a component to its other files', () => {
    const impact = impactOf(project(), m(SERVICE));
    expect(impact.impacted.map((n) => n.nodeId)).not.toContain(m('src/unrelated.ts', WEB));
    const onlyWeb = impactOf(project(), m('src/unrelated.ts', WEB));
    expect(onlyWeb.impacted.map((n) => n.nodeId)).toEqual([
      m('src/unrelated.ts', WEB),
      nodeId.component(WEB, 'web'),
    ]);
  });

  it('reaches consumers only when something behind their endpoint changed', () => {
    const health = call('GET /api/health', 'src/status.ts:1');
    const models = [apiRepo(userShape()), webRepo([health])];
    const viaUsers = impactOf(models, m(SERVICE)).impacted.map((n) => n.nodeId);
    expect(viaUsers).toContain(m('src/app.ts'));
    expect(viaUsers).not.toContain(healthEndpoint);
    expect(viaUsers).not.toContain(m('src/status.ts', WEB));
    const viaApp = impactOf(models, m('src/app.ts')).impacted.map((n) => n.nodeId);
    expect(viaApp).toContain(healthEndpoint);
    expect(viaApp).toContain(m('src/status.ts', WEB));
    expect(viaApp).not.toContain(userEndpoint);
  });

  it('still reaches an endpoint of the app when it depends on the change directly as well', () => {
    const api = apiRepo(userShape());
    api.modules[0]!.imports.push({ specifier: './middle', resolvedFile: 'src/middle.ts', line: 9 });
    api.modules.push(mod(API, 'src/middle.ts', [SERVICE]));
    const ids = impactOf([api], m(SERVICE)).impacted.map((n) => n.nodeId);
    expect(ids).toContain(healthEndpoint);
  });

  it('does not reach sibling endpoints through a file that only collects routers', () => {
    const api = apiRepo(userShape());
    api.modules[0] = mod(API, 'src/app.ts', ['src/routes/index.ts']);
    api.modules.push(mod(API, 'src/routes/index.ts', [ROUTES]));
    const ids = impactOf([api], m(SERVICE)).impacted.map((n) => n.nodeId);
    expect(ids).toContain(m('src/app.ts'));
    expect(ids).not.toContain(healthEndpoint);
  });

  it('selects tests without treating them as consumers', () => {
    const web = webRepo([readsName()]);
    web.tests.push(
      testFile(WEB, 'src/card.test.tsx', [CARD]),
      testFile(WEB, 'src/other.test.ts', ['src/unrelated.ts']),
    );
    const helper = mod(WEB, 'src/uses-test.ts', ['src/card.test.tsx']);
    web.modules.push(helper);
    const impact = impactOf([apiRepo(userShape()), web], m(SERVICE));
    const suite = impact.impacted.find(
      (n) => n.nodeId === nodeId.testSuite(WEB, 'src/card.test.tsx'),
    );
    expect(suite?.via).toEqual(['serves', 'consumes', 'validates']);
    const ids = impact.impacted.map((n) => n.nodeId);
    expect(ids).not.toContain(nodeId.testSuite(WEB, 'src/other.test.ts'));
    expect(ids).not.toContain(m('src/uses-test.ts', WEB));
  });

  it('assigns an edited test to its component without spreading further', () => {
    const web = webRepo([]);
    web.modules.push(mod(WEB, 'src/a.test.ts', [CARD], { isTest: true, componentKey: 'web' }));
    const impact = impactOf([web], nodeId.testSuite(WEB, 'src/a.test.ts'));
    expect(impact.impacted.map((n) => n.nodeId)).toEqual([
      nodeId.testSuite(WEB, 'src/a.test.ts'),
      nodeId.component(WEB, 'web'),
    ]);
  });

  it('terminates on cycles and keeps shortest paths', () => {
    const graph = graphOf(
      'b imports a',
      'c imports b',
      'a imports c',
      'd imports d2',
      'd2 imports d',
      'd imports a',
    );
    const impact = computeImpact(graph, changed('a'));
    expect(impact.impacted.map((n) => [n.nodeId, n.distance])).toEqual([
      ['a', 0],
      ['b', 1],
      ['d', 1],
      ['c', 2],
      ['d2', 2],
    ]);
  });

  it('resolves diamonds by confidence first and by id second', () => {
    const weakLeft = graphOf('b imports a inferred', 'c imports a', 'd imports b', 'd imports c');
    expect(computeImpact(weakLeft, changed('a')).impacted.at(-1)).toMatchObject({
      path: ['a', 'c', 'd'],
      confidence: 'static',
    });
    const equal = graphOf('c imports a', 'b imports a', 'd imports c', 'd imports b');
    expect(computeImpact(equal, changed('a')).impacted.at(-1)).toMatchObject({
      path: ['a', 'b', 'd'],
    });
  });

  it('prefers a short uncertain path over a long certain one and reports the weakest link', () => {
    const graph = graphOf(
      'z imports a inferred',
      'y imports a',
      'z imports y',
      'q imports z declared',
    );
    const byId = new Map(computeImpact(graph, changed('a')).impacted.map((n) => [n.nodeId, n]));
    expect(byId.get('z')).toMatchObject({ distance: 1, confidence: 'inferred' });
    expect(byId.get('q')).toMatchObject({ distance: 2, confidence: 'inferred' });
  });

  it('starts from the nearest changed node and reports each node once', () => {
    const impact = computeImpact(
      graphOf('b imports a', 'c imports b', 'd imports c'),
      changed('c', 'a', 'a'),
    );
    expect(impact.changed).toHaveLength(2);
    expect(impact.impacted.map((n) => [n.nodeId, n.distance])).toEqual([
      ['a', 0],
      ['c', 0],
      ['b', 1],
      ['d', 1],
    ]);
  });

  it('does not treat old migrations as dependents of the collection', () => {
    const users = nodeId.collection('users');
    const graph = graphOf(
      `old migrates ${users}`,
      `reader reads ${users}`,
      `writer writes ${users}`,
    );
    expect(computeImpact(graph, changed(users)).impacted.map((n) => n.nodeId)).toEqual([
      users,
      'reader',
      'writer',
    ]);
  });

  it('counts removed nodes as changed and traces their users through the base graph', () => {
    const base = buildDependencyGraph(project()).graph;
    const head = buildDependencyGraph([
      apiRepo(userShape(), { endpoints: [] }),
      webRepo([readsName()]),
    ]).graph;
    const without = computeImpact(head, changed(userEndpoint));
    expect(without.impacted.map((n) => n.nodeId)).toEqual([userEndpoint]);
    expect(without.limitations).toContain('What depended on 1 removed item was not traced');
    const withBase = computeImpact(head, changed(userEndpoint), { baseGraph: base });
    expect(withBase.affectedComponents).toContain(nodeId.component(WEB, 'web'));
    expect(withBase.limitations.join()).not.toContain('removed item');
  });

  it('does not bring back dependencies that the head no longer has', () => {
    const importing = (imports: string[]) =>
      buildDependencyGraph([repo(API, { modules: [mod(API, 'a.ts', imports), mod(API, 'b.ts')] })])
        .graph;
    const options = { baseGraph: importing(['b.ts']) };
    const impact = computeImpact(importing([]), changed(m('b.ts')), options);
    expect(impact.impacted.map((n) => n.nodeId)).toEqual([m('b.ts')]);
  });

  it('stops at maxDepth and says so', () => {
    const graph = graphOf('b imports a', 'c imports b');
    const cut = computeImpact(graph, changed('a'), { maxDepth: 1 });
    expect(cut.impacted.map((n) => n.nodeId)).toEqual(['a', 'b']);
    expect(cut.limitations).toEqual([
      'Dependencies further than 1 step from the change were not followed',
    ]);
    expect(computeImpact(graph, changed('a'), { maxDepth: 2 }).limitations).toEqual([]);
  });

  it('repeats the numbers of a size limit instead of a general sentence', () => {
    const limit = {
      level: 'warning' as const,
      code: 'file_limit' as const,
      message: '7 files of this repository were not loaded: file limit of 3000 reached.',
    };
    const web = { ...webRepo([readsName()]), diagnostics: [limit] };
    const api = {
      ...apiRepo(userShape()),
      diagnostics: [diagnostic('file_limit', API, 'public/bundle.js:1')],
    };
    expect(impactOf([api, web], m(SERVICE)).limitations).toEqual([
      `${WEB}: 7 files of this repository were not loaded: file limit of 3000 reached`,
      `Some files of ${API} were not analysed because of size or count limits`,
    ]);
  });

  it('counts limitations over all repositories and drops duplicates', () => {
    const api = apiRepo(userShape());
    const computed = diagnostic('dynamic_route', API, 'src/a.ts:4');
    api.diagnostics.push(computed, { ...computed }, diagnostic('dynamic_route', API, 'src/b.ts:4'));
    const web = webRepo([call('GET /nowhere', 'src/x.ts:1')], {
      diagnostics: [diagnostic('config_missing', WEB, 'x')],
    });
    expect(impactOf([api, web], m(SERVICE)).limitations).toEqual([
      'bifrost.config.json is missing in acme/customer-web, so components there are unknown',
      '2 routes use computed paths and were not mapped',
      '1 API call matches no endpoint in the connected repositories',
    ]);
  });

  it('reports nothing for an empty change and accepts unknown ids', () => {
    expect(impactOf(project())).toEqual({
      changed: [],
      impacted: [],
      affectedComponents: [],
      limitations: [],
    });
    expect(impactOf(project(), 'module:x:__proto__').impacted).toHaveLength(1);
  });

  it('is deterministic for shuffled graphs and leaves the input alone', () => {
    const { graph } = buildDependencyGraph(project());
    const changes = changed(m(SERVICE), m(ROUTES), m(CLIENT, WEB));
    const expected = computeImpact(graph, changes);
    const snapshot = structuredClone(graph);
    for (let seed = 1; seed <= 25; seed += 1) {
      const mixed = { nodes: shuffled(graph.nodes, seed), edges: shuffled(graph.edges, seed + 1) };
      expect(computeImpact(mixed, shuffled(changes, seed))).toEqual(expected);
    }
    expect(graph).toEqual(snapshot);
  });
});

describe('scale', () => {
  it('analyses 5,000 nodes and 20,000 edges in well under a second', () => {
    const ids = Array.from({ length: 5_000 }, (_, i) => m(`src/f${String(i).padStart(4, '0')}.ts`));
    const edges = new Map<string, DependencyGraph['edges'][number]>();
    for (let i = 0, state = 7; edges.size < 20_000; i += 1) {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      const [from, to] = [ids[i % 5_000]!, ids[state % 5_000]!];
      const id = edgeId(from, 'imports', to);
      edges.set(id, {
        id,
        from,
        to,
        kind: 'imports',
        confidence: i % 3 ? 'static' : 'inferred',
        provenance: { extractor: 'test' },
      });
    }
    const graph: DependencyGraph = {
      nodes: ids.map((id) => ({ id, kind: 'module', label: id })),
      edges: [...edges.values()],
    };
    const start = performance.now();
    const impact = computeImpact(graph, changed(ids[0]!));
    const elapsed = performance.now() - start;
    expect(impact.impacted.length).toBeGreaterThan(4_000);
    expect(elapsed).toBeLessThan(800);
  });

  it('builds a project of that size, including matching, in reasonable time', () => {
    const modules = Array.from({ length: 4_000 }, (_, i) =>
      mod(
        API,
        `src/f${i}.ts`,
        [1, 7, 31, 101].map((step) => `src/f${(i + step) % 4_000}.ts`),
        { componentKey: 'api' },
      ),
    );
    const endpoints = Array.from({ length: 1_000 }, (_, i) =>
      endpoint(`GET /api/r${i}/:param`, `src/f${i}.ts:1`, { response: obj({ id: str }) }),
    );
    const consumers = Array.from({ length: 2_000 }, (_, i) =>
      call(`GET /r${i % 1_000}/:param`, `src/c${i}.ts:1`, {
        hadBaseUrlPrefix: true,
        reads: ['id'],
      }),
    );
    const models = [apiRepo(undefined, { modules, endpoints }), webRepo(consumers)];
    const start = performance.now();
    const { graph, links } = buildDependencyGraph(models);
    const impact = computeImpact(graph, changed(m('src/f0.ts')));
    const elapsed = performance.now() - start;
    expect(graph.nodes.length).toBeGreaterThan(7_000);
    expect(links).toHaveLength(2_000);
    expect(impact.affectedComponents).toContain(nodeId.component(WEB, 'web'));
    expect(elapsed).toBeLessThan(3_000);
  });

  it('cuts a generated chain of 50,000 imports instead of running out of memory, and says so', () => {
    const lines = Array.from({ length: 50_000 }, (_, i) => `n${i + 1} imports n${i}`);
    const impact = computeImpact(graphOf(...lines), changed('n0'));
    expect(impact.impacted.at(-1)?.distance).toBe(100);
    expect(impact.limitations.join()).toContain('further than 100 steps');
  });
});
