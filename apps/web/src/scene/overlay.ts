/**
 * Real DOM text over the canvas: node labels that follow their solids, captions that lie on the
 * plates in perspective, and the verdict above the gate. Also answers "what is under the
 * pointer", because it already knows where everything is on screen.
 */
import { plateDrop, topOf, type SceneState } from './compose';
import type { Pose } from './camera';
import { placeLabels, type LabelBox, type Placement, type Rect } from './labels';
import { approach, clamp, cssPlane, lerp, onYaw, project, spanPoint, type Vec3 } from './math';

export const GATE_ID = '#gate';

interface Tag {
  el: HTMLElement;
  w: number;
  h: number;
  spot: Placement | null;
  /** Current offset from the solid, eased so a label that changes sides glides there. */
  dx: number;
  dy: number;
}

/** Caption type is set at 20px and laid on the plate at this many world units per pixel. */
const CAPTION_UNIT = 0.0095;

export class Overlay {
  private tags = new Map<string, Tag>();
  private captions: { el: HTMLElement; w: number }[] = [];
  private boxes: LabelBox[] = [];

  /** Registers label elements; sizes are read once here, never inside the frame loop. */
  attach(labels: ReadonlyMap<string, HTMLElement>, captions: HTMLElement[]) {
    const next = new Map<string, Tag>();
    for (const [id, el] of labels) {
      const { spot = null, dx = 0, dy = 0 } = this.tags.get(id) ?? {};
      next.set(id, { el, w: el.offsetWidth, h: el.offsetHeight, spot, dx, dy });
    }
    this.tags = next;
    this.captions = captions.map((el) => ({ el, w: el.offsetWidth }));
  }

  /** Positions everything for this frame. Returns whether a label is still gliding. */
  place(
    s: SceneState,
    pose: Pose,
    [w, h]: readonly [number, number],
    dt: number,
    opening: number,
    /** Heading of the default view; decides which plate edge carries the caption. */
    viewYaw: number,
    gateShown: boolean,
    priority: (id: string) => number,
  ): boolean {
    this.boxes = [];
    for (const [id, body] of s.bodies) {
      const tag = this.tags.get(id);
      if (!tag) continue;
      const top = topOf(body, s.intro);
      const at = project(pose.vp, top, w, h);
      const mid = project(pose.vp, [top[0], top[1] - body.place.height / 2, top[2]], w, h);
      const r = body.place.radius * pose.scale * (pose.distance / mid[2]);
      this.boxes.push({
        id,
        x: at[0],
        top: at[1] - r * 0.25,
        middle: mid[1],
        r,
        w: tag.w,
        h: tag.h,
        priority: priority(id),
        slot: tag.spot?.slot,
      });
    }
    this.gateBox(s, pose, w, h, gateShown);

    const keepClear = [
      ...this.layCaptions(s, pose, w, h, opening, viewYaw),
      ...this.arches(s, pose, w, h),
    ];
    const spots = placeLabels(this.boxes, w, h, w < 520 ? 6 : Infinity, keepClear);
    let busy = false;
    for (const box of this.boxes) {
      const tag = this.tags.get(box.id)!;
      const spot = spots.get(box.id) ?? null;
      tag.el.style.opacity = spot ? `${opening}` : '0';
      if (spot) {
        const [dx, dy] = [spot.x - box.x, spot.y - box.top];
        const k = tag.spot ? approach(12, dt) : 1;
        tag.dx = lerp(tag.dx, dx, k);
        tag.dy = lerp(tag.dy, dy, k);
        busy ||= Math.abs(tag.dx - dx) + Math.abs(tag.dy - dy) > 0.5;
        const [x, y] = [box.x + tag.dx, box.top + tag.dy];
        tag.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
        tag.el.style.setProperty('--leader', `${Math.max(0, spot.leader - 2)}px`);
      }
      tag.spot = spot;
    }
    return busy;
  }

