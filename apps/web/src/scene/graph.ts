/**
 * Impact reasoning for the scene: who is reached, when the pulse gets there, and what that does
 * to the crossing into production. Pure functions, shared by WebGL, the SVG fallback and the
 * screen-reader summary, so all three always tell the same story.
 */
import type { GateState, SceneEdge, SceneNode, ShownStatus } from './types';

/**
 * Breadth-first distance from `origin` to everything that depends on it. Edges point from the
 * dependent to the dependency, so impact walks them backwards. Cycles and edges to nodes that
 * are not in `nodes` are ignored safely. An unknown origin gives an empty map.
 */
export function impactFrom(
  nodes: readonly Pick<SceneNode, 'id'>[],
  edges: readonly SceneEdge[],
  origin: string | null,
): Map<string, number> {
  const hops = new Map<string, number>();
  const known = new Set(nodes.map((n) => n.id));
  if (origin === null || !known.has(origin)) return hops;

  const dependents = new Map<string, string[]>();
  for (const { from, to } of edges) {
    if (!known.has(from) || !known.has(to)) continue;
    const list = dependents.get(to);
    if (list) list.push(from);
    else dependents.set(to, [from]);
  }

  hops.set(origin, 0);
  const queue = [origin];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    for (const next of dependents.get(id) ?? []) {
      if (hops.has(next)) continue;
      hops.set(next, hops.get(id)! + 1);
      queue.push(next);
    }
  }
  return hops;
}

/** Production is recognised by kind, so a graph without one simply has no gate. */
const isDestination = (n: SceneNode) => /^(environment|production|release)$/.test(n.kind);

/** The layer behind the gate: the last one, if it holds a deployment target. */
export function gateLayer(nodes: readonly SceneNode[]): number | null {
  const last = Math.max(...nodes.map((n) => n.layer));
  const several = nodes.some((n) => n.layer < last);
  return several && nodes.some((n) => n.layer === last && isDestination(n)) ? last : null;
}

/**
 * Same precedence as the product's decision: a failure always blocks, then missing results make
 * it incomplete, then warnings. With no outcome at all the gate stays neutral, because a check
 * that did not report must never look like a pass.
 */
export function gateFrom(statuses: Iterable<ShownStatus | undefined>): GateState {
  const seen = new Set(statuses);
  if (seen.has('failed')) return 'blocked';
  if (seen.has('unknown')) return 'incomplete';
  if (seen.has('warning')) return 'warning';
  return seen.has('passed') ? 'ready' : 'idle';
}

export interface Blast {
  hops: Map<string, number>;
  /** Final status per node once the wave has passed. Unreached nodes are `idle`. */
  shown: Map<string, ShownStatus>;
  /** Seconds after the start at which each reached node reacts. */
  arrival: Map<string, number>;
  gate: GateState;
  gateAt: number;
  /** Time at which the last reaction has started. */
  end: number;
}

const LIFT_TIME = 0.55;
const HOP_TIME = 0.68;
/** Long chains are compressed so that the story never takes longer than this. */
const MAX_TRAVEL = 3.6;

/**
 * Timeline of one blast. With no origin, `revealAll` decides whether the supplied outcomes are
 * shown as they are (a report) or kept neutral until something is selected (the hero).
 */
export function planBlast(
  nodes: readonly SceneNode[],
  edges: readonly SceneEdge[],
  origin: string | null,
  revealAll = false,
): Blast {
  const hops = impactFrom(nodes, edges, origin);
  const behindGate = gateLayer(nodes);
  const shown = new Map<string, ShownStatus>();
  const arrival = new Map<string, number>();
  const maxHop = Math.max(1, ...hops.values());
  const step = Math.min(HOP_TIME, MAX_TRAVEL / maxHop);

  let gateAt = 0;
  for (const n of nodes) {
    const hop = hops.get(n.id);
    const status = n.status && n.status !== 'idle' ? n.status : undefined;
    if (hop === undefined) {
      shown.set(n.id, revealAll && !hops.size ? (status ?? 'idle') : 'idle');
      continue;
    }
    shown.set(n.id, hop === 0 ? 'changed' : (status ?? 'affected'));
    arrival.set(n.id, hop === 0 ? 0 : LIFT_TIME + hop * step);
    if (n.layer !== behindGate) gateAt = Math.max(gateAt, arrival.get(n.id)!);
  }

  const before = nodes.filter((n) => n.layer !== behindGate).map((n) => shown.get(n.id));
  const reaches = !hops.size || nodes.some((n) => n.layer === behindGate && hops.has(n.id));
  const gate = behindGate === null || !reaches ? 'idle' : gateFrom(before);

  // Nothing lands in production before the gate has spoken, and nothing at all if it is shut.
  if (hops.size) gateAt += 0.25;
  for (const n of nodes) {
    if (n.layer !== behindGate || !hops.get(n.id)) continue;
    if (gate === 'blocked' || gate === 'incomplete') {
      arrival.set(n.id, Infinity);
      shown.set(n.id, 'idle');
    } else {
      arrival.set(n.id, Math.max(arrival.get(n.id)!, gateAt + 0.75));
    }
  }
  const landed = [...arrival.values()].filter(Number.isFinite);
  return { hops, shown, arrival, gate, gateAt, end: Math.max(gateAt, ...landed) };
}

export const GATE_LABEL: Record<Exclude<GateState, 'idle'>, string> = {
  ready: 'Ready',
  warning: 'Ready with warnings',
  incomplete: 'Incomplete',
  blocked: 'Blocked',
};

const list = (names: string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** One plain paragraph with the same facts as the picture, for the aria-live region. */
export function describeImpact(
  nodes: readonly SceneNode[],
  edges: readonly SceneEdge[],
  origin: string | null,
): string {
  const source = nodes.find((n) => n.id === origin);
  if (!source) return '';
  const { hops, shown, gate, arrival } = planBlast(nodes, edges, source.id);
  if (hops.size < 2) return `Nothing on this map depends on ${source.label}.`;
  const reached = nodes.filter((n) => hops.get(n.id) && arrival.get(n.id) !== Infinity);
  const held = nodes.filter((n) => arrival.get(n.id) === Infinity).map((n) => n.label);

  const byStatus = (s: ShownStatus) =>
    list(reached.filter((n) => shown.get(n.id) === s).map((n) => n.label));
  const parts = [
    `A change to ${source.label} reaches ${reached.length} ${reached.length === 1 ? 'part' : 'parts'}: ${list(reached.map((n) => n.label))}.`,
  ];
  const say = (status: ShownStatus, words: string) => {
    const names = byStatus(status);
    if (names) parts.push(`${words}: ${names}.`);
  };
  say('failed', 'Failed');
  say('warning', 'Warning');
  say('unknown', 'Not run');
  say('passed', 'Passed');
  if (gate !== 'idle') {
    const stop = held.length ? `, so it does not reach ${list(held)}` : '';
    parts.push(`Crossing to production: ${GATE_LABEL[gate].toLowerCase()}${stop}.`);
  }
  return parts.join(' ');
}
