/**
 * The same bridge as a drawing, for browsers without WebGL2. It reuses the scene's layout,
 * camera and blast result, so the picture and its meaning match; it just does not move.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { extents, wireLift } from './compose';
import { framing, poseOf } from './camera';
import { GATE_LABEL, type Blast } from './graph';
import { placeLabels, type LabelBox } from './labels';
import { layoutNodes, type Plate } from './layout';
import { add, onYaw, project, rotate, spanPoint, yawQuat, quatMul, type Vec3 } from './math';
import { statusWord } from './SceneLabels';
import { partsFor, type Part } from './shapes';
import type { GateState, SceneEdge, SceneNode, ShownStatus } from './types';

type Point = readonly [number, number];

/** Convex outline of projected points: the silhouette of an extruded solid. */
export function hull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: Point, a: Point, b: Point) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (out.length > 1 && turn(out.at(-2)!, out.at(-1)!, p) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

const path = (points: readonly Point[], close = true) =>
  `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}${close ? 'Z' : ''}`;

/** Rounded outline of a part or plate in its own x/z axes. */
function outline(sides: number, hx: number, hz: number, round: number): Point[] {
  const start = sides === 4 ? 45 : 90;
  const reach = sides === 4 ? Math.SQRT2 : 1;
  return Array.from({ length: sides * 5 }, (_, i) => {
    const mid = ((start + (Math.floor(i / 5) / sides) * 360) * Math.PI) / 180;
    const a = mid + (((i % 5) / 4 - 0.5) * 2 * Math.PI) / sides;
    return [
      Math.cos(mid) * reach * (hx - round) + Math.cos(a) * round,
      Math.sin(mid) * reach * (hz - round) + Math.sin(a) * round,
    ] as const;
  });
}

const FILL: Record<ShownStatus, string> = {
  idle: 'color-mix(in srgb, var(--bf-ink-muted) 20%, var(--bf-bg-4))',
  unknown: 'var(--bf-ink-muted)',
  affected: 'var(--bf-accent-2)',
  changed: 'var(--bf-accent)',
  passed: 'var(--bf-success-strong)',
  warning: 'var(--bf-warning)',
  failed: 'var(--bf-danger)',
};
const IDLE_LINE = 'color-mix(in srgb, var(--bf-ink-muted) 38%, var(--bf-bg))';
/** Text needs the darker, AA-contrast variants of the same hues. */
const WORD_FILL: Record<ShownStatus, string> = {
  idle: 'var(--bf-ink-muted)',
  unknown: 'var(--bf-ink-muted)',
  affected: 'var(--bf-accent-fg)',
  changed: 'var(--bf-accent-fg)',
  passed: 'var(--bf-success-fg)',
  warning: 'var(--bf-warning-fg)',
  failed: 'var(--bf-danger-fg)',
};
const GATE_FILL: Record<GateState, string> = {
  idle: FILL.idle,
  ready: FILL.passed,
  warning: FILL.warning,
  incomplete: FILL.unknown,
  blocked: FILL.failed,
};
const GATE_WORD: Record<GateState, string> = {
  idle: WORD_FILL.idle,
  ready: WORD_FILL.passed,
  warning: WORD_FILL.warning,
  incomplete: WORD_FILL.unknown,
  blocked: WORD_FILL.failed,
};
const GATE_ID = '#gate';
const LEAF_ANGLE: Partial<Record<GateState, number>> = { blocked: 1.02, incomplete: 0.42 };

interface StaticSceneProps {
  nodes: readonly SceneNode[];
  edges: readonly SceneEdge[];
  blast: Blast;
  layers?: readonly string[];
  onSelect?: (id: string | null) => void;
}

export default function StaticScene({ nodes, edges, blast, layers, onSelect }: StaticSceneProps) {
  const svg = useRef<SVGSVGElement>(null);
  const [[w, h], setSize] = useState<Point>([960, 540]);
  useEffect(() => {
    const el = svg.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth && el.clientHeight) setSize([el.clientWidth, el.clientHeight]);
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const layout = useMemo(() => layoutNodes(nodes, edges), [nodes, edges]);
  const pose = useMemo(() => {
    const fill = { x: w < 520 ? 0.94 : 0.9, y: 0.9 };
    return poseOf(framing(extents(layout, edges), w / h, fill), w, h);
  }, [layout, edges, w, h]);

  const at = (p: Vec3): Point => {
    const [x, y] = project(pose.vp, p, w, h);
    return [x, y];
  };
  const line = (a: Vec3, b: Vec3, lift: number) =>
    path(
      Array.from({ length: 25 }, (_, i) => at(spanPoint(a, b, lift, i / 24))),
      false,
    );

  const slab = (p: Plate, y: number) =>
    outline(4, p.hx, p.hz, 0.2).map(([x, z]) => at(onYaw(p.at, p.yaw, x, y, z)));
  const solid = (foot: Vec3, yaw: number, part: Part) => {
    const turn = part.turn ? quatMul(yawQuat(yaw), part.turn) : yawQuat(yaw);
    const ring = (y: number) =>
      outline(part.sides, part.half[0], part.half[2], part.round).map(([x, z]) =>
        at(add(add(foot, part.at), rotate(turn, [x, y, z]))),
      );
    const [low, high] = [ring(-part.half[1]), ring(part.half[1])];
    return { body: path(hull([...low, ...high])), face: path(high) };
  };

  const behind = layout.plates.findIndex((p) => p.layer === Math.max(...nodes.map((n) => n.layer)));
  const boxes: LabelBox[] = nodes.map((n) => {
    const place = layout.nodes.get(n.id)!;
    const status = blast.shown.get(n.id) ?? 'idle';
    const [x, top] = at(add(place.at, [0, place.height, 0]));
    return {
      id: n.id,
      x,
      top: top - 4,
      middle: at(add(place.at, [0, place.height / 2, 0]))[1],
      r: place.radius * pose.scale,
      w: Math.max(n.label.length, statusWord(status).length) * 6.6 + 8,
      h: status === 'idle' ? 15 : 28,
      priority: status === 'idle' ? 1 : status === 'changed' ? 8 : status === 'failed' ? 7 : 4,
    };
  });
  if (blast.gate !== 'idle' && behind > 0) {
    const [a, b] = [layout.plates[behind - 1]!, layout.plates[behind]!];
    const over = spanPoint(a.at, b.at, 0.2 + 0.75 * Math.sin(LEAF_ANGLE[blast.gate] ?? 0), 0.5);
    const [x, top] = at(over);
    const size = { w: GATE_LABEL[blast.gate].length * 6.6 + 18, h: 23 };
    boxes.push({ id: GATE_ID, x, top, middle: top + 10, r: 18, ...size, priority: 10 });
  }
  const captions = layout.plates.map((p, i) => {
    const text = layers?.[i] ?? '';
    const [x, y] = at(onYaw(p.at, p.yaw, 0.16 - p.hx, 0, p.hz - 0.16));
    return { text, x: Math.min(x, w - text.length * 6.6 - 8), y };
  });
  const keepClear = captions.map(({ text, x, y }) => ({
    x,
    y: y - 11,
    w: text.length * 6.6,
    h: 14,
  }));
  const labels = placeLabels(boxes, w, h, w < 520 ? 6 : Infinity, keepClear);
  const verdict = labels.get(GATE_ID);
  const depth = (p: Vec3) => project(pose.vp, p, w, h)[2];
  const farFirst = [...nodes].sort(
    (a, b) => depth(layout.nodes.get(b.id)!.at) - depth(layout.nodes.get(a.id)!.at),
  );

  return (
    <svg
      ref={svg}
      viewBox={`0 0 ${w} ${h}`}
      className="h-full w-full"
      onClick={() => onSelect?.(null)}
    >
      {layout.plates.map((p) => (
        <path
          key={p.layer}
          d={path(slab(p, -p.at[1]))}
          transform="translate(14 -6)"
          className="fill-ink-muted opacity-10 dark:fill-black dark:opacity-60"
          style={{ filter: 'blur(14px)' }}
        />
      ))}
      {layout.plates.slice(1).map((next, i) => {
        const prev = layout.plates[i]!;
        const a = onYaw(prev.at, prev.yaw, prev.hx, -0.05, 0);
        const b = onYaw(next.at, next.yaw, -next.hx, -0.05, 0);
        const side = (p: Vec3, z: number) => onYaw(p, (prev.yaw + next.yaw) / 2, 0, 0, z);
        const ink = { fill: 'none', stroke: 'var(--bf-ink-muted)', strokeWidth: 1.5 };
        const gated = i + 1 === behind && blast.gate !== 'idle';
        const angle = gated ? (LEAF_ANGLE[blast.gate] ?? 0) : 0;
        const middle = spanPoint(a, b, 0, 0.5);
        const leaf = (from: Vec3, z: number): Vec3 => {
          const tip = add(from, add(middle, from, -1), Math.cos(angle));
          return side(add(tip, [0, Math.sin(angle) * 0.85, 0]), z);
        };
        return (
          <g key={next.layer} {...ink} strokeLinecap="round">
            {gated
              ? [a, b].map((from, k) => (
                  <path
                    key={k}
                    d={path(
                      [side(from, -0.3), leaf(from, -0.3), leaf(from, 0.3), side(from, 0.3)].map(
                        at,
                      ),
                    )}
                    fill="var(--bf-bg-4)"
                    stroke={GATE_FILL[blast.gate]}
                  />
                ))
              : [-0.36, 0.36].map((z) => (
                  <g key={z}>
                    <path d={line(side(a, z), side(b, z), 0.1)} strokeWidth="3" opacity="0.4" />
                    <path d={line(side(a, z), side(b, z), 0.6)} />
                  </g>
                ))}
          </g>
        );
      })}
      {layout.plates.map((p, i) => {
        const { text, x, y } = captions[i]!;
        return (
          <g key={p.layer} stroke="var(--bf-accent-border)">
            <path d={path(hull([...slab(p, 0), ...slab(p, -0.11)]))} fill="var(--bf-accent-tint)" />
            <path d={path(slab(p, 0))} fill="var(--bf-bg-1)" />
            {text && (
              <text x={x} y={y} fontSize="12" stroke="none" fill="var(--bf-ink-muted)">
                {text}
              </text>
            )}
          </g>
        );
      })}
      {farFirst.map((n) => {
        const place = layout.nodes.get(n.id)!;
        const fill = FILL[blast.shown.get(n.id) ?? 'idle'];
        return (
          <g
            key={n.id}
            className={onSelect && 'cursor-pointer'}
            onClick={(e) => {
              e.stopPropagation();
              onSelect?.(n.id);
            }}
          >
            {partsFor(n.kind).map((part, i) => {
              const { body, face } = solid(place.at, place.yaw, part);
              return (
                <g key={i} fill={fill}>
                  <path d={body} style={{ filter: 'brightness(0.84)' }} />
                  <path d={face} />
                </g>
              );
            })}
          </g>
        );
      })}
      {edges.map((e) => {
        const [a, b] = [layout.nodes.get(e.to), layout.nodes.get(e.from)];
        if (!a || !b) return null;
        const reached = blast.hops.has(e.to) && blast.hops.has(e.from);
        const held = reached && blast.arrival.get(e.from) === Infinity;
        return (
          <path
            key={`${e.from} ${e.to}`}
            d={line(add(a.at, [0, a.height, 0]), add(b.at, [0, b.height, 0]), wireLift(a.at, b.at))}
            fill="none"
            stroke={
              held
                ? GATE_FILL[blast.gate]
                : reached
                  ? FILL[blast.shown.get(e.from) ?? 'affected']
                  : IDLE_LINE
            }
            strokeWidth={reached ? 2 : 1}
            strokeDasharray={held ? '4 5' : undefined}
          />
        );
      })}
      {nodes.map((n, i) => {
        const spot = labels.get(n.id);
        if (!spot) return null;
        const status = blast.shown.get(n.id) ?? 'idle';
        const center = spot.x + boxes[i]!.w / 2;
        return (
          <text
            key={n.id}
            x={center}
            y={spot.y + 11}
            textAnchor="middle"
            fontSize="12"
            fontWeight="500"
            fill="var(--bf-ink)"
            stroke="var(--bf-bg)"
            strokeWidth="3"
            paintOrder="stroke"
          >
            {n.label}
            {status !== 'idle' && (
              <tspan x={center} dy="13" fontSize="11" fill={WORD_FILL[status]}>
                {statusWord(status)}
              </tspan>
            )}
          </text>
        );
      })}
      {verdict && blast.gate !== 'idle' && (
        <g transform={`translate(${verdict.x} ${verdict.y})`}>
          <rect
            width={GATE_LABEL[blast.gate].length * 6.6 + 18}
            height="23"
            rx="6"
            fill="var(--bf-bg-1)"
            stroke="var(--bf-border)"
          />
          <text x="9" y="15.5" fontSize="12" fontWeight="600" fill={GATE_WORD[blast.gate]}>
            {GATE_LABEL[blast.gate]}
          </text>
        </g>
      )}
    </svg>
  );
}
