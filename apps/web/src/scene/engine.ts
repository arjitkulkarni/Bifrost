/**
 * Connects the story to a real page: canvas, pointer, size, theme, visibility. Decides whether
 * another frame is needed at all: when nothing moves, nothing renders. One per mounted component.
 */
import { framing, OrbitCamera } from './camera';
import { compose, extents, INTRO_TIME, LIGHT, settleTime, type SceneState } from './compose';
import { listenToPointer } from './input';
import { clamp } from './math';
import { Overlay } from './overlay';
import { createDrawList, createRenderer, type Renderer } from './renderer';
import {
  advance,
  gateNow,
  LEAP,
  plan,
  rankOf,
  shownNow,
  stageGraph,
  type SceneInput,
} from './story';
import { readPalette } from './theme';
import type { GateState, ShownStatus } from './types';

export interface SceneEvents {
  select(id: string | null): void;
  /** Called whenever a status becomes visible, so labels can say it in words. */
  reveal(shown: ReadonlyMap<string, ShownStatus>, gate: GateState): void;
  hover(id: string | null): void;
  /** WebGL could not be created: show the static drawing instead. */
  unsupported(): void;
}

const MAX_RATIO = Math.min(globalThis.devicePixelRatio || 1, 2);
/** Below this, hairlines break up even while moving. */
const MIN_RATIO = Math.min(MAX_RATIO, 1.25);

export class SceneEngine {
  readonly overlay = new Overlay();
  private canvas = document.createElement('canvas');
  /** Null while the browser has taken the context away. */
  private renderer: Renderer | null;
  private supported = true;
  private camera = new OrbitCamera();
  private list = createDrawList();
  private state: SceneState | null = null;
  private input: SceneInput | null = null;
  private hovered: string | null = null;
  private told = '';
  private size: readonly [number, number] = [0, 0];
  private ratio = MAX_RATIO;
  private raf = 0;
  private last = 0;
  private slow = 0;
  /** Whether the canvas currently has its full pixel count. */
  private sharp = true;
  private onScreen = true;
  private viewYaw = 0;
  /** The shadow mask must be redrawn even though nothing is animating. */
  private stale = true;
  private cleanup: (() => void)[] = [];
  private motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');

  constructor(
    private host: HTMLElement,
    stage: HTMLElement,
    private on: SceneEvents,
  ) {
    // Created here rather than by React: each mount gets a fresh WebGL context, which is what
    // makes full disposal and StrictMode's double mount compatible.
    this.canvas.className = 'block h-full w-full';
    stage.append(this.canvas);
    this.renderer = createRenderer(this.canvas);
    if (!this.renderer) {
      this.supported = false;
      this.canvas.remove();
      on.unsupported();
      return;
    }
    const listen = (target: EventTarget, type: string, fn: (e: Event) => void) => {
      target.addEventListener(type, fn);
      this.cleanup.push(() => target.removeEventListener(type, fn));
    };
    listen(this.canvas, 'webglcontextlost', (e) => {
      // Without this the browser never offers the context back.
      e.preventDefault();
      this.renderer = null;
    });
    listen(this.canvas, 'webglcontextrestored', () => {
      this.renderer = createRenderer(this.canvas);
      this.resize();
    });
    listen(document, 'visibilitychange', () => this.wake());
    if (this.motion) listen(this.motion, 'change', () => this.wake());

    const resizer = new ResizeObserver(() => this.resize());
    resizer.observe(host);
    const watcher = new IntersectionObserver((entries) => {
      this.onScreen = entries.at(-1)!.isIntersecting;
      this.linger();
    });
    watcher.observe(host);
    const themes = new MutationObserver(() => this.retheme());
    themes.observe(document.documentElement, { attributeFilter: ['data-theme', 'class'] });
    this.cleanup.push(
      () => resizer.disconnect(),
      () => watcher.disconnect(),
      () => themes.disconnect(),
      this.listenToPointer(),
    );
  }

  private listenToPointer() {
    const { host, camera } = this;
    host.style.cursor = 'grab';
    return listenToPointer(host, {
      hover: (at) => {
        const [w, h] = this.size;
        camera.point(at ? (at[0] / w) * 2 - 1 : 0, at ? (at[1] / h) * 2 - 1 : 0);
        this.hover(at && this.overlay.pick(at, false));
        this.linger();
      },
      drag: (dx, dy, dt) => {
        camera.drag(dx, dy, dt);
        this.wake();
      },
      dragging: (active) => {
        camera.dragging = active;
        host.style.cursor = active ? 'grabbing' : 'grab';
        this.linger();
      },
      tap: (at, touch) => this.on.select(this.overlay.pick(at, touch)),
    });
  }

  /** Accepts new props; the story only restarts when the origin actually changes. */
  update(next: SceneInput) {
    const prev = this.input;
    this.input = next;
    if (!this.supported) return;
    if (!next.nodes.length) {
      // Setting the size clears the canvas.
      this.state = null;
      this.setPixels(this.ratio);
      return;
    }
    const rebuilt = !this.state || !prev || prev.nodes !== next.nodes || prev.edges !== next.edges;
    if (rebuilt) {
      const first = !this.state;
      this.state = stageGraph(next, this.state?.palette ?? this.palette(), this.state);
      this.reframe(first);
    }
    if (rebuilt || prev.origin !== next.origin) {
      plan(this.state!, next, prev?.origin !== next.origin);
      this.stale = true;
      this.announce();
    }
    this.linger();
  }

