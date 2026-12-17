import { describe, expect, it } from 'vitest';
import { computeImpact } from '@bifrost/engine';
import { edgeId, type DependencyGraph, type EdgeKind, type GraphNode } from '@bifrost/shared';
import { graph as recorded } from '@/testing/fixtures';
import { reachCounts, toNetwork, walkFrom } from './walk';

const GROUPS = ['repository', 'component', 'environment'];
const partsOf = (graph: DependencyGraph) => graph.nodes.filter((n) => !GROUPS.includes(n.kind));

/** What the engine says about a change to one part, without the groups that this page leaves out. */
function engineReach(graph: DependencyGraph, id: string): Record<string, string> {
  const { impacted } = computeImpact(graph, [{ nodeId: id, reason: 'file_modified' }]);
  const kinds = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  return Object.fromEntries(
    impacted
      .filter((n) => n.distance > 0 && !GROUPS.includes(kinds.get(n.nodeId)!))
      .map((n) => [n.nodeId, `${n.distance} ${n.confidence}`]),
  );
}

function graphOf(nodes: string[], edges: [from: string, kind: EdgeKind, to: string][]) {
  const kindOf = (id: string) => id.split(':')[0] as GraphNode['kind'];
  return {
    nodes: nodes.map((id) => ({ id, kind: kindOf(id), label: id })),
    edges: edges.map(([from, kind, to]) => ({
      id: edgeId(from, kind, to),
      from,
      to,
      kind,
      confidence: 'static' as const,
      provenance: { extractor: kind === 'serves' ? 'route-handler' : 'test' },
    })),
  } satisfies DependencyGraph;
}

/** app.ts mounts an index that collects two routers; the users router shares a type with its service. */
const MOUNTED = graphOf(
  [
    'module:app',
    'module:index',
    'module:users',
    'module:orders',
    'module:userService',
    'module:auth',
    'module:page',
    'endpoint:health',
    'endpoint:users',
    'endpoint:orders',
  ],
  [
    ['module:app', 'imports', 'module:index'],
    ['module:index', 'imports', 'module:users'],
    ['module:index', 'imports', 'module:orders'],
    ['module:users', 'imports', 'module:userService'],
    ['module:userService', 'imports', 'module:users'],
    ['module:users', 'imports', 'module:auth'],
    ['module:orders', 'imports', 'module:auth'],
    ['endpoint:health', 'serves', 'module:app'],
    ['endpoint:users', 'serves', 'module:users'],
    ['endpoint:orders', 'serves', 'module:orders'],
    ['module:page', 'consumes', 'endpoint:users'],
    ['module:page', 'consumes', 'endpoint:health'],
  ],
);

describe.each([
  ['the recorded graph', recorded.graph],
  ['an app that mounts routers', MOUNTED],
])('%s', (_, graph) => {
  const net = toNetwork(partsOf(graph), graph.edges);

  it('is walked exactly like the engine does', () => {
    // A changed migration is special: the engine adds its collections to the change itself.
    for (const { id } of partsOf(graph).filter((n) => n.kind !== 'migration')) {
      const steps = walkFrom(net, id);
      expect(
        Object.fromEntries(steps.map((s) => [s.id, `${s.distance} ${s.confidence}`])),
        id,
      ).toEqual(engineReach(graph, id));
    }
  });

  it('gives every part the number of parts it reaches', () => {
    const counts = reachCounts(net);
    net.ids.forEach((id, i) => expect(counts[i], id).toBe(walkFrom(net, id).length));
  });

  it('explains every step with an edge from a part that is one step nearer', () => {
    for (const id of net.ids) {
      const steps = walkFrom(net, id);
      const distance = new Map([[id, 0], ...steps.map((s) => [s.id, s.distance] as const)]);
      for (const s of steps) {
        expect(s.edge).not.toBeNull();
        expect(distance.get(s.from!)).toBe(s.distance - 1);
      }
    }
  });
});

describe('a file that mounts a router', () => {
  const net = toNetwork(partsOf(MOUNTED), MOUNTED.edges);
  const reached = (id: string) => walkFrom(net, id).map((s) => s.id);

  it('is reached by a change to the router, but not its own endpoints', () => {
    expect(reached('module:userService')).toContain('module:app');
    expect(reached('module:userService')).not.toContain('endpoint:health');
  });

  it('reaches its own endpoints when it changes itself', () => {
    expect(reached('module:app')).toEqual(['endpoint:health', 'module:page']);
  });
});

describe('a migration', () => {
  const ENDS = ['migration:m', 'collection:users'] as const;
  const nodes = [...ENDS, 'module:user', 'module:lib'];
  const others = [
    ['module:user', 'reads', 'collection:users'],
    ['migration:m', 'imports', 'module:lib'],
  ] as [string, EdgeKind, string][];

  it.each([
    ['as the engine draws it', [ENDS[0], 'migrates', ENDS[1]]],
    ['as the sample draws it', [ENDS[1], 'migrates', ENDS[0]]],
  ] as [string, [string, EdgeKind, string]][])('changes its collection, %s', (_, edge) => {
    const graph = graphOf(nodes, [edge, ...others]);
    const net = toNetwork(graph.nodes, graph.edges);
    const reached = (id: string) => walkFrom(net, id).map((s) => s.id);
    expect(reached('migration:m')).toEqual(['collection:users', 'module:user']);
    // It has already run, so neither today's schema nor a helper it once used changes the data.
    expect(reached('collection:users')).toEqual(['module:user']);
    expect(reached('module:lib')).toEqual(['migration:m']);
  });
});

it('knows no reach for a part that is not in the graph', () => {
  expect(walkFrom(toNetwork([], []), 'module:gone')).toEqual([]);
});
