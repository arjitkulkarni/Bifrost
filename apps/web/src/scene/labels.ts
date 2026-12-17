/**
 * Label placement: greedy by priority. Each label tries a few spots round its node, keeps the
 * one it already has when possible (no flicker while orbiting), and is hidden rather than
 * allowed to sit on another label.
 */

export interface LabelBox {
  id: string;
  /** Top of the solid on screen, and its middle. */
  x: number;
  top: number;
  middle: number;
  /** Screen radius of the solid. */
  r: number;
  w: number;
  h: number;
  /** Higher wins. */
  priority: number;
  slot?: number;
}

export interface Placement {
  /** Top-left corner of the label. */
  x: number;
  y: number;
  slot: number;
  /** Length of the leader line down to the solid; 0 for labels beside their node. */
  leader: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const GAP = 5;

export const overlaps = (a: Rect, b: Rect, gap = 0) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

function candidates(b: LabelBox): Placement[] {
  const above = (leader: number, slot: number): Placement => ({
    x: b.x - b.w / 2,
    y: b.top - leader - b.h,
    slot,
    leader,
  });
  const beside = (x: number, slot: number): Placement => ({
    x,
    y: b.middle - b.h / 2,
    slot,
    leader: 0,
  });
  return [
    above(12, 0),
    beside(b.x + b.r + 7, 1),
    beside(b.x - b.r - 7 - b.w, 2),
    above(34, 3),
    { x: b.x - b.w / 2, y: b.middle + b.r + 6, slot: 4, leader: 0 },
    above(58, 5),
  ];
}

export function placeLabels(
  boxes: readonly LabelBox[],
  width: number,
  height: number,
  /** Upper bound on visible labels; small screens pass a low number. */
  limit = Infinity,
  blocked: readonly Rect[] = [],
): Map<string, Placement> {
  const placed = new Map<string, Placement>();
  const taken: Rect[] = [];
  // The sort is stable, so between equals the caller's own order decides.
  const order = [...boxes].sort((a, b) => b.priority - a.priority);
  for (const box of order) {
    if (placed.size >= limit) break;
    let best: Placement | null = null;
    let bestCost = Infinity;
    for (const spot of candidates(box)) {
      const rect = { x: spot.x, y: spot.y, w: box.w, h: box.h };
      if (rect.x < 2 || rect.y < 2 || rect.x + box.w > width - 2 || rect.y + box.h > height - 2) {
        continue;
      }
      if (taken.some((t) => overlaps(rect, t, GAP))) continue;
      const covers = boxes.filter(
        (o) =>
          o.id !== box.id &&
          overlaps(rect, { x: o.x - o.r, y: o.top, w: o.r * 2, h: (o.middle - o.top) * 2 }),
      ).length;
      // Background labels are optional; hiding another solid behind one is never worth it.
      if (covers && box.priority <= 1) continue;
      const hits = blocked.filter((t) => overlaps(rect, t)).length;
      const cost = spot.slot + covers * 6 + hits * 3.5 - (box.slot === spot.slot ? 2 : 0);
      if (cost < bestCost) [best, bestCost] = [spot, cost];
    }
    if (!best) continue;
    placed.set(box.id, best);
    taken.push({ x: best.x, y: best.y, w: box.w, h: box.h + best.leader * 0.6 });
  }
  return placed;
}
