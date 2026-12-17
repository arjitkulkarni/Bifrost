/**
 * Turns scene state into instances for one frame. Structure (plates, spans, gate) depends on the
 * intro clock only; solids and arcs also follow the blast clock.
 */
import { drawbridge, plate, solid, span, wire, type TubeOptions } from './bridge';
import {
  add,
  clamp,
  easeInOut,
  easeOut,
  easeOutBack,
  length,
  lerp,
  onYaw,
  quatMul,
  rotate,
  spanPoint,
  sub,
  yawQuat,
  type Vec3,
} from './math';
import type { Blast } from './graph';
import type { PlacedNode, Plate, SceneLayout } from './layout';
import type { DrawList } from './renderer';
import type { Part } from './shapes';
import type { Palette } from './theme';
import type { SceneEdge, SceneNode } from './types';

/** Upper left, slightly in front: lit tops, shaded right sides, shadows falling away. */
export const LIGHT: Vec3 = [-0.37, 0.89, 0.27];
const SLOPE: [number, number] = [-LIGHT[0] / LIGHT[1], -LIGHT[2] / LIGHT[1]];

export interface Body {
  node: SceneNode;
  place: PlacedNode;
  parts: Part[];
  color: Vec3;
  lift: number;
  speed: number;
  /** 0..1 emphasis ring for hover, selection and the origin. */
  focus: number;
  /** Whether the wave has reached this body. */
  hit: boolean;
}

export interface Wire {
  to: Body;
  from: Body;
  lift: number;
  bend: number;
  alpha: number;
  /** Phase offset, so ambient pulses do not march in step. */
  seed: number;
}

export interface SceneState {
  layout: SceneLayout;
  bodies: Map<string, Body>;
  wires: Wire[];
  blast: Blast;
  /** Seconds since the blast started; negative while waiting. Very large = the end result. */
  clock: number;
  /** Seconds since the scene appeared. */
  intro: number;
  /** Running time for ambient pulses, and the moment after which no new one starts. */
  now: number;
  ambientUntil: number;
  /** `plate` is the index of the plate behind the gate. */
  gate: { plate: number; angle: number; color: Vec3 } | null;
  palette: Palette;
}

export const INTRO_TIME = 2.5;
const PULSE_TIME = 4.2;
/** Ambient pulses rest for part of every cycle, so only a few are in flight at once. */
const PULSE_TRAVEL = 0.5;

export const settleTime = (ambientUntil: number) => ambientUntil + PULSE_TIME;

const stage = (t: number, start: number, duration: number) => clamp((t - start) / duration);
const plateIn = (t: number, i: number) => easeOut(stage(t, 0.12 * i, 1));
/** How far a plate still has to rise; everything standing on it moves along. */
export const plateDrop = (t: number, i: number) => (plateIn(t, i) - 1) * 1.1;

const ends = (a: Plate, b: Plate, dropA: number, dropB: number): [Vec3, Vec3] => [
  onYaw(a.at, a.yaw, a.hx - 0.03, dropA - 0.055, 0),
  onYaw(b.at, b.yaw, -b.hx + 0.03, dropB - 0.055, 0),
];

function standing(list: DrawList, s: SceneState, body: Body) {
  const { place, parts, color, node } = body;
  const p = s.palette;
  const show = easeOutBack(stage(s.intro, 0.55 + 0.13 * place.plate, 0.6));
  if (show <= 0.02) return;
  const foot = add(place.at, [0, plateDrop(s.intro, place.plate), 0]);
  const since = body.hit ? s.clock - (s.blast.arrival.get(node.id) ?? 0) : -1;
  const spin = body.hit ? easeOut(since / 1.1) * Math.PI * 2 : 0;
  const turn = yawQuat(place.yaw + spin);

  // Cast shadow: the footprint swept along the light, in the plate's own axes.
  const [c, n] = [Math.cos(place.yaw), Math.sin(place.yaw)];
  const throwBy = place.height * 0.9;
  const cast = [(SLOPE[0] * c - SLOPE[1] * n) * throwBy, (SLOPE[0] * n + SLOPE[1] * c) * throwBy];
  const r = place.radius * 0.86 * show;
  const { lift } = body;
  const dark = (p.dark ? 0.62 : 0.34) * clamp(1 - lift) * show;
  list.decals.push(
    foot[0] + SLOPE[0] * lift,
    foot[1] + 0.004,
    foot[2] + SLOPE[1] * lift,
    place.yaw,
  );
  list.decals.push(r, r, r * 0.6, 0.07 + lift * 0.22, ...p.shadow, dark, cast[0]!, cast[1]!, 0, 0);

  const ring = (radius: number, alpha: number, width: number) => {
    list.decals.push(foot[0], foot[1] + 0.006, foot[2], place.yaw, radius, radius, radius, 0.02);
    list.decals.push(...color, alpha, 0, 0, width, 0);
  };
  if (body.focus > 0.01) ring(place.radius + 0.04 + 0.06 * body.focus, body.focus, 0.013);
  if (since >= 0 && since < 1) {
    ring(place.radius + 0.1 + easeOut(since) * 0.3, (1 - since) ** 1.5 * 0.8, 0.009);
  }

  const scaled = (v: Vec3): Vec3 => [v[0] * show, v[1] * show, v[2] * show];
  for (const part of parts) {
    const mesh = part.sides === 4 ? 'box' : part.sides === 6 ? 'hex' : 'wedge';
    const at = add(foot, rotate(turn, scaled(part.at)));
    at[1] += lift;
    const facing = part.turn ? quatMul(turn, part.turn) : turn;
    solid(list, mesh, at, facing, scaled(part.half), part.round * show, part.bevel * show, color);
  }
}

