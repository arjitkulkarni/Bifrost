/**
 * What happens over time: staging a graph, playing a blast, and easing every moving value
 * towards where the timeline says it should be. Plain functions over `SceneState`, no DOM and
 * no WebGL, so the whole sequence can be tested.
 */
import { INTRO_TIME, wireLift, type Body, type SceneState } from './compose';
import { gateLayer, planBlast } from './graph';
import { layoutNodes } from './layout';
import { approach, lerp, mix, type Vec3 } from './math';
import { partsFor } from './shapes';
import type { Palette } from './theme';
import type { GateState, SceneEdge, SceneNode, ShownStatus } from './types';

export interface SceneInput {
  nodes: readonly SceneNode[];
  edges: readonly SceneEdge[];
  origin: string | null;
  selected: string | null;
  mode: 'hero' | 'panel';
}

/** "Far past the end", used for reduced motion. */
const DONE = 1e6;
/** One step long enough for every easing to land on its final value. */
export const LEAP = 1e3;

const GATE_ANGLE: Record<GateState, number> = {
  idle: 0,
  ready: 0,
  warning: 0,
  incomplete: 0.42,
  blocked: 1.02,
};

const LABEL_RANK: Record<ShownStatus, number> = {
  changed: 8,
  failed: 7,
  warning: 6,
  unknown: 5,
  passed: 4,
  affected: 4,
  idle: 1,
};

/** Builds the scene for a graph. Anything that survives from `old` keeps its colour and place. */
export function stageGraph(
  { nodes, edges, mode }: SceneInput,
  palette: Palette,
  old: SceneState | null,
): SceneState {
  const layout = layoutNodes(nodes, edges);
  const bodies = new Map<string, Body>();
  for (const node of nodes) {
    const { color, lift, focus, hit } = old?.bodies.get(node.id) ?? {};
    bodies.set(node.id, {
      node,
      place: layout.nodes.get(node.id)!,
      parts: partsFor(node.kind),
      color: color ?? palette.status.idle,
      lift: lift ?? 0,
      speed: 0,
      focus: focus ?? 0,
      hit: hit ?? false,
    });
  }
  const wires = edges.flatMap((edge, i) => {
    const [to, from] = [bodies.get(edge.to), bodies.get(edge.from)];
    if (!to || !from || to === from) return [];
    const lift = wireLift(to.place.at, from.place.at);
    return [{ to, from, lift, bend: ((i % 3) - 1) * 0.1, alpha: 0.85, seed: (i * 0.618) % 1 }];
  });
  const behind = gateLayer(nodes);
  const plate = layout.plates.findIndex((p) => p.layer === behind);
  return {
    layout,
    bodies,
    wires,
    palette,
    blast: old?.blast ?? planBlast(nodes, edges, null),
    clock: old?.clock ?? -1,
    // Inside the app the scene is a tool, so it assembles in a fraction of the time.
    intro: old?.intro ?? (mode === 'hero' ? 0 : INTRO_TIME * 0.45),
    now: old?.now ?? 0,
    ambientUntil: 0,
    gate:
      plate > 0
        ? { plate, angle: old?.gate?.angle ?? 0, color: old?.gate?.color ?? palette.gate.idle }
        : null,
  };
}

/** Recomputes the blast. `restart` plays it from the top, otherwise only what differs moves. */
export function plan(
  s: SceneState,
  { nodes, edges, origin, mode }: SceneInput,
  restart: boolean,
): void {
  const before = s.blast.gate;
  s.blast = planBlast(nodes, edges, origin, mode === 'panel');
  if (restart) {
    // The story waits until the stage is built.
    s.clock = s.blast.hops.size ? Math.min(0, s.intro - INTRO_TIME * 0.72) - 0.001 : -1;
    for (const b of s.bodies.values()) b.hit = false;
  } else if (before !== s.blast.gate && s.clock > s.blast.gateAt) {
    // Same change, new evidence: only the crossing plays again.
    s.clock = s.blast.gateAt - 0.1;
  }
}

export function shownNow({ blast, clock }: SceneState, id: string): ShownStatus {
  const arrival = blast.arrival.get(id);
  if (arrival !== undefined && clock < arrival) return 'idle';
  return blast.shown.get(id) ?? 'idle';
}

export const gateNow = ({ blast, clock }: SceneState): GateState =>
  blast.hops.size && clock < blast.gateAt ? 'idle' : blast.gate;

/** Which labels win when there is not room for all of them. */
export function rankOf(
  s: SceneState,
  { selected, origin }: SceneInput,
  hovered: string | null,
  id: string,
): number {
  if (id === hovered) return 9;
  if (id === selected || id === origin) return 8;
  return LABEL_RANK[shownNow(s, id)];
}

/** Moves everything on by `dt` seconds. Returns whether anything is still in motion. */
export function advance(
  s: SceneState,
  { origin, selected }: SceneInput,
  hovered: string | null,
  dt: number,
  still: boolean,
): boolean {
  const active = s.blast.hops.size > 0;
  s.now += dt;
  s.intro = still ? DONE : s.intro + dt;
  if (active) s.clock = still ? DONE : s.clock + dt;

  let busy = s.intro < INTRO_TIME || (active && s.clock < s.blast.end + 1.3);
  const k = approach(9, dt);
  const ease = (from: number, to: number, rate = k) => {
    if (Math.abs(to - from) < 0.002) return to;
    busy = true;
    return lerp(from, to, rate);
  };
  const tint = (from: Vec3, to: Vec3): Vec3 => {
    if (from.every((v, i) => Math.abs(v - to[i]!) < 0.002)) return to;
    busy = true;
    return mix(from, to, k);
  };

  for (const b of s.bodies.values()) {
    const { id } = b.node;
    const status = shownNow(s, id);
    const arrival = s.blast.arrival.get(id);
    if (arrival !== undefined && !b.hit && s.clock >= arrival) {
      b.hit = true;
      b.speed += 2.1;
    }
    const near = id === hovered;
    const source = id === origin && b.hit;
    const marked = id === selected || source || status === 'failed';
    const color = s.palette.status[status];
    // Parts the change never reaches step back instead of competing with those it does.
    const aside = active && arrival === undefined && !near;
    b.color = tint(b.color, aside ? mix(color, s.palette.bg, 0.45) : color);
    b.focus = ease(b.focus, marked ? 1 : near ? 0.7 : 0);
    const rest = source ? 0.3 : status === 'failed' ? 0.1 : near ? 0.07 : 0;
    if (still) {
      b.lift = rest;
      b.speed = 0;
    } else if (Math.abs(rest - b.lift) + Math.abs(b.speed) > 0.002) {
      busy = true;
      b.speed += ((rest - b.lift) * 130 - b.speed * 13) * dt;
      b.lift = Math.max(-0.02, b.lift + b.speed * dt);
    }
  }
  const reached = (b: Body) => s.blast.hops.has(b.node.id);
  for (const w of s.wires) {
    w.alpha = ease(w.alpha, !active || (reached(w.to) && reached(w.from)) ? 0.85 : 0.22);
  }
  if (s.gate) {
    const gate = gateNow(s);
    s.gate.angle = ease(s.gate.angle, GATE_ANGLE[gate], approach(4.2, dt));
    s.gate.color = tint(s.gate.color, s.palette.gate[gate]);
  }
  return busy;
}
