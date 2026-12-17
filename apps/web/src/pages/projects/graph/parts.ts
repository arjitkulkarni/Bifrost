import type {
  ComponentDTO,
  Confidence,
  DependencyGraph,
  EdgeKind,
  GraphEdge,
  GraphNode,
} from '@bifrost/shared';
import { toSceneModel } from '@/data/sceneModel';
import { endsOf, reachCounts, toNetwork, walkFrom, type Network } from './walk';

/**
 * The project graph as the screen shows it. Repositories, components and environments only group
 * other nodes, so the map, the list and the table all work with the remaining "parts".
 */

export const PART_KINDS = [
  'module',
  'endpoint',
  'collection',
  'migration',
  'envVar',
  'testSuite',
] as const;
export type PartKind = (typeof PART_KINDS)[number];

export const KIND_WORD: Record<PartKind, { one: string; many: string }> = {
  module: { one: 'File', many: 'Files' },
  endpoint: { one: 'Endpoint', many: 'Endpoints' },
  collection: { one: 'Collection', many: 'Collections' },
  migration: { one: 'Migration', many: 'Migrations' },
  envVar: { one: 'Variable', many: 'Variables' },
  testSuite: { one: 'Test suite', many: 'Test suites' },
};

/** How a dependent uses the part it depends on, as a verb: "imports userService.ts". */
export const EDGE_VERB: Record<EdgeKind, string> = {
  contains: 'contains',
  imports: 'imports',
  serves: 'is served by',
  consumes: 'calls',
  reads: 'reads',
  writes: 'writes to',
  migrates: 'is changed by',
  usesEnv: 'uses',
  validates: 'tests',
  deploysTo: 'deploys to',
};

export interface Part {
  id: string;
  /** What the map and the lists call it: the name of a file, without its folders. */
  label: string;
  /** The whole name: the path of a file, the method and path of an endpoint. */
  title: string;
  kind: PartKind;
  /** Plate of the map, from data (0) to screens (4). */
  layer: number;
  /** Where it lives. A collection belongs to every repository whose code uses it. */
  repoKeys: readonly string[];
  componentId: string | null;
  componentName: string;
  file: string | null;
  /** Folder of a file, or the start of a route before its first parameter: "api/orders". */
  within: string;
  /** How many parts depend on this one directly. */
  direct: number;
  /** How many parts a change here reaches, at any distance. */
  reach: number;
}

/** A graph made ready for the screen. Building it is the expensive step, so it happens once. */
export interface PartGraph {
  parts: ReadonlyMap<string, Part>;
  network: Network;
  /** Dependent and dependency, every pair once. */
  links: ReadonlyArray<readonly [dependent: string, dependency: string]>;
  edges: readonly GraphEdge[];
}

export interface Reached {
  part: Part;
  distance: number;
  /** Weakest link on the way here. */
  confidence: Confidence;
  /** The link to the previous part on the way, one hop closer to the change. */
  edge: GraphEdge;
  from: Part;
}

/** Something the chosen part depends on directly. */
export interface Used {
  part: Part;
  edges: GraphEdge[];
}

export const repoName = (repoKey: string) => repoKey.split('/').pop() ?? repoKey;

/** "shop-api", or "shop-api and shop-worker" for a collection that several repositories use. */
export const placesOf = (part: Part): string => part.repoKeys.map(repoName).join(' and ');

/** "shop-api, src/services/orders": where a part is, as the second line of a list entry. */
export const whereIs = (part: Part): string =>
  [placesOf(part), part.file && part.kind !== 'endpoint' ? part.within : part.componentName]
    .filter(Boolean)
    .join(', ');

const isPart = (n: GraphNode): n is GraphNode & { kind: PartKind } =>
  (PART_KINDS as readonly string[]).includes(n.kind);

const isFile = (n: GraphNode) =>
  n.kind === 'module' || n.kind === 'testSuite' || n.kind === 'migration';

