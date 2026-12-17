/**
 * Turns a flat graph into a bridge: one plate per layer, set along a gentle arch that also
 * sweeps round in plan. The near end runs into the picture and the far end turns side-on, so the
 * crossing into production is the part the viewer sees best.
 * Deterministic: the same graph always gives the same picture.
 */
import { gateLayer } from './graph';
import { clamp, onYaw, type Vec3 } from './math';
import { heightOf, partsFor, radiusOf } from './shapes';
import type { SceneEdge, SceneNode } from './types';

export interface Plate {
  layer: number;
  /** Centre of the top surface. */
  at: Vec3;
  yaw: number;
  /** Half extents along and across the bridge. */
  hx: number;
  hz: number;
}

export interface PlacedNode {
  plate: number;
  /** Foot of the solid, on the plate's surface. */
  at: Vec3;
  yaw: number;
  height: number;
  radius: number;
}

export interface SceneLayout {
  plates: Plate[];
  nodes: Map<string, PlacedNode>;
  /** Half the length of the bridge, used to scale ground and depth fade. */
  reach: number;
}

const ALONG = 1;
const ACROSS = 0.95;
const STEP = 0.8;
const GAP = 1.5;
/** The drawbridge needs room for two leaves that can be told apart from far away. */
const GATE_GAP = 2.1;
/** Strip at the front of a plate kept free for its caption. */
const CAPTION = 0.3;
const FLOOR_CLEARANCE = 1.25;

/** Orders each layer by the mean position of its neighbours, which removes most arc crossings. */
function orderLayers(layers: SceneNode[][], edges: readonly SceneEdge[]): void {
  const place = new Map<string, number>();
  const remember = (nodes: SceneNode[]) =>
    nodes.forEach((n, i) => place.set(n.id, (i + 0.5) / nodes.length));
  layers.forEach(remember);

  const neighbours = new Map<string, string[]>();
  for (const { from, to } of edges) {
    neighbours.set(from, [...(neighbours.get(from) ?? []), to]);
    neighbours.set(to, [...(neighbours.get(to) ?? []), from]);
  }
  const pull = (id: string) => {
    const near = (neighbours.get(id) ?? []).flatMap((n) => place.get(n) ?? []);
    return near.length ? near.reduce((a, b) => a + b, 0) / near.length : place.get(id)!;
  };
  for (let sweep = 0; sweep < 3; sweep++) {
    for (const nodes of sweep % 2 ? [...layers].reverse() : layers) {
      const wanted = new Map(nodes.map((n) => [n.id, pull(n.id)]));
      nodes.sort((a, b) => wanted.get(a.id)! - wanted.get(b.id)!);
      remember(nodes);
    }
  }
}

export function layoutNodes(
  nodes: readonly SceneNode[],
  edges: readonly SceneEdge[] = [],
): SceneLayout {
  const byLayer = new Map<number, SceneNode[]>();
  for (const n of nodes) byLayer.set(n.layer, [...(byLayer.get(n.layer) ?? []), n]);
  const keys = [...byLayer.keys()].sort((a, b) => a - b);
  const layers = keys.map((k) => byLayer.get(k)!);
  orderLayers(layers, edges);

  const grids = layers.map(({ length: n }) => {
    const cols = n <= 3 ? 1 : n <= 8 ? 2 : Math.ceil(Math.sqrt(n / 1.6));
    const rows = Math.ceil(n / cols);
    const hx = (cols - 1) * 0.5 * ALONG + (n > 1 ? 0.88 : 0.72);
    return { cols, rows, hx, hz: (rows - 1) * 0.5 * ACROSS + 0.55 + CAPTION / 2 };
  });

  const behindGate = keys.indexOf(gateLayer(nodes) ?? NaN);
  const gapBefore = (i: number) => (i === 0 ? 0 : i === behindGate ? GATE_GAP : GAP);
  const total = grids.reduce((sum, g, i) => sum + g.hx * 2 + gapBefore(i), 0);
  const reach = Math.max(total / 2, 1);
  const bend = reach * 2.9;
  const rise = clamp(reach * 0.16, 0, 1.1);

  const placed = new Map<string, PlacedNode>();
  let cursor = -total / 2;
  const plates = grids.map(({ cols, rows, hx, hz }, i): Plate => {
    const s = cursor + gapBefore(i) + hx;
    cursor = s + hx;
    const yaw = -s / bend;
    const at: Vec3 = [
      -bend * Math.sin(yaw),
      FLOOR_CLEARANCE + rise * (1 - (s / reach) ** 2),
      bend * (1 - Math.cos(yaw)),
    ];
    layers[i]!.forEach((n, k) => {
      const row = Math.floor(k / cols);
      const inRow = Math.min(cols, layers[i]!.length - row * cols);
      // A single file would hide behind its first solid from the default camera. Stepping each
      // one along the bridge keeps all of them, and their labels, in view.
      const step = cols === 1 && rows > 1 ? (row / (rows - 1) - 0.5) * STEP : 0;
      const x = ((k % cols) - (inRow - 1) / 2) * ALONG + step;
      const z = (row - (rows - 1) / 2) * ACROSS - CAPTION / 2;
      const parts = partsFor(n.kind);
      placed.set(n.id, {
        plate: i,
        at: onYaw(at, yaw, x, 0, z),
        yaw,
        height: heightOf(parts),
        radius: radiusOf(parts),
      });
    });
    return { layer: keys[i]!, at, yaw, hx, hz };
  });
  return { plates, nodes: placed, reach };
}