  private gateBox(s: SceneState, pose: Pose, w: number, h: number, shown: boolean) {
    const tag = this.tags.get(GATE_ID);
    if (!tag || !s.gate) return;
    if (!shown) {
      tag.el.style.opacity = '0';
      tag.spot = null;
      return;
    }
    const a = s.layout.plates[s.gate.plate - 1]!;
    const b = s.layout.plates[s.gate.plate]!;
    const over = spanPoint(
      onYaw(a.at, a.yaw, a.hx, 0, 0),
      onYaw(b.at, b.yaw, -b.hx, 0, 0),
      0.2 + 0.75 * Math.sin(s.gate.angle),
      0.5,
    );
    const at = project(pose.vp, over, w, h);
    this.boxes.push({
      id: GATE_ID,
      x: at[0],
      top: at[1],
      middle: at[1] + 10,
      r: 18,
      w: tag.w,
      h: tag.h,
      priority: 10,
      slot: tag.spot?.slot,
    });
  }

  /** Screen area of each arched span: text on top of hangers is hard to read. */
  private arches(s: SceneState, pose: Pose, w: number, h: number): Rect[] {
    return s.layout.plates.slice(1).flatMap((b, i) => {
      if (s.gate?.plate === i + 1) return [];
      const a = s.layout.plates[i]!;
      const from = onYaw(a.at, a.yaw, a.hx, 0, 0);
      const to = onYaw(b.at, b.yaw, -b.hx, 0, 0);
      const [l, top, r] = [
        project(pose.vp, spanPoint(from, to, 0, 0.12), w, h),
        project(pose.vp, spanPoint(from, to, 0.62, 0.5), w, h),
        project(pose.vp, spanPoint(from, to, 0, 0.88), w, h),
      ];
      const y = Math.min(top[1], r[1]);
      return [
        { x: Math.min(l[0], r[0]), y, w: Math.abs(r[0] - l[0]), h: Math.max(l[1], r[1]) - y },
      ];
    });
  }

  /** Lays captions flat on the plates; returns the strips that labels should leave readable. */
  private layCaptions(
    s: SceneState,
    pose: Pose,
    w: number,
    h: number,
    opening: number,
    viewYaw: number,
  ): Rect[] {
    const strips: Rect[] = [];
    this.captions.forEach(({ el, w: width }, i) => {
      const plate = s.layout.plates[i];
      if (!plate) return;
      const y = plateDrop(s.intro, i) + 0.004;
      const at = (x: number, z: number) => onYaw(plate.at, plate.yaw, x, y, z);
      const [c, n] = [Math.cos(plate.yaw) * CAPTION_UNIT, Math.sin(plate.yaw) * CAPTION_UNIT];
      const [along, across]: [Vec3, Vec3] = [
        [c, 0, -n],
        [n, 0, c],
      ];
      const run = width * CAPTION_UNIT;
      // Seen from the end, the long side faces the viewer, so the caption moves to it. Uses the
      // default view, not the live one: captions must not jump while the visitor orbits.
      const endOn = viewYaw - plate.yaw < -0.85;
      const origin = endOn
        ? at(0.36 - plate.hx, plate.hz - 0.17 - run)
        : at(0.17 - plate.hx, plate.hz - 0.35);
      const down: Vec3 = [-c, 0, n];
      el.style.transform = endOn
        ? cssPlane(pose.vp, origin, across, down, w, h)
        : cssPlane(pose.vp, origin, along, across, w, h);
      el.style.opacity = `${opening}`;
      const a = project(pose.vp, origin, w, h);
      const far = endOn
        ? at(0.17 - plate.hx, plate.hz - 0.17)
        : at(0.17 - plate.hx + run, plate.hz - 0.15);
      const b = project(pose.vp, far, w, h);
      strips.push({
        x: a[0],
        y: Math.min(a[1], b[1]),
        w: Math.max(0, b[0] - a[0]),
        h: Math.abs(b[1] - a[1]),
      });
    });
    return strips;
  }

  /** Nearest solid under the pointer; a visible label counts as part of its node. */
  pick([x, y]: readonly [number, number], touch: boolean): string | null {
    let best: string | null = null;
    let closest = 1;
    for (const b of this.boxes) {
      if (b.id === GATE_ID) continue;
      const tag = this.tags.get(b.id)!;
      const [left, top] = [b.x + tag.dx, b.top + tag.dy];
      const onLabel = tag.spot && x >= left && x <= left + b.w && y >= top && y <= top + b.h;
      // Fingers get a larger target than a cursor, without changing the drawing.
      const reach = b.r * 1.15 + (touch ? 14 : 4);
      const d = onLabel ? 0.5 : clamp(Math.hypot(x - b.x, (y - b.middle) * 0.9) / reach);
      if (d < closest) [best, closest] = [b.id, d];
    }
    return best;
  }
}