/** Where arcs and labels attach. */
export const topOf = (b: Body, intro: number): Vec3 =>
  add(b.place.at, [0, plateDrop(intro, b.place.plate) + b.place.height + b.lift, 0]);

function dependency(list: DrawList, s: SceneState, w: Wire) {
  const grow = easeInOut(stage(s.intro, 1.15 + 0.1 * w.to.place.plate, 0.9));
  if (grow <= 0) return;
  const { palette: p, blast } = s;
  const options: TubeOptions = { lift: w.lift, bend: w.bend, until: grow, alpha: w.alpha };

  const start = blast.arrival.get(w.to.node.id);
  const end = blast.arrival.get(w.from.node.id);
  const involved = start !== undefined && end !== undefined;
  if (involved && s.clock > start) {
    // A shut gate stops the signal half way, whatever the dependency says.
    const held = end === Infinity;
    const from = held ? blast.gateAt : start;
    const travel = !held && end > start ? end - start : 0.6;
    const t = easeInOut((s.clock - from) / travel) * (held ? 0.47 : 1);
    if (held && s.clock > from) options.dashes = 13;
    options.lit = {
      upTo: t * 1.016,
      from: p.status[blast.shown.get(w.to.node.id) ?? 'affected'],
      to: held ? p.gate[blast.gate] : p.status[blast.shown.get(w.from.node.id) ?? 'affected'],
    };
    if (t > 0 && s.clock < from + travel) options.pulse = t;
  }
  // Between blasts, a quiet pulse now and then shows which way impact would travel.
  const free = options.lit ? options.lit.upTo > 1 : !blast.hops.size;
  if (free && grow === 1 && options.pulse === undefined) {
    const phase = (s.now / PULSE_TIME + w.seed) % 1;
    const began = s.now - phase * PULSE_TIME;
    if (phase < PULSE_TRAVEL && began > 0 && began < s.ambientUntil) {
      options.pulse = (phase / PULSE_TRAVEL) * 1.3;
    }
  }
  const [a, b] = [topOf(w.to, s.intro), topOf(w.from, s.intro)];
  wire(list, a, b, 0.013, p.arc, options);
  const { pulse = -1 } = options;
  if (pulse > 0.01 && pulse < 0.99) {
    // The head of the pulse is a bead; the tube shader draws the tail behind it.
    const bead: Vec3 = [0.045, 0.045, 0.045];
    const at = spanPoint(a, b, w.lift, pulse, w.bend);
    solid(list, 'box', at, yawQuat(0), bead, 0.045, 0.045, p.hot, 1, p.hot, 0.8);
  }
}

export function compose(list: DrawList, s: SceneState, eye: Vec3): void {
  for (const l of Object.values(list)) l.size = 0;
  const { plates } = s.layout;
  const p = s.palette;

  // Far to near, because plates are see-through and blend over each other.
  const order = plates
    .map((at, i) => ({ at, i, far: length(sub(at.at, eye)) }))
    .sort((a, b) => b.far - a.far);
  for (const { at, i } of order) plate(list, at, plateDrop(s.intro, i), plateIn(s.intro, i), p);

  for (let i = 0; i + 1 < plates.length; i++) {
    const grow = stage(s.intro, 0.4 + 0.13 * i, 0.9);
    if (grow <= 0) continue;
    const drop = [plateDrop(s.intro, i), plateDrop(s.intro, i + 1)] as const;
    const [a, b] = ends(plates[i]!, plates[i + 1]!, ...drop);
    if (s.gate?.plate === i + 1) drawbridge(list, a, b, grow, s.gate, p);
    else span(list, a, b, grow, p);
  }
  for (const body of s.bodies.values()) standing(list, s, body);
  for (const w of s.wires) dependency(list, s, w);
}

/** Resting height of an arc: long hops clear the spans, neighbours stay low. */
export const wireLift = (a: Vec3, b: Vec3) =>
  lerp(0.3, 1.25, clamp(Math.hypot(a[0] - b[0], a[2] - b[2]) / 7));

/** Points the camera has to keep in view: plates, solids with room for labels, and arc peaks. */
export function extents(layout: SceneLayout, edges: readonly SceneEdge[]): Vec3[] {
  const corners = layout.plates.flatMap(({ at, yaw, hx, hz }) =>
    [-hx, hx].flatMap((x) => [-hz, hz].map((z) => onYaw(at, yaw, x, -0.1, z))),
  );
  const tops = [...layout.nodes.values()].map((n) => add(n.at, [0, n.height + 0.5, 0]));
  const peaks = edges.flatMap(({ from, to }) => {
    const [a, b] = [layout.nodes.get(to), layout.nodes.get(from)];
    if (!a || !b) return [];
    return [spanPoint(a.at, b.at, wireLift(a.at, b.at) + Math.max(a.height, b.height), 0.5)];
  });
  return [...corners, ...tops, ...peaks];
}