  private announce() {
    const s = this.state!;
    const shown = new Map([...s.bodies.keys()].map((id) => [id, shownNow(s, id)]));
    const gate = gateNow(s);
    const key = [...shown, gate].join();
    if (key === this.told) return;
    this.told = key;
    this.on.reveal(shown, gate);
  }

  /** Also called by the keyboard list, so focus and hover look the same. */
  hover(id: string | null) {
    if (id === this.hovered) return;
    this.hovered = id;
    if (!this.camera.dragging) this.host.style.cursor = id ? 'pointer' : 'grab';
    this.on.hover(id);
    this.wake();
  }

  private palette() {
    const palette = readPalette(this.host);
    // Label halos need the colour that is really behind them, which is not always the canvas.
    this.host.style.setProperty('--scene-bg', palette.paper);
    return palette;
  }

  private retheme() {
    if (!this.state) return;
    this.state.palette = this.palette();
    this.stale = true;
    this.wake();
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h || !this.renderer) return;
    this.size = [w, h];
    this.setPixels(this.ratio);
    this.reframe(false);
    this.stale = true;
    // Resizing clears the canvas, so repaint in the same frame to avoid a flash.
    this.paint(0);
    this.wake();
  }

  private reframe(now: boolean) {
    const [w, h] = this.size;
    if (!this.state || !w) return;
    const side = w < 520 ? 10 : 34;
    const fill = { x: 1 - (2 * side) / w, y: 1 - (2 * Math.min(28, h * 0.07)) / h };
    const view = framing(extents(this.state.layout, this.input!.edges), w / h, fill);
    this.viewYaw = view.yaw;
    this.camera.frame(view, now);
  }

  /** Keeps ambient pulses going for a while after the last sign of interest, then rests. */
  private linger() {
    const s = this.state;
    if (s) s.ambientUntil = s.now + (this.input!.mode === 'hero' ? 14 : 6);
    this.wake();
  }

  wake() {
    if (this.raf || !this.renderer || !this.onScreen || document.hidden) return;
    this.last = 0;
    this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (time: number) => {
    this.raf = 0;
    if (!this.renderer || !this.onScreen || document.hidden) return;
    const dt = this.last ? (time - this.last) / 1000 : 1 / 60;
    this.last = time;
    this.adapt(dt);
    if (this.sharp && this.ratio < MAX_RATIO) this.setPixels(this.ratio);
    if (this.paint(Math.min(dt, 0.05))) {
      this.raf = requestAnimationFrame(this.tick);
    } else if (this.ratio < MAX_RATIO) {
      // Coming to rest: a still picture can always afford full resolution.
      this.setPixels(MAX_RATIO);
      this.paint(0);
    }
  };

  private setPixels(ratio: number) {
    this.sharp = ratio === MAX_RATIO;
    const [w, h] = this.size;
    this.renderer?.resize(Math.round(w * ratio), Math.round(h * ratio));
  }

  /** Draws fewer pixels when the device cannot keep up, rather than stuttering at full size. */
  private adapt(dt: number) {
    if (this.ratio <= MIN_RATIO) return;
    // 40 ms, not 33: phones in battery saver run everything at a steady 30 fps.
    this.slow = dt > 0.04 && dt < 0.5 ? this.slow + 1 : Math.max(0, this.slow - 0.5);
    if (this.slow < 20) return;
    this.slow = 0;
    this.ratio = Math.max(MIN_RATIO, this.ratio - 0.4);
    this.setPixels(this.ratio);
  }

  /** Advances and draws one frame. Returns whether another is needed. */
  private paint(seconds: number): boolean {
    const s = this.state;
    const [w, h] = this.size;
    if (!s || !w || !this.renderer) return false;
    const still = !!this.motion?.matches;
    const dt = still ? LEAP : seconds;
    const busy = advance(s, this.input!, this.hovered, dt, still);
    this.announce();
    const cameraBusy = this.camera.update(dt, still);
    const hero = this.input!.mode === 'hero';
    const pose = this.camera.pose(w, h, s.intro / INTRO_TIME, hero ? 1 : 0.3);
    compose(this.list, s, pose.eye);
    const { reach, plates } = s.layout;
    const middle = plates[plates.length >> 1]!.at;
    this.renderer.draw(
      this.list,
      {
        vp: pose.vp,
        eye: pose.eye,
        pixel: pose.pixel,
        fog: [pose.distance * 0.96, pose.distance + reach * 2.6],
        light: LIGHT,
        area: [middle[0], middle[2] - reach * 0.12, reach * 1.25 + 1.2],
      },
      s.palette,
      busy || this.stale,
    );
    this.stale = false;
    const labelsBusy = this.overlay.place(
      s,
      pose,
      this.size,
      dt,
      clamp((s.intro - INTRO_TIME * 0.62) / 0.5),
      this.viewYaw,
      gateNow(s) !== 'idle',
      (id) => rankOf(s, this.input!, this.hovered, id),
    );
    return !still && (busy || cameraBusy || labelsBusy || s.now < settleTime(s.ambientUntil));
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    for (const fn of this.cleanup.splice(0)) fn();
    this.renderer?.dispose();
    this.renderer = null;
    this.canvas.remove();
  }
}
