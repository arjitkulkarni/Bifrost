import type { Confidence, GraphEdge } from '@bifrost/shared';
import { routerFiles } from './routers';

/**
 * How a change travels through the graph. This page promises what a report will find, so the rules
 * are those of the engine (packages/engine/src/graph/impact.ts). An edge points from the dependent
 * to the dependency, and a change travels the other way, except that
 *
 * - a test is selected by a change, and the walk stops there: nothing depends on a test;
 * - a changed migration changes its collections, but a collection does not change a migration that
 *   has already run. The sample and the engine draw that edge in opposite directions;
 * - a file that mounts a router is reached by a change to it. The endpoints that the mounting file
 *   declares itself are not, or every change would reach all of them through `app.ts`.
 *
 * Ids are numbered once per graph, because a project can have thousands of parts and the reach of
 * every one of them is on the page.
 */

interface Link {
  /** The dependent. */
  to: number;
  edge: GraphEdge;
}

export interface Network {
  ids: readonly string[];
  index: ReadonlyMap<string, number>;
  /** Who depends on each part, by its number. */
  dependents: readonly (readonly Link[])[];
  isTest: readonly boolean[];
  isRouter: readonly boolean[];
}

/** Dependent and dependency of an edge, in this order. Null for edges that only group parts. */
export function endsOf(edge: GraphEdge): [dependent: string, dependency: string] | null {
  if (edge.kind === 'contains' || edge.kind === 'deploysTo') return null;
  if (edge.kind === 'migrates' && edge.from.startsWith('migration:')) return [edge.to, edge.from];
  return [edge.from, edge.to];
}

export function toNetwork(
  parts: Iterable<{ id: string; kind: string }>,
  edges: readonly GraphEdge[],
): Network {
  const ids: string[] = [];
  const isTest: boolean[] = [];
  for (const { id, kind } of parts) {
    ids.push(id);
    isTest.push(kind === 'testSuite');
  }
  const index = new Map(ids.map((id, i) => [id, i]));
  const dependents: Link[][] = ids.map(() => []);
  for (const edge of edges) {
    const [from, to] = (endsOf(edge) ?? []).map((id) => index.get(id));
    if (from !== undefined && to !== undefined) dependents[to]!.push({ to: from, edge });
  }
  const routers = routerFiles(edges);
  return { ids, index, dependents, isTest, isRouter: ids.map((id) => routers.has(id)) };
}

/**
 * Whether a change passes over a link, and how the next part then counts: as reached by a mount
 * only, or as a real dependent. Null when the change stops here.
 */
function pass(
  { isTest, isRouter }: Network,
  at: number,
  isOrigin: boolean,
  isMounted: boolean,
  { kind }: GraphEdge,
): boolean | null {
  if (isTest[at] && !isOrigin) return null;
  if (kind === 'migrates' && !isOrigin) return null;
  if (kind === 'serves' && isMounted) return null;
  return kind === 'imports' && (isMounted || isRouter[at]!);
}

/** How many other parts a change to each part reaches, at any distance. */
export function reachCounts(net: Network): Int32Array {
  const size = net.ids.length;
  const counts = new Int32Array(size);
  // Two states per part, because one that is mounted can also be reached as a real dependent. The
  // number of the walk marks what it has seen, which saves clearing the arrays in between.
  const seen = new Int32Array(size * 2).fill(-1);
  const counted = new Int32Array(size).fill(-1);
  const queue = new Int32Array(size * 2);
  for (let origin = 0; origin < size; origin++) {
    let length = 1;
    queue[0] = origin * 2;
    seen[origin * 2] = origin;
    counted[origin] = origin;
    for (let next = 0; next < length; next++) {
      const state = queue[next]!;
      const at = state >> 1;
      for (const { to, edge } of net.dependents[at]!) {
        const isMounted = pass(net, at, next === 0, (state & 1) === 1, edge);
        if (isMounted === null) continue;
        if (counted[to] !== origin) {
          counted[to] = origin;
          counts[origin]! += 1;
        }
        const key = to * 2 + (isMounted ? 1 : 0);
        if (seen[key] === origin) continue;
        seen[key] = origin;
        queue[length++] = key;
      }
    }
  }
  return counts;
}

export interface Step {
  id: string;
  distance: number;
  /** Weakest confidence on the way here. */
  confidence: Confidence;
  /** The edge that was followed, and the part it came from. Null for the origin. */
  edge: GraphEdge | null;
  from: string | null;
}

interface State extends Step {
  at: number;
  isMounted: boolean;
}

const RANK: Record<Confidence, number> = { declared: 2, static: 1, inferred: 0 };

/** Negative when `a` explains better how a part is reached: shorter, more certain, lower id. */
const compare = (a: State, b: State): number =>
  a.distance - b.distance ||
  RANK[b.confidence] - RANK[a.confidence] ||
  Number((a.from ?? '') > (b.from ?? '')) - Number((a.from ?? '') < (b.from ?? ''));

/** Everything a change to `origin` reaches, nearest first, with the best explanation for each. */
export function walkFrom(net: Network, origin: string): Step[] {
  const start = net.index.get(origin);
  if (start === undefined) return [];
  const first: State = {
    id: origin,
    at: start,
    distance: 0,
    confidence: 'declared',
    isMounted: false,
    edge: null,
    from: null,
  };
  const settled = new Map<number, State>([[start * 2, first]]);
  for (let frontier = [first]; frontier.length > 0;) {
    const found = new Map<number, State>();
    for (const step of frontier)
      for (const { to, edge } of net.dependents[step.at]!) {
        const isMounted = pass(net, step.at, step === first, step.isMounted, edge);
        const key = to * 2 + (isMounted ? 1 : 0);
        if (isMounted === null || settled.has(key)) continue;
        const isWeaker = RANK[edge.confidence] < RANK[step.confidence];
        const candidate: State = {
          id: net.ids[to]!,
          at: to,
          distance: step.distance + 1,
          confidence: isWeaker ? edge.confidence : step.confidence,
          isMounted,
          edge,
          from: step.id,
        };
        const rival = found.get(key);
        if (!rival || compare(candidate, rival) < 0) found.set(key, candidate);
      }
    for (const [key, state] of found) settled.set(key, state);
    frontier = [...found.values()];
  }

  const best = new Map<number, State>();
  for (const state of settled.values()) {
    const rival = best.get(state.at);
    if (!rival || compare(state, rival) < 0) best.set(state.at, state);
  }
  best.delete(start);
  return [...best.values()].sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : 1));
}
