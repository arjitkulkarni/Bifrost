/**
 * Scene colours, read from the same --bf-* variables as the rest of the app. Everything is kept
 * in linear light because that is what the shaders work in.
 */
import { mix, type Vec3 } from './math';
import type { GateState, ShownStatus } from './types';

/** "#rgb", "#rrggbb", "#rrggbbaa" or "rgb(a)(...)" to 0..1 sRGB plus alpha. */
export function parseColor(value: string): [number, number, number, number] | null {
  const v = value.trim();
  if (/^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(v)) {
    const hex = v.length < 6 ? v.slice(1).replace(/./g, '$&$&') : v.slice(1);
    const at = (i: number) => parseInt(hex.slice(i, i + 2) || 'ff', 16) / 255;
    return [at(0), at(2), at(4), at(6)];
  }
  const parts = /^rgba?\(/.test(v) ? v.match(/[\d.]+/g)?.map(Number) : null;
  if (!parts || parts.length < 3) return null;
  return [parts[0]! / 255, parts[1]! / 255, parts[2]! / 255, parts[3] ?? 1];
}

const linear = (c: readonly number[]): Vec3 => [c[0]! ** 2.2, c[1]! ** 2.2, c[2]! ** 2.2];

export interface Palette {
  dark: boolean;
  /** `bg` as a CSS colour. */
  paper: string;
  bg: Vec3;
  plate: Vec3;
  edge: Vec3;
  structure: Vec3;
  deck: Vec3;
  arc: Vec3;
  grid: Vec3;
  shadow: Vec3;
  lift: Vec3;
  hot: Vec3;
  accent: Vec3;
  status: Record<ShownStatus, Vec3>;
  gate: Record<GateState, Vec3>;
}

/** The first opaque background behind the scene, so depth fade dissolves into the real page. */
function backdrop(host: Element): [number, number, number, number] | null {
  for (let el: Element | null = host; el; el = el.parentElement) {
    const c = parseColor(getComputedStyle(el).backgroundColor);
    if (c && c[3] > 0.95) return c;
  }
  return null;
}

export function readPalette(host: Element): Palette {
  const style = getComputedStyle(host);
  const token = (name: string, fallback: string) =>
    parseColor(style.getPropertyValue(`--bf-${name}`)) ?? parseColor(fallback)!;
  const rgb = (name: string, fallback: string): Vec3 => {
    const [r, g, b] = token(name, fallback);
    return [r, g, b];
  };

  const [r, g, b] = backdrop(host) ?? token('bg', '#f6f8fc');
  const bg: Vec3 = [r, g, b];
  const dark = r * 0.3 + g * 0.6 + b * 0.1 < 0.4;
  const surface = rgb('bg-1', '#ffffff');
  const raised = rgb('bg-4', '#eef2fc');
  const ink = rgb('ink-3', '#2a324a');
  const muted = rgb('ink-muted', '#5b6478');
  const accent = rgb('accent', '#2f6bff');
  const success = rgb('success-strong', '#08ab44');
  const danger = rgb('danger', '#ef4444');
  const warning = rgb('warning', '#b45309');

  // Mixed in sRGB on purpose: that is how the tints in tokens.css were judged by eye.
  const idle = dark ? mix(raised, muted, 0.5) : mix(raised, accent, 0.07);
  const L = (c: Vec3) => linear(c);
  return {
    dark,
    paper: `rgb(${bg.map((v) => Math.round(v * 255)).join()})`,
    bg: L(bg),
    plate: L(dark ? mix(raised, accent, 0.05) : surface),
    edge: L(mix(dark ? raised : surface, accent, dark ? 0.62 : 0.5)),
    structure: L(dark ? mix(raised, muted, 0.75) : mix(surface, ink, 0.72)),
    deck: L(dark ? mix(raised, muted, 0.3) : mix(raised, muted, 0.2)),
    arc: L(dark ? mix(bg, muted, 0.62) : mix(bg, muted, 0.5)),
    grid: L(dark ? mix(bg, muted, 0.6) : mix(bg, accent, 0.42)),
    shadow: L(dark ? [0, 0, 0] : mix(ink, accent, 0.45)),
    lift: L(dark ? mix(bg, muted, 0.2) : bg),
    hot: L(dark ? mix(accent, [1, 1, 1], 0.72) : mix(accent, ink, 0.12)),
    accent: L(accent),
    status: {
      idle: L(idle),
      unknown: L(mix(idle, muted, 0.6)),
      affected: L(mix(idle, accent, 0.55)),
      changed: L(accent),
      passed: L(success),
      warning: L(warning),
      failed: L(danger),
    },
    gate: {
      idle: L(mix(idle, muted, 0.3)),
      ready: L(success),
      warning: L(warning),
      incomplete: L(muted),
      blocked: L(danger),
    },
  };
}
