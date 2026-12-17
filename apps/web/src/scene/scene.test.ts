/** Geometry of the picture: placement, camera framing, projection, labels and colour parsing. */
import { describe, expect, it } from 'vitest';
import { framing, poseOf } from './camera';
import { extents } from './compose';
import { prism, tube } from './geometry';
import { overlaps, placeLabels, type LabelBox } from './labels';
import { layoutNodes } from './layout';
import { add, length, project, rotate, spanPoint, sub, yawQuat, type Vec3 } from './math';
import { parseColor } from './theme';
import type { SceneNode } from './types';

const grid = (perLayer: number[], kind = 'module'): SceneNode[] =>
  perLayer.flatMap((count, layer) =>
    Array.from({ length: count }, (_, i) => ({ id: `${layer}.${i}`, label: 'n', layer, kind })),
  );

describe('layoutNodes', () => {
  it('builds one plate per used layer, in order, whatever the layer numbers are', () => {
    const nodes = [3, 10, 7].map((layer) => ({ id: `${layer}`, label: '', layer, kind: 'module' }));
    const { plates } = layoutNodes(nodes);
    expect(plates.map((p) => p.layer)).toEqual([3, 7, 10]);
    expect(plates[0]!.at[0]).toBeLessThan(plates[1]!.at[0]);
    expect(plates[1]!.at[0]).toBeLessThan(plates[2]!.at[0]);
  });

  it('keeps every solid on its plate and apart from its neighbours', () => {
    const nodes = grid([1, 2, 3, 5, 8, 13]);
    const { plates, nodes: placed } = layoutNodes(nodes);
    for (const n of nodes) {
      const { plate, at, yaw, radius } = placed.get(n.id)!;
      const p = plates[plate]!;
      const [x, , z] = rotate(yawQuat(-yaw), sub(at, p.at));
      expect(Math.abs(x) + radius).toBeLessThanOrEqual(p.hx);
      expect(Math.abs(z) + radius).toBeLessThanOrEqual(p.hz);
    }
    for (const a of nodes) {
      for (const b of nodes) {
        if (a.id === b.id) continue;
        const gap = length(sub(placed.get(a.id)!.at, placed.get(b.id)!.at));
        expect(gap).toBeGreaterThan(0.5);
      }
    }
  });

  it('is deterministic and puts connected nodes opposite each other', () => {
    const nodes = grid([2, 2]);
    const crossed = [
      { from: '0.0', to: '1.1' },
      { from: '0.1', to: '1.0' },
    ];
    const layout = layoutNodes(nodes, crossed);
    expect(layoutNodes(nodes, crossed)).toEqual(layout);
    const z = (id: string) => layout.nodes.get(id)!.at[2];
    expect(Math.sign(z('0.0') - z('0.1'))).toBe(Math.sign(z('1.1') - z('1.0')));
  });

  it('handles an empty graph', () => {
    expect(layoutNodes([]).plates).toEqual([]);
  });
});

