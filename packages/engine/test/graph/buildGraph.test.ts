import { edgeId, nodeId, type DependencyGraph, type EdgeKind } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { buildDependencyGraph } from '../../src/graph/buildGraph';
import {
  API,
  apiRepo,
  at,
  call,
  CARD,
  CLIENT,
  config,
  diagnostic,
  endpoint,
  mod,
  readsName,
  repo,
  ROUTES,
  SERVICE,
  shuffledModels,
  testFile,
  USER_ROUTE,
  userShape,
  WEB,
  webRepo,
} from './builders';

const ids = (graph: DependencyGraph) => graph.nodes.map((n) => n.id);
const edge = (graph: DependencyGraph, from: string, kind: EdgeKind, to: string) =>
  graph.edges.find((e) => e.id === edgeId(from, kind, to));
const userEndpoint = nodeId.endpoint(API, 'GET', '/api/users/:param');

const project = () => [apiRepo(userShape()), webRepo([readsName()])];

describe('buildDependencyGraph', () => {
  it('connects repositories from the service file to the component that reads the field', () => {
    const { graph, links } = buildDependencyGraph(project());
    expect(edge(graph, userEndpoint, 'serves', nodeId.module(API, ROUTES))).toMatchObject({
      confidence: 'static',
      provenance: { extractor: 'route-handler', location: { file: ROUTES, line: 20 } },
    });
    expect(edge(graph, userEndpoint, 'serves', nodeId.module(API, SERVICE))).toBeDefined();
    expect(edge(graph, nodeId.module(WEB, CLIENT), 'consumes', userEndpoint)).toMatchObject({
      provenance: {
        extractor: 'route-consumer-match',
        location: { repoKey: WEB, file: CLIENT, line: 7 },
      },
    });
    expect(
      edge(graph, nodeId.module(WEB, CARD), 'consumes', userEndpoint)?.provenance,
    ).toMatchObject({
      extractor: 'response-field-read',
      location: { file: CARD, line: 9 },
    });
    expect(links).toEqual([
      {
        endpointKey: `${API} ${USER_ROUTE}`,
        consumerRepoKey: WEB,
        consumerFile: CLIENT,
        consumerLine: 7,
        confidence: 'static',
      },
    ]);
  });

  it('gives every edge a provenance and two existing ends', () => {
    const { graph } = buildDependencyGraph(project());
    const known = new Set(ids(graph));
    for (const e of graph.edges) {
      expect(e.provenance.extractor).not.toBe('');
      expect(known.has(e.from) && known.has(e.to)).toBe(true);
    }
  });

  it('describes components from the config and leaves unclaimed files with the repository', () => {
    const model = repo(API, {
      config: config([{ id: 'api', paths: ['src/**'], criticality: 'critical' }]),
      modules: [mod(API, 'src/a.ts', [], { componentKey: 'api' }), mod(API, 'scripts/x.ts')],
    });
    const { graph } = buildDependencyGraph([model]);
    expect(graph.nodes.find((n) => n.id === nodeId.component(API, 'api'))).toMatchObject({
      label: 'The api',
      meta: { criticality: 'critical' },
    });
    expect(
      edge(graph, nodeId.component(API, 'api'), 'contains', nodeId.module(API, 'src/a.ts')),
    ).toBeDefined();
    expect(
      edge(graph, nodeId.repository(API), 'contains', nodeId.module(API, 'scripts/x.ts')),
    ).toBeDefined();
  });

  it('shares collections between repositories and connects migrations to them', () => {
    const users = { collection: 'users', mode: 'read' as const, fields: ['name'] };
    const one = repo(API, {
      dbModels: [
        {
          name: 'User',
          collection: 'users',
          repoKey: API,
          file: 'src/User.ts',
          location: at(API, 'src/User.ts:3'),
          fields: {},
        },
      ],
      dbAccesses: [
        {
          ...users,
          mode: 'write',
          repoKey: API,
          file: 'src/save.ts',
          location: at(API, 'src/save.ts:4'),
        },
      ],
      migrations: [
        {
          repoKey: API,
          file: 'migrations/001.js',
          location: at(API, 'migrations/001.js'),
          operations: [
            { kind: 'dropField', collection: 'users', field: 'name', destructive: true, line: 6 },
          ],
          hasDown: false,
        },
      ],
    });
    const two = repo('acme/reports', {
      dbAccesses: [
        {
          ...users,
          repoKey: 'acme/reports',
          file: 'src/r.ts',
          location: at('acme/reports', 'src/r.ts:8'),
        },
      ],
    });
    const { graph } = buildDependencyGraph([one, two]);
    const collection = nodeId.collection('users');
    expect(graph.nodes.filter((n) => n.kind === 'collection')).toHaveLength(1);
    expect(edge(graph, nodeId.module(API, 'src/User.ts'), 'reads', collection)).toBeDefined();
    expect(edge(graph, nodeId.module(API, 'src/save.ts'), 'writes', collection)).toBeDefined();
    expect(
      edge(graph, nodeId.module('acme/reports', 'src/r.ts'), 'reads', collection),
    ).toBeDefined();
    expect(
      edge(graph, nodeId.migration(API, 'migrations/001.js'), 'migrates', collection)?.provenance
        .note,
    ).toBe('dropField');
  });

  it('keeps the edge to the handler when the same file also declares the response', () => {
    const declared = { file: ROUTES, line: 4 };
    const model = apiRepo(userShape(), {
      endpoints: [
        endpoint(USER_ROUTE, `${ROUTES}:20`, {
          response: userShape(),
          responseSource: 'declared',
          responseLocation: { repoKey: API, ...declared },
          responseDependsOn: [ROUTES, SERVICE],
        }),
      ],
    });
    const { graph } = buildDependencyGraph([model]);
    const serves = (file: string) =>
      edge(graph, userEndpoint, 'serves', nodeId.module(API, file))?.provenance.extractor;
    // The impact analysis recognises routers by this extractor.
    expect(serves(ROUTES)).toBe('route-handler');
    expect(serves(SERVICE)).not.toBe('route-handler');
  });

  it('never shows a value that someone pasted into the manifest', () => {
    const env = {
      required: ['API_KEY=sk_live_secret'],
      optional: ['OTHER = sk_live_secret', '=sk_live_secret'],
      environments: { production: ['API_KEY=sk_live_secret'] },
    };
    const model = repo(API, { config: config([{ id: 'api', paths: ['src/**'] }], { env }) });
    const { graph } = buildDependencyGraph([model]);
    expect(JSON.stringify(graph)).not.toContain('sk_live_secret');
    expect(ids(graph).filter((id) => id.startsWith('env:'))).toEqual([
      nodeId.envVar(API, 'API_KEY'),
      nodeId.envVar(API, 'OTHER'),
    ]);
  });

  it('represents environment variables without values, and environments from the manifest', () => {
    const model = repo(API, {
      config: config([{ id: 'api', paths: ['src/**'] }], {
        env: { required: ['DATABASE_URL'], environments: { production: ['DATABASE_URL'] } },
      }),
      envRefs: [
        {
          key: 'TOKEN',
          repoKey: API,
          file: 'src/a.ts',
          location: at(API, 'src/a.ts:2'),
          kind: 'process.env',
        },
      ],
    });
    const { graph } = buildDependencyGraph([model]);
    expect(graph.nodes.find((n) => n.id === nodeId.envVar(API, 'TOKEN'))?.meta).toEqual({
      manifest: 'undeclared',
    });
    expect(graph.nodes.find((n) => n.id === nodeId.envVar(API, 'DATABASE_URL'))?.meta).toEqual({
      manifest: 'required',
    });
    expect(
      edge(graph, nodeId.module(API, 'src/a.ts'), 'usesEnv', nodeId.envVar(API, 'TOKEN')),
    ).toBeDefined();
    expect(
      edge(graph, nodeId.repository(API), 'deploysTo', nodeId.environment(API, 'production')),
    ).toBeDefined();
  });

  it('turns everything a test touches into validates edges and keeps tests out of the links', () => {
    const test = 'src/users.test.ts';
    const model = webRepo([readsName(), call(USER_ROUTE, `${test}:4`, { reads: ['name'] })]);
    model.modules.push(mod(WEB, test, [CLIENT], { isTest: true, componentKey: 'web' }));
    model.tests.push(testFile(WEB, test, [CLIENT, CARD]));
    const { graph, links } = buildDependencyGraph([apiRepo(userShape()), model]);
    const suite = nodeId.testSuite(WEB, test);
    expect(ids(graph)).not.toContain(nodeId.module(WEB, test));
    const outgoing = graph.edges.filter((e) => e.from === suite);
    expect(new Set(outgoing.map((e) => e.kind))).toEqual(new Set(['validates']));
    expect(outgoing.map((e) => e.to)).toEqual(
      [userEndpoint, nodeId.module(WEB, CLIENT), nodeId.module(WEB, CARD)].sort(),
    );
    expect(links.map((l) => l.consumerFile)).toEqual([CLIENT]);
  });

  it('shows ambiguous calls as inferred edges with a note, but not as links', () => {
    const other = repo('acme/billing', {
      endpoints: [endpoint(USER_ROUTE, 'src/x.ts:1', { repoKey: 'acme/billing' })],
    });
    const { graph, links } = buildDependencyGraph([...project(), other]);
    expect(links).toEqual([]);
    const consumes = graph.edges.filter((e) => e.kind === 'consumes');
    expect(consumes).toHaveLength(2);
    expect(
      consumes.every(
        (e) => e.confidence === 'inferred' && /One of 2/.test(e.provenance.note ?? ''),
      ),
    ).toBe(true);
  });

  it('keeps the strongest proof when several calls support the same edge', () => {
    const weak = call(USER_ROUTE, `${CLIENT}:3`, { hadBaseUrlPrefix: true });
    const { graph, links } = buildDependencyGraph([
      apiRepo(userShape()),
      webRepo([weak, call(USER_ROUTE, `${CLIENT}:30`)]),
    ]);
    expect(edge(graph, nodeId.module(WEB, CLIENT), 'consumes', userEndpoint)?.confidence).toBe(
      'static',
    );
    expect(links.map((l) => [l.consumerLine, l.confidence])).toEqual([
      [3, 'inferred'],
      [30, 'static'],
    ]);
  });

  it('lists a call site once, with the better confidence', () => {
    const uncertain = call(USER_ROUTE, `${CLIENT}:7`, { hadBaseUrlPrefix: true, rawUrl: 'a' });
    const certain = call(USER_ROUTE, `${CLIENT}:7`, { rawUrl: 'b' });
    const { links } = buildDependencyGraph([apiRepo(userShape()), webRepo([uncertain, certain])]);
    expect(links.map((l) => l.confidence)).toEqual(['static']);
  });

  it('is identical for shuffled input and does not modify its input', () => {
    const models = [
      ...project(),
      repo('acme/billing', {
        endpoints: [endpoint('GET /x', 'src/x.ts:1', { repoKey: 'acme/billing' })],
      }),
    ];
    models[0]!.diagnostics.push(
      diagnostic('dynamic_route', API, 'src/a.ts:1'),
      diagnostic('parse_error', API, 'src/b.ts:1'),
    );
    const copy = structuredClone(models);
    const expected = buildDependencyGraph(models);
    expect(models).toEqual(copy);
    for (let seed = 1; seed <= 25; seed += 1) {
      expect(buildDependencyGraph(shuffledModels(models, seed))).toEqual(expected);
    }
  });

  it('handles empty projects, hostile names and imports of files that were not modelled', () => {
    expect(buildDependencyGraph([])).toEqual({ graph: { nodes: [], edges: [] }, links: [] });
    const model = repo('__proto__', {
      modules: [mod('__proto__', 'constructor', ['data.json', 'constructor', '__proto__'])],
    });
    const { graph } = buildDependencyGraph([model]);
    expect(graph.nodes.find((n) => n.id === nodeId.module('__proto__', 'data.json'))?.meta).toEqual(
      { analysed: false },
    );
    expect(graph.edges.some((e) => e.from === e.to)).toBe(false);
    expect(({} as Record<string, unknown>).analysed).toBeUndefined();
  });
});
