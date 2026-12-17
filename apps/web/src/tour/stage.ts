import type { Move } from './steps';

/**
 * Everything the tour does with the page itself: finding parts of it, bringing them into view, and
 * pressing the same buttons a visitor would press. Nothing here knows about React or the workspace.
 */

const isTest = import.meta.env.MODE === 'test';
export const TICK_MS = isTest ? 5 : 150;

export const prefersStill = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const aborted = () => new DOMException('The tour moved on', 'AbortError');

export const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(aborted());
    const stop = () => {
      clearTimeout(timer);
      reject(aborted());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });

/** Asks until there is an answer. Null after the time is up. */
export async function until<T>(
  ask: () => T | null | undefined | false,
  ms: number,
  signal: AbortSignal,
): Promise<T | null> {
  for (const end = performance.now() + ms; ;) {
    const answer = ask();
    if (answer) return answer;
    if (performance.now() > end) return null;
    await sleep(TICK_MS, signal);
  }
}

/**
 * A pause for reading. It does not run while the tab is in the background, follows a change of the
 * speed at once, and ends early when `hurry` says so.
 */
export async function dwell(
  ms: number,
  signal: AbortSignal,
  { speed, hurry, onProgress }: Pace,
): Promise<void> {
  if (isTest) return sleep(0, signal);
  let gone = 0;
  let before = performance.now();
  onProgress(0);
  while (gone < ms && !hurry()) {
    await sleep(40, signal);
    const now = performance.now();
    if (!document.hidden) gone += (now - before) * speed();
    before = now;
    onProgress(Math.min(1, gone / ms));
  }
}

export interface Pace {
  speed: () => number;
  hurry: () => boolean;
  onProgress: (share: number) => void;
}

// ── finding ──

const isShown = (element: Element) => element.checkVisibility?.() ?? true;

/** The first match that is on the screen. Some parts exist twice, for wide and for narrow ones. */
export const find = (selector: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(isShown) ?? null;

const usable = (selector: string) => {
  const element = find(selector);
  if (!element || element.matches(':disabled, [aria-disabled="true"], [aria-busy="true"]'))
    return null;
  return element;
};

// ── the part of the window that is free ──

export interface Area {
  top: number;
  bottom: number;
}

/** Between the bar of the app and the panel of the tour. A dialog covers the bar. */
export function freeArea(element: Element, panel: Element | null): Area {
  const inDialog = element.closest('[role="dialog"]') !== null;
  const bar = inDialog ? null : document.querySelector('header.sticky');
  return {
    top: (bar?.getBoundingClientRect().bottom ?? 0) + 12,
    bottom: (panel?.getBoundingClientRect().top ?? window.innerHeight) - 12,
  };
}

/** Scrolls the page so that the element is in the free part, with its top first if it is too big. */
export function bringIntoView(element: HTMLElement, panel: Element | null): boolean {
  if (element.closest('[role="dialog"]')) {
    element.scrollIntoView?.({ block: 'nearest' });
    return false;
  }
  const { top, bottom } = freeArea(element, panel);
  const rect = element.getBoundingClientRect();
  const spare = bottom - top - rect.height;
  const wanted = spare > 0 ? top + Math.min(spare / 2, 120) : top + 4;
  const fits =
    spare > 0 ? rect.top >= top && rect.bottom <= bottom : Math.abs(rect.top - wanted) < 24;
  if (fits) return false;
  window.scrollBy?.({ top: rect.top - wanted, behavior: prefersStill() ? 'auto' : 'smooth' });
  return true;
}

// ── acting ──

export interface Hand {
  panel: () => Element | null;
  speed: () => number;
  /** Moves the drawn pointer to the element and resolves when it is there. */
  pointAt: (element: HTMLElement, signal: AbortSignal) => Promise<void>;
}

/** React only notices a new value when it is set the way the browser sets it. */
function setValue(field: HTMLElement, value: string) {
  const proto =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

async function type(field: HTMLElement, text: string, hand: Hand, signal: AbortSignal) {
  if (isTest || prefersStill()) return setValue(field, text);
  for (let end = 1; end <= text.length; end++) {
    setValue(field, text.slice(0, end));
    await sleep(26 / hand.speed(), signal);
  }
}

/** Presses the buttons of a step, one after another. False when one of them never appeared. */
export async function perform(
  moves: readonly Move[],
  hand: Hand,
  signal: AbortSignal,
): Promise<boolean> {
  for (const move of moves) {
    if ('when' in move && move.when) {
      const { when } = move;
      if (!(await until(() => usable(when), 8_000, signal))) return false;
    }
    const selector = 'click' in move ? move.click : move.type;
    const element = await until(() => usable(selector), 8_000, signal);
    if (!element) return false;
    if (bringIntoView(element, hand.panel()) && !isTest) await sleep(450, signal);
    await hand.pointAt(element, signal);
    if ('click' in move) element.click();
    else await type(element, move.text, hand, signal);
    if (!isTest) await sleep(250 / hand.speed(), signal);
  }
  return true;
}

/** Closes whatever is open on top of the page, the way a visitor would. */
export function closeDialogs(): void {
  if (!document.querySelector('[role="dialog"][data-state="open"]')) return;
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}
