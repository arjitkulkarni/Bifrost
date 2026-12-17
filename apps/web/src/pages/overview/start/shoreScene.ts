import type {
  ComponentDTO,
  DependencyGraph,
  GraphNode,
  ProjectGraphDTO,
  RepositoryDTO,
} from '@bifrost/shared';
import type { SceneEdge, SceneNode } from '@/scene/types';
import { repoName } from '../../projects/graph/parts';
import { isMapped, linkedKeys, linksBetween, type Links } from './links';

/**
 * The crossing while it is being built. Every repository is a shore. The bridge between them stays
 * up until something in one repository turns out to depend on the other, and a shore fills with
 * real parts as soon as its repository was read.
 */

export interface ShoreScene {
  nodes: SceneNode[];
  edges: SceneEdge[];
  /** Plate captions, one for each layer in use. */
  layers: string[];
  /** A link between two repositories was found, so the bridge is down. */
  connected: boolean;
}

/** More solids than this on one shore hide each other. */
const PARTS_PER_SHORE = 6;
const MOST_SHORES = 4;
const MOST_COLLECTIONS = 3;
const DATA = 0;

const NO_LINKS: Links = { uses: [], shared: [] };

/** What stands on a shore before its repository was read: an example of what will be there. */
const IMAGINED = [
  {
    name: 'One repository',
    parts: [
      { kind: 'service', label: 'Service' },
      { kind: 'endpoint', label: 'Endpoint' },
    ],
  },
  {
    name: 'One that uses it',
    parts: [
      { kind: 'module', label: 'API client' },
      { kind: 'page', label: 'Page' },
    ],
  },
];

const towerId = (index: number) => `shore:${index}`;

export function buildShores(
  repositories: readonly RepositoryDTO[],
  project: ProjectGraphDTO | undefined,
  components: readonly ComponentDTO[],
): ShoreScene {
  const graph = project?.graph;
  const links = graph ? linksBetween(graph) : NO_LINKS;
  const connected = linkedKeys(links).size > 0;
  const shown = connected ? inOrder(repositories, links) : repositories.slice(0, 2);
  const parts = graph ? partsToShow(graph, links) : new Map<string, GraphNode[]>();

  const nodes: SceneNode[] = [];
  const captions: string[] = [];
  for (let i = 0; i < Math.max(2, shown.length); i++) {
    const layer = DATA + 1 + i;
    const imagined = IMAGINED[i % IMAGINED.length]!;
    const repository = shown[i];
    captions.push(repository ? nameAmong(shown, repository) : imagined.name);
    nodes.push({
      id: towerId(i),
      label: stateOf(repository, components),
      layer,
      // The scene puts a drawbridge in front of a last plate that holds an environment, and keeps
      // it raised while something before it is unknown. That is the case until there is a link.
      kind: 'environment',
      status: connected ? 'idle' : 'unknown',
    });
    // A repository that was read stands there with what was found in it, also when that is nothing.
    if (repository && isMapped(repository, project))
      nodes.push(
        ...(parts.get(repository.repoKey) ?? []).map((n) => ({
          id: n.id,
          label: shortLabel(n),
          layer,
          kind: solidOf(n),
        })),
      );
    else
      nodes.push(
        ...imagined.parts.map((part) => ({ ...part, id: `${towerId(i)}:${part.kind}`, layer })),
      );
  }

  const drawn = new Set(nodes.map((n) => n.id));
  const isUsed = (id: string) => graph!.edges.some((e) => e.to === id && drawn.has(e.from));
  const data = (graph?.nodes ?? [])
    .filter((n) => n.kind === 'collection' && isUsed(n.id))
    .slice(0, MOST_COLLECTIONS);
  for (const n of data) {
    nodes.push({ id: n.id, label: n.label, layer: DATA, kind: n.kind });
    drawn.add(n.id);
  }
  return {
    nodes,
    edges: (graph?.edges ?? [])
      .filter((e) => e.kind !== 'contains' && drawn.has(e.from) && drawn.has(e.to))
      .map(({ from, to }) => ({ from, to })),
    layers: data.length > 0 ? ['Data', ...captions] : captions,
    connected,
  };
}

/** What is known about a repository, in the words that stand above its tower. */
function stateOf(
  repository: RepositoryDTO | undefined,
  components: readonly ComponentDTO[],
): string {
  if (!repository) return 'Not connected yet';
  if (repository.lastSyncedAt === null)
    return repository.syncError ? 'Could not be read' : 'Being read';
  const own = components.filter((c) => c.repositoryId === repository.id);
  return own.length === 1 ? own[0]!.name : 'Read';
}

/** Captions have to differ, also for two forks that share a name. */
const nameAmong = (all: readonly RepositoryDTO[], { fullName }: RepositoryDTO) =>
  all.filter((r) => repoName(r.fullName) === repoName(fullName)).length > 1
    ? fullName
    : repoName(fullName);

const shortLabel = (n: GraphNode) =>
  n.kind === 'module' ? (n.label.split('/').pop() ?? n.label) : n.label;

/** Screens get their own solid, as in the crossing of a pull request. */
const solidOf = (n: GraphNode) =>
  n.kind === 'module' && n.label.endsWith('.tsx') ? 'page' : n.kind;

/**
 * The parts worth showing of each repository. Whatever takes part in a link comes first, then
 * endpoints, then the files that most others are tied to.
 */
function partsToShow(graph: DependencyGraph, { uses, shared }: Links): Map<string, GraphNode[]> {
  const crossing = new Set([
    ...uses.flatMap((u) => [...u.users, ...u.used]),
    ...shared.flatMap((s) => [...s.users]),
  ]);
  const ties = new Map<string, number>();
  for (const { kind, from, to } of graph.edges)
    if (kind !== 'contains' && kind !== 'validates')
      for (const id of [from, to]) ties.set(id, (ties.get(id) ?? 0) + 1);
  const weight = (n: GraphNode) =>
    (crossing.has(n.id) ? 10_000 : 0) + (n.kind === 'endpoint' ? 1_000 : 0) + (ties.get(n.id) ?? 0);

  const parts = new Map<string, GraphNode[]>();
  for (const n of graph.nodes) {
    const wanted = n.kind === 'endpoint' || (n.kind === 'module' && ties.has(n.id));
    if (wanted && n.repoKey) parts.set(n.repoKey, [...(parts.get(n.repoKey) ?? []), n]);
  }
  for (const [repoKey, all] of parts)
    parts.set(
      repoKey,
      all
        .sort((a, b) => weight(b) - weight(a) || a.id.localeCompare(b.id))
        .slice(0, PARTS_PER_SHORE),
    );
  return parts;
}

/** The repositories that take part in a link, what is used before what uses it. */
function inOrder(repositories: readonly RepositoryDTO[], links: Links): RepositoryDTO[] {
  const linked = linkedKeys(links);
  const balance = (key: string) =>
    links.uses.filter((u) => u.from === key).length - links.uses.filter((u) => u.to === key).length;
  return repositories
    .filter((r) => linked.has(r.repoKey))
    .sort((a, b) => balance(a.repoKey) - balance(b.repoKey))
    .slice(0, MOST_SHORES);
}
