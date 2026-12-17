/**
 * What each kind of node looks like: one to three beveled prisms, so a collection reads as a
 * stack of discs and a check as a coin standing on edge. Colour is reserved for status, which
 * is why shape alone has to carry the kind.
 */
import { quatMul, tipQuat, yawQuat, type Quat, type Vec3 } from './math';

export interface Part {
  /** Number of corners of the outline: 4 = box or disc, 6 = hexagon, 3 = wedge. */
  sides: 3 | 4 | 6;
  /** Centre relative to the node's foot. */
  at: Vec3;
  /** Half extents. */
  half: Vec3;
  /** Corner radius of the outline (equal to the half extent gives a circle). */
  round: number;
  bevel: number;
  turn?: Quat;
}

const part = (
  sides: Part['sides'],
  y: number,
  half: Vec3,
  round: number,
  bevel = 0.025,
  turn?: Quat,
): Part => ({ sides, at: [0, y, 0], half, round, bevel, turn });

const disc = (y: number, r: number, h: number, bevel = 0.022) => part(4, y, [r, h, r], r, bevel);

/** Faces the default camera, so the coin shows its face rather than its rim. */
const STANDING = quatMul(yawQuat(-0.42), tipQuat(Math.PI / 2));

const SHAPES: Record<string, Part[]> = {
  block: [part(4, 0.17, [0.2, 0.17, 0.2], 0.06, 0.035)],
  sheets: [part(4, 0.05, [0.23, 0.05, 0.19], 0.05), part(4, 0.17, [0.23, 0.05, 0.19], 0.05)],
  port: [disc(0.06, 0.22, 0.06), disc(0.17, 0.12, 0.06)],
  contract: [part(6, 0.12, [0.24, 0.12, 0.24], 0.05, 0.035)],
  stack: [disc(0.055, 0.22, 0.055), disc(0.185, 0.22, 0.055), disc(0.315, 0.22, 0.055)],
  wedge: [part(3, 0.1, [0.26, 0.1, 0.26], 0.06, 0.03)],
  peg: [part(6, 0.07, [0.16, 0.07, 0.16], 0.04, 0.025)],
  coin: [
    part(4, 0.035, [0.17, 0.035, 0.1], 0.035, 0.015),
    part(4, 0.27, [0.21, 0.045, 0.21], 0.21, 0.02, STANDING),
    part(4, 0.27, [0.145, 0.062, 0.145], 0.145, 0.015, STANDING),
  ],
  tower: [
    part(4, 0.13, [0.27, 0.13, 0.27], 0.07, 0.03),
    part(4, 0.4, [0.21, 0.12, 0.21], 0.06, 0.03),
    part(4, 0.63, [0.15, 0.09, 0.15], 0.05, 0.03),
  ],
};

/** Accepts the engine's node kinds plus the everyday words a caller is likely to use. */
const KINDS: Record<string, string> = {
  module: 'sheets',
  file: 'sheets',
  service: 'sheets',
  page: 'block',
  component: 'block',
  repository: 'block',
  endpoint: 'port',
  route: 'port',
  contract: 'contract',
  type: 'contract',
  schema: 'contract',
  collection: 'stack',
  database: 'stack',
  migration: 'wedge',
  envVar: 'peg',
  secret: 'peg',
  testSuite: 'coin',
  check: 'coin',
  test: 'coin',
  gate: 'coin',
  environment: 'tower',
  production: 'tower',
  release: 'tower',
};

export const partsFor = (kind: string): Part[] => SHAPES[KINDS[kind] ?? 'block']!;

/** Top of the solid, where arcs and labels attach. */
export const heightOf = (parts: Part[]): number =>
  Math.max(...parts.map((p) => p.at[1] + (p.turn ? p.half[0] : p.half[1])));

export const radiusOf = (parts: Part[]): number =>
  Math.max(...parts.map((p) => Math.max(p.half[0], p.turn ? 0 : p.half[2])));
