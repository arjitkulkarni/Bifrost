import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from 'react';

/**
 * Where the chain view is looking, in entry numbers: 12.5 is half way between entries 12 and 13.
 * Numbers never move, while places in the loaded part do when entries are added or dropped.
 *
 * The exact position lives in a CSS variable on the stage, so moving costs one style write per
 * frame. React only hears about it when another entry comes into the middle.
 */

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const easeOut = (t: number) => 1 - (1 - t) ** 3;
/** Slow enough at both ends to read the first and the last blocks of a long trip. */
export const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

const DRAG_THRESHOLD = 5;
/** Blocks per millisecond above which nobody can read them. */
const READABLE_SPEED = 0.012;
const now = () => performance.now();

/** --offset is how far the nearest entry is from the middle; blank blocks need nothing else. */
function write(stage: HTMLElement | null, position: number) {
  stage?.style.setProperty('--pos', String(position));
  stage?.style.setProperty('--offset', String(position - Math.round(position)));
}

export interface ChainCamera {
  stageRef: React.RefObject<HTMLDivElement | null>;
  /** Number of the entry in the middle. */
  seq: number;
  /** Moving so fast that blocks cannot be read. */
  fast: boolean;
  /** Resolves to false when another movement took over before the end. */
  travel: (to: number, options?: TravelOptions) => Promise<boolean>;
  jump: (to: number) => void;
  /** True once after a drag, so that the click that ends it can be ignored. */
  wasDragged: () => boolean;
  dragHandlers: {
    onPointerDown: (e: PointerEvent<HTMLElement>) => void;
    onPointerMove: (e: PointerEvent<HTMLElement>) => void;
    onPointerUp: (e: PointerEvent<HTMLElement>) => void;
    onPointerCancel: (e: PointerEvent<HTMLElement>) => void;
  };
}

interface TravelOptions {
  duration?: number;
  ease?: (t: number) => number;
}

export interface ChainRange {
  first: number;
  last: number;
}
const within = ({ first, last }: ChainRange, seq: number) => Math.min(last, Math.max(first, seq));

export function useChainCamera(
  /** The entries that can be looked at. */
  range: ChainRange,
  initial: number,
  /** Called when a movement started by the visitor comes to rest. */
  onSettle: (seq: number) => void,
): ChainCamera {
  const { first, last } = range;
  const start = within(range, initial);
  const stageRef = useRef<HTMLDivElement>(null);
  const position = useRef(start);
  const frame = useRef(0);
  const interrupt = useRef<(() => void) | null>(null);
  const drag = useRef<{ x: number; from: number; step: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const settle = useRef(onSettle);
  const [seq, setSeq] = useState(start);
  const [fast, setFast] = useState(false);

  useEffect(() => {
    settle.current = onSettle;
  }, [onSettle]);

  // Not limited to the range: a check can end at an entry that arrived a moment ago and that the
  // page has not drawn yet.
  const place = useCallback((next: number) => {
    position.current = next;
    write(stageRef.current, next);
    setSeq(Math.round(next));
  }, []);

  const stop = useCallback(() => {
    cancelAnimationFrame(frame.current);
    interrupt.current?.();
    interrupt.current = null;
    setFast(false);
  }, []);

  const jump = useCallback(
    (to: number) => {
      stop();
      place(to);
    },
    [place, stop],
  );

  const travel = useCallback(
    (to: number, { duration = 420, ease = easeOut }: TravelOptions = {}) => {
      stop();
      if (prefersReducedMotion()) {
        place(to);
        return Promise.resolve(true);
      }
      const from = position.current;
      return new Promise<boolean>((resolve) => {
        interrupt.current = () => resolve(false);
        let start: number | null = null;
        let before = now();
        const tick = (time: number) => {
          start ??= time;
          const t = Math.min(1, (time - start) / duration);
          const last = position.current;
          place(from + (to - from) * ease(t));
          const speed = Math.abs(position.current - last) / Math.max(1, time - before);
          before = time;
          setFast(t < 1 && speed > READABLE_SPEED);
          if (t < 1) {
            frame.current = requestAnimationFrame(tick);
            return;
          }
          interrupt.current = null;
          resolve(true);
        };
        frame.current = requestAnimationFrame(tick);
      });
    },
    [place, stop],
  );

  // The variable is never a React style prop: a re-render would overwrite the exact position with
  // the last one React knew about and make the movement stutter.
  useLayoutEffect(() => {
    write(stageRef.current, position.current);
  }, []);
  useEffect(() => stop, [stop]);

  const dragHandlers = useMemo<ChainCamera['dragHandlers']>(() => {
    const end = () => {
      const current = drag.current;
      drag.current = null;
      if (!current?.moved) return;
      const target = Math.round(position.current);
      void travel(target, { duration: 260 }).then((done) => done && settle.current(target));
    };
    return {
      onPointerDown: (e) => {
        if (e.button !== 0) return;
        dragged.current = false;
        // One block per this many pixels: the spacing on screen of the blocks in the middle.
        const step = Math.max(120, Math.min(230, e.currentTarget.clientWidth / 3));
        drag.current = { x: e.clientX, from: position.current, step, moved: false };
      },
      onPointerMove: (e) => {
        const current = drag.current;
        if (!current) return;
        const distance = e.clientX - current.x;
        if (!current.moved) {
          if (Math.abs(distance) < DRAG_THRESHOLD) return;
          current.moved = true;
          dragged.current = true;
          stop();
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        place(within({ first, last }, current.from - distance / current.step));
      },
      onPointerUp: end,
      onPointerCancel: end,
    };
  }, [first, last, place, stop, travel]);

  const wasDragged = useCallback(() => {
    const was = dragged.current;
    dragged.current = false;
    return was;
  }, []);

  return { stageRef, seq, fast, travel, jump, wasDragged, dragHandlers };
}