function within(n: GraphNode): string {
  if (isFile(n)) return (n.file ?? '').split('/').slice(0, -1).join('/');
  if (n.kind !== 'endpoint') return '';
  const segments = (n.label.split(' ').at(-1) ?? '').split('/').filter(Boolean);
  const parameter = segments.findIndex((s) => /[:*{]/.test(s));
  return (parameter < 0 ? segments : segments.slice(0, parameter)).join('/');
}

/**
 * Files by their name alone, because a map has no room for paths. The folder is added where the
 * name says too little: index.ts, or a name that several files have.
 */
function shortLabels(nodes: readonly GraphNode[]): Map<string, string> {
  const named = nodes
    .filter((n) => isFile(n) && n.file)
    .map((n) => ({ n, path: n.file!.split('/') }));
  const times = new Map<string, number>();
  for (const { path } of named) times.set(path.at(-1)!, (times.get(path.at(-1)!) ?? 0) + 1);
  return new Map(
    named.map(({ n, path }) => {
      const name = path.at(-1)!;
      // The date in front of a migration is for sorting. It stays in the title.
      if (n.kind === 'migration') return [n.id, name.replace(/^\d{6,}[-_.]/, '') || name];
      const isVague = name.startsWith('index.') || times.get(name)! > 1;
      return [n.id, isVague ? path.slice(-2).join('/') : name];
    }),
  );
}

export function buildParts(graph: DependencyGraph, components: readonly ComponentDTO[]): PartGraph {
  const nodes = graph.nodes.filter(isPart);
  const network = toNetwork(nodes, graph.edges);
  const layers = new Map(toSceneModel(graph, { components }).nodes.map((n) => [n.id, n.layer]));
  const names = new Map(
    graph.nodes.filter((n) => n.kind === 'component').map((n) => [n.id, n.label]),
  );
  for (const c of components) names.set(c.nodeId, c.name);
  const labels = shortLabels(nodes);
  const homes = new Map(nodes.map((n) => [n.id, n.repoKey]));

  const links: [string, string][] = [];
  const direct = new Map<string, number>();
  const users = new Map<string, Set<string>>();
  const known = new Set<string>();
  for (const edge of graph.edges) {
    const [from, to] = endsOf(edge) ?? [];
    if (!from || !to || from === to || !network.index.has(from) || !network.index.has(to)) continue;
    // A collection that only a migration and its users mention has no repository of its own.
    if (!homes.get(from) && homes.get(to))
      (users.get(from) ?? mapSet(users, from)).add(homes.get(to)!);
    if (!homes.get(to) && homes.get(from))
      (users.get(to) ?? mapSet(users, to)).add(homes.get(from)!);
    const key = `${from}\n${to}`;
    if (known.has(key)) continue;
    known.add(key);
    links.push([from, to]);
    direct.set(to, (direct.get(to) ?? 0) + 1);
  }

  const reach = reachCounts(network);
  const parts = new Map<string, Part>();
  for (const n of nodes)
    parts.set(n.id, {
      id: n.id,
      label: labels.get(n.id) ?? n.label,
      title: isFile(n) && n.file ? n.file : n.label,
      kind: n.kind,
      layer: layers.get(n.id) ?? 0,
      repoKeys: n.repoKey ? [n.repoKey] : [...(users.get(n.id) ?? [])].sort(),
      componentId: n.componentId ?? null,
      componentName: names.get(n.componentId ?? '') ?? '',
      file: n.file ?? null,
      within: within(n),
      direct: direct.get(n.id) ?? 0,
      reach: reach[network.index.get(n.id)!]!,
    });
  return { parts, network, links, edges: graph.edges };
}

function mapSet(map: Map<string, Set<string>>, key: string): Set<string> {
  const set = new Set<string>();
  map.set(key, set);
  return set;
}

/** Everything that a change to `id` reaches, nearest first, with the link that carries it. */
export const reachOf = ({ parts, network }: PartGraph, id: string): Reached[] =>
  walkFrom(network, id).flatMap(({ id: at, distance, confidence, edge, from }) => {
    const [part, previous] = [parts.get(at), parts.get(from ?? '')];
    return part && previous && edge ? [{ part, distance, confidence, edge, from: previous }] : [];
  });

/** What `id` depends on directly, in the order of the plates. */
export function usedBy({ parts, edges }: PartGraph, id: string): Used[] {
  const found = new Map<string, Used>();
  for (const edge of edges) {
    const [from, to] = endsOf(edge) ?? [];
    const part = from === id && to !== id ? parts.get(to ?? '') : undefined;
    if (!part) continue;
    const used = found.get(part.id);
    if (used) used.edges.push(edge);
    else found.set(part.id, { part, edges: [edge] });
  }
  return [...found.values()].sort(
    (a, b) => b.part.layer - a.part.layer || a.part.label.localeCompare(b.part.label),
  );
}

/** The source file whose change reaches the most. Migrations reach further, but run only once. */
export function widestReach(parts: Iterable<Part>): Part | null {
  let best: Part | null = null;
  for (const p of parts) if (p.kind === 'module' && p.reach > (best?.reach ?? 0)) best = p;
  return best;
}