describe('camera', () => {
  it.each([
    [1440, 620],
    [700, 600],
    [360, 420],
    [1300, 380],
  ])('keeps the whole bridge inside a %i x %i canvas', (w, h) => {
    const points = extents(layoutNodes(grid([3, 3, 2, 3, 1])), []);
    const pose = poseOf(framing(points, w / h, { x: 0.9, y: 0.9 }), w, h);
    const seen = points.map((p) => project(pose.vp, p, w, h));
    for (const [x, y, depth] of seen) {
      expect(depth).toBeGreaterThan(0);
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(w);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(h);
    }
    // And it is not needlessly small: one of the two axes is close to full.
    const span = (i: 0 | 1) =>
      Math.max(...seen.map((p) => p[i])) - Math.min(...seen.map((p) => p[i]));
    expect(Math.max(span(0) / w, span(1) / h)).toBeGreaterThan(0.75);
  });

  it('steps back when a phone-sized view is turned sideways', () => {
    const points = extents(layoutNodes(grid([3, 3, 2, 3, 1])), []);
    const home = framing(points, 360 / 420, { x: 0.9, y: 0.9 });
    const yaw = home.yaw + 0.75;
    const inside = (distance: number) => {
      const pose = poseOf({ ...home, yaw, distance }, 360, 420);
      return points.map((p) => project(pose.vp, p, 360, 420)).every(([x]) => x > 0 && x < 360);
    };
    expect(inside(home.distance)).toBe(false);
    expect(inside(home.fit(yaw, home.pitch))).toBe(true);
  });

  it('projects the orbit centre to the middle of the canvas', () => {
    const center: Vec3 = [1, 2, 3];
    const pose = poseOf({ yaw: -0.4, pitch: 0.5, center, distance: 20 }, 800, 400);
    const [x, y, depth] = project(pose.vp, center, 800, 400);
    expect(x).toBeCloseTo(400, 2);
    expect(y).toBeCloseTo(200, 2);
    expect(depth).toBeCloseTo(20, 3);
  });
});

describe('spanPoint', () => {
  it('starts and ends on its anchors and peaks in the middle', () => {
    const [a, b]: [Vec3, Vec3] = [
      [0, 0, 0],
      [4, 1, 2],
    ];
    expect(spanPoint(a, b, 1, 0)).toEqual(a);
    expect(spanPoint(a, b, 1, 1)).toEqual(b);
    expect(spanPoint(a, b, 1, 0.5)).toEqual(add([2, 0.5, 1], [0, 1, 0]));
  });
});

describe('meshes', () => {
  it.each([
    ['box', prism(4, 7)],
    ['wedge', prism(3, 5)],
    ['tube', tube(36, 7)],
  ])('%s only indexes vertices that exist', (_, mesh) => {
    const stride = mesh.layout.reduce((a, b) => a + b, 0);
    expect(mesh.vertices.length % stride).toBe(0);
    expect(mesh.indices.length % 3).toBe(0);
    expect(Math.max(...mesh.indices)).toBeLessThan(mesh.vertices.length / stride);
  });
});

describe('placeLabels', () => {
  const box = (id: string, x: number, priority: number): LabelBox => ({
    id,
    x,
    top: 200,
    middle: 210,
    r: 12,
    w: 80,
    h: 16,
    priority,
  });

  it('never lets two labels overlap and favours the important one', () => {
    const boxes = Array.from({ length: 12 }, (_, i) => box(`n${i}`, 180 + i * 9, i));
    const placed = placeLabels(boxes, 500, 400);
    expect(placed.has('n11')).toBe(true);
    const rects = [...placed.values()].map(({ x, y }) => ({ x, y, w: 80, h: 16 }));
    rects.forEach((a, i) => rects.slice(i + 1).forEach((b) => expect(overlaps(a, b)).toBe(false)));
  });

  it('respects the limit for small screens, by priority', () => {
    const boxes = [box('a', 60, 1), box('b', 250, 5), box('c', 440, 9)];
    expect([...placeLabels(boxes, 520, 400, 2).keys()]).toEqual(['c', 'b']);
  });

  it('keeps labels inside the canvas', () => {
    const { x } = placeLabels([box('edge', 5, 9)], 500, 400).get('edge')!;
    expect(x).toBeGreaterThanOrEqual(0);
  });
});

describe('parseColor', () => {
  it('reads every notation used in tokens.css and computed styles', () => {
    expect(parseColor('#fff')).toEqual([1, 1, 1, 1]);
    expect(parseColor(' #ff0000 ')).toEqual([1, 0, 0, 1]);
    expect(parseColor('#ffffff33')![3]).toBeCloseTo(0.2);
    expect(parseColor('rgb(255, 0, 0)')).toEqual([1, 0, 0, 1]);
    expect(parseColor('rgba(0, 0, 0, 0)')).toEqual([0, 0, 0, 0]);
    expect(parseColor('transparent')).toBeNull();
  });
});
