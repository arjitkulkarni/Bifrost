/** Plays the blast without a GPU and checks what the viewer would have seen, and when. */
import { describe, expect, it } from 'vitest';
import { compose, type SceneState } from './compose';
import { createDrawList } from './renderer';
import { advance, gateNow, LEAP, plan, shownNow, stageGraph, type SceneInput } from './story';
import { readPalette } from './theme';
import type { SceneStatus } from './types';

const palette = readPalette(document.body);

const input = (origin: string | null, check: SceneStatus): SceneInput => ({
  nodes: [
    { id: 'client', label: 'client', layer: 0, kind: 'module' },
    { id: 'contract', label: 'contract', layer: 1, kind: 'contract' },
    { id: 'check', label: 'check', layer: 2, kind: 'check', status: check },
    { id: 'prod', label: 'prod', layer: 3, kind: 'environment' },
    { id: 'other', label: 'other', layer: 0, kind: 'module' },
  ],
  edges: [
    { from: 'client', to: 'contract' },
    { from: 'check', to: 'client' },
    { from: 'prod', to: 'check' },
  ],
  origin,
  selected: null,
  mode: 'hero',
});

const start = (props: SceneInput): SceneState => {
  const s = stageGraph(props, palette, null);
  plan(s, props, true);
  return s;
};
/** Runs at 60 fps until nothing moves; returns the seconds that took. */
const settle = (s: SceneState, props: SceneInput): number => {
  let frames = 0;
  while (advance(s, props, null, 1 / 60, false) && frames < 60 * 20) frames++;
  return frames / 60;
};

describe('story', () => {
  it('reveals the origin first, then its dependents, then the verdict', () => {
    const props = input('contract', 'failed');
    const s = start(props);
    const seen: string[] = [];
    for (let i = 0; i < 60 * 12; i++) {
      advance(s, props, null, 1 / 60, false);
      for (const id of ['contract', 'client', 'check']) {
        if (shownNow(s, id) !== 'idle' && !seen.includes(id)) seen.push(id);
      }
      if (gateNow(s) !== 'idle' && !seen.includes('gate')) seen.push('gate');
    }
    expect(seen).toEqual(['contract', 'client', 'check', 'gate']);
    expect(shownNow(s, 'prod')).toBe('idle');
  });

  it('raises the bridge on a failure and lowers it on a pass', () => {
    const blocked = input('contract', 'failed');
    const s = start(blocked);
    settle(s, blocked);
    expect(s.gate!.angle).toBeGreaterThan(0.9);

    const fixed = input('contract', 'passed');
    const next = stageGraph(fixed, palette, s);
    plan(next, fixed, false);
    expect(next.gate!.angle).toBeGreaterThan(0.9);
    settle(next, fixed);
    expect(next.gate!.angle).toBe(0);
    expect(shownNow(next, 'prod')).toBe('affected');
  });

  it('comes to rest, so the page can stop rendering', () => {
    const props = input('contract', 'failed');
    expect(settle(start(props), props)).toBeLessThan(10);
  });

  it('returns to neutral when the origin is cleared', () => {
    const props = input('contract', 'failed');
    const s = start(props);
    settle(s, props);
    const cleared = input(null, 'failed');
    plan(s, cleared, true);
    settle(s, cleared);
    expect(s.gate!.angle).toBe(0);
    for (const b of s.bodies.values()) expect(b.color).toEqual(palette.status.idle);
  });

  it('jumps to the end result under reduced motion', () => {
    const props = input('contract', 'failed');
    const s = start(props);
    expect(advance(s, props, null, LEAP, true)).toBe(true);
    expect(advance(s, props, null, LEAP, true)).toBe(false);
    expect(s.gate!.angle).toBeCloseTo(1.02);
    expect(s.bodies.get('check')!.color).toEqual(palette.status.failed);
  });

  it('fills every instance list with whole, finite records', () => {
    const props = input('contract', 'failed');
    const s = start(props);
    const list = createDrawList();
    for (let i = 0; i < 400; i++) {
      advance(s, props, 'other', 1 / 60, false);
      compose(list, s, [5, 8, 20]);
      for (const l of Object.values(list)) {
        expect(Number.isInteger(l.count)).toBe(true);
        expect(l.data.subarray(0, l.size).every(Number.isFinite)).toBe(true);
      }
    }
    expect(list.plates.count).toBe(4);
    expect(list.tubes.count).toBeGreaterThan(3);
  });
});
