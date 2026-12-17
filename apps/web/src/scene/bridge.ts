/**
 * The built structure: plates, bowstring spans and the drawbridge into production. Everything is
 * made of two primitives, a rounded solid and a tube, written straight into instance lists.
 */
import {
  add,
  easeInOut,
  easeOut,
  easeOutBack,
  clamp,
  length,
  pitchQuat,
  quatMul,
  onYaw,
  rotate,
  spanPoint,
  sub,
  yawQuat,
  type Quat,
  type Vec3,
} from './math';
import type { Plate } from './layout';
import type { DrawList } from './renderer';
import type { Palette } from './theme';

export function solid(
  list: DrawList,
  mesh: 'box' | 'hex' | 'wedge' | 'plates',
  at: Vec3,
  turn: Quat,
  half: Vec3,
  round: number,
  bevel: number,
  color: Vec3,
  alpha = 1,
  edge: Vec3 = color,
  /** 0 = lit by the scene, 1 = gives off its own colour. */
  glow = 0,
) {
  list[mesh].push(...at, round, ...turn, ...half, bevel, ...color, alpha, ...edge, glow);
}

export interface TubeOptions {
  lift?: number;
  bend?: number;
  /** Draw only up to this point along the curve. */
  until?: number;
  alpha?: number;
  /** Coloured from the start up to `upTo`, blending from one status colour to the next. */
  lit?: { upTo: number; from: Vec3; to: Vec3 };
  /** Position of the travelling light, 0..1; its tail trails behind. */
  pulse?: number;
  /** Number of dashes over the unlit part. */
  dashes?: number;
}

export function wire(
  list: DrawList,
  a: Vec3,
  b: Vec3,
  radius: number,
  color: Vec3,
  { lift = 0, bend = 0, until = 1, alpha = 1, lit, pulse = -1, dashes = 0 }: TubeOptions = {},
) {
  list.tubes.push(...a, radius, ...b, lift, ...color, alpha);
  list.tubes.push(...(lit?.from ?? color), lit?.upTo ?? 0, ...(lit?.to ?? color), pulse);
  list.tubes.push(bend, until, dashes, lit ? 0.7 : 0);
}

export function plate(list: DrawList, p: Plate, drop: number, show: number, colors: Palette) {
  if (show <= 0) return;
  const at = add(p.at, [0, drop - 0.055, 0]);
  const half: Vec3 = [p.hx, 0.055, p.hz];
  solid(
    list,
    'plates',
    at,
    yawQuat(p.yaw),
    half,
    0.2,
    0.03,
    colors.plate,
    0.62 * show,
    colors.edge,
  );
}

const DECK = 0.3;
const PLANK = 0.17;
const stage = (t: number, start: number, duration: number) => clamp((t - start) / duration);

const heading = (a: Vec3, b: Vec3) => {
  const d = sub(b, a);
  return { yaw: Math.atan2(-d[2], d[0]), pitch: Math.atan2(d[1], Math.hypot(d[0], d[2])) };
};

/** A bowstring span: planked deck hanging from two slim arches. */
export function span(list: DrawList, a: Vec3, b: Vec3, grow: number, p: Palette) {
  const { yaw } = heading(a, b);
  const reach = length(sub(b, a));
  const planks = Math.max(5, Math.round(reach / PLANK));
  for (let i = 0; i < planks; i++) {
    const t = (i + 0.5) / planks;
    const show = easeOutBack(stage(grow, t * 0.7, 0.3));
    if (show <= 0) continue;
    const slope = heading(spanPoint(a, b, 0.12, t - 0.02), spanPoint(a, b, 0.12, t + 0.02)).pitch;
    const turn = quatMul(yawQuat(yaw), pitchQuat(slope));
    const half: Vec3 = [(reach / planks) * 0.455, 0.022, DECK * show];
    solid(list, 'box', spanPoint(a, b, 0.12, t), turn, half, 0.022, 0.012, p.deck);
  }
  for (const side of [-1, 1]) {
    const z = side * (DECK + 0.07);
    const [l, r] = [onYaw(a, yaw, 0, 0, z), onYaw(b, yaw, 0, 0, z)];
    wire(list, l, r, 0.02, p.structure, { lift: 0.62, until: easeInOut(grow) });
    for (let k = 1; k < 6; k++) {
      const t = k / 6;
      const up = easeOut(stage(grow, t * 0.8, 0.3));
      if (!up) continue;
      const foot = spanPoint(l, r, 0.12, t);
      wire(list, foot, add(foot, [0, 2 * t * (1 - t) * up, 0]), 0.007, p.structure);
    }
  }
}

/** The crossing into production: a double-leaf drawbridge. Raised leaves mean no way across. */
export function drawbridge(
  list: DrawList,
  a: Vec3,
  b: Vec3,
  grow: number,
  gate: { angle: number; color: Vec3 },
  p: Palette,
) {
  const { yaw, pitch } = heading(a, b);
  const flat = yawQuat(yaw);
  const arm = length(sub(b, a)) / 2 - 0.012;
  const planks = Math.max(3, Math.round(arm / PLANK));
  const open = gate.angle + (1 - easeOut(grow)) * 1.2;
  const signal = (at: Vec3, turn: Quat, half: Vec3, round: number, bevel: number) =>
    solid(list, 'box', at, turn, half, round, bevel, gate.color, 1, gate.color, 0.75);

  for (const dir of [1, -1]) {
    const hinge = dir > 0 ? a : b;
    const turn = quatMul(flat, pitchQuat(pitch + open * dir));
    const along = (d: number, y: number, z: number) => add(hinge, rotate(turn, [d * dir, y, z]));
    const half: Vec3 = [(arm / planks) * 0.455, 0.022, DECK];
    for (let i = 0; i < planks; i++) {
      solid(list, 'box', along((arm * (i + 0.5)) / planks, 0, 0), turn, half, 0.022, 0.012, p.deck);
    }
    // The lip of each leaf carries the verdict colour; closed, the two meet as one line.
    signal(along(arm - 0.02, 0.004, 0), turn, [0.024, 0.034, DECK + 0.05], 0.024, 0.012);
    for (const side of [-1, 1]) {
      const z = side * (DECK + 0.055);
      const rail: Vec3 = [arm / 2, 0.022, 0.016];
      solid(list, 'box', along(arm / 2, 0.01, z), turn, rail, 0.016, 0.01, p.structure);
      const post = onYaw(hinge, yaw, -0.07 * dir, 0.3 * grow, z);
      solid(list, 'box', post, flat, [0.028, 0.36 * grow, 0.028], 0.02, 0.01, p.structure);
      const lamp = add(post, [0, 0.4 * grow, 0]);
      signal(lamp, flat, [0.05, 0.05, 0.05], 0.05, 0.05);
      wire(list, lamp, along(arm * 0.86, 0.02, z), 0.007, p.structure);
    }
  }
}
