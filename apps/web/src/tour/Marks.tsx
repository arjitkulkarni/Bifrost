import { useEffect, useImperativeHandle, useRef, type Ref, type RefObject } from 'react';
import { DIALOG } from './steps';
import { find, freeArea, prefersStill, sleep } from './stage';

/** What the tour draws over the page: a frame around the part it talks about, and its pointer. */

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const PADDING = 6;

function boxOf(element: HTMLElement, panel: Element | null): Box | null {
  const rect = element.getBoundingClientRect();
  const { top, bottom } = freeArea(element, panel);
  const y = Math.max(rect.top - PADDING, top - 8);
  const end = Math.min(rect.bottom + PADDING, bottom);
  const x = Math.max(rect.left - PADDING, 4);
  const right = Math.min(rect.right + PADDING, document.documentElement.clientWidth - 4);
  if (end - y < 16 || right - x < 16) return null;
  return { x, y, width: right - x, height: end - y };
}

/**
 * Follows the target on every frame, because pages scroll, load and grow under it. Between two
 * targets it glides. On the same target it sticks, or it would swim while somebody scrolls.
 */
export function Frame({ target, panel }: { target: string; panel: RefObject<HTMLElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef<Box | null>(null);

  useEffect(() => {
    const still = prefersStill();
    const started = performance.now();
    let from = shown.current;
    let element: HTMLElement | null = null;
    let foundAt = 0;
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const frameElement = ref.current;
      if (!frameElement) return;
      if (!element?.isConnected) {
        element = find(target);
        foundAt = now;
        if (element && now - started > 1_200) from = null;
      }
      // Not through a dialog that was opened on top of the part.
      const covered = target !== DIALOG && document.querySelector(DIALOG) !== null;
      const box = element && !covered ? boxOf(element, panel.current) : null;
      frameElement.style.opacity = box ? '1' : '0';
      if (!box) return;
      const t = still || !from ? 1 : Math.min(1, (now - foundAt) / 420);
      const eased = 1 - (1 - t) ** 3;
      const mix = (a: number, b: number) => a + (b - a) * eased;
      const next = from
        ? {
            x: mix(from.x, box.x),
            y: mix(from.y, box.y),
            width: mix(from.width, box.width),
            height: mix(from.height, box.height),
          }
        : box;
      shown.current = next;
      frameElement.style.transform = `translate(${next.x}px, ${next.y}px)`;
      frameElement.style.width = `${next.width}px`;
      frameElement.style.height = `${next.height}px`;
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [target, panel]);

  return (
    <div ref={ref} aria-hidden className="tour-frame" data-plain={target === DIALOG || undefined} />
  );
}

export interface PointerHandle {
  pointAt: (element: HTMLElement, signal: AbortSignal, speed: number) => Promise<void>;
  hide: () => void;
}

const isTest = import.meta.env.MODE === 'test';

/** A drawn mouse pointer. It shows which button the tour is about to press, and then presses it. */
export function Pointer({ ref }: { ref: Ref<PointerHandle> }) {
  const arrow = useRef<HTMLDivElement>(null);
  const place = useRef<{ x: number; y: number } | null>(null);

  useImperativeHandle(ref, () => ({
    hide: () => {
      if (arrow.current) arrow.current.style.opacity = '0';
    },
    pointAt: async (element, signal, speed) => {
      const drawn = arrow.current;
      if (isTest || !drawn) return;
      const ms = prefersStill() ? 0 : 620 / speed;
      const rect = element.getBoundingClientRect();
      const to = {
        x: rect.left + Math.min(rect.width * 0.6, rect.width - 8),
        y: rect.top + Math.min(rect.height * 0.6, 40),
      };
      if (!place.current) {
        place.current = { x: window.innerWidth / 2, y: window.innerHeight * 0.6 };
        drawn.style.transition = 'none';
        drawn.style.transform = `translate(${place.current.x}px, ${place.current.y}px)`;
        // Makes the browser draw the starting point before the pointer leaves it.
        drawn.getBoundingClientRect();
      }
      drawn.style.transition = `transform ${ms}ms cubic-bezier(0.5, 0, 0.2, 1), opacity 160ms`;
      drawn.style.opacity = '1';
      drawn.style.transform = `translate(${to.x}px, ${to.y}px)`;
      place.current = to;
      await sleep(ms + 120, signal);
      drawn.dataset.press = '';
      await sleep(180, signal).finally(() => delete drawn.dataset.press);
    },
  }));

  return (
    <div ref={arrow} aria-hidden className="tour-pointer">
      <span />
      <svg viewBox="0 0 24 24" width="26" height="26">
        <path d="M4 2.5 19.5 12l-7 1.6L9 20.5z" />
      </svg>
    </div>
  );
}
