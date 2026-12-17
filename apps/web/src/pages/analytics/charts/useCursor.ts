import { useState, type FocusEvent, type KeyboardEvent, type PointerEvent } from 'react';

/**
 * The active mark of a chart. A chart is one tab stop: arrow keys, Home and End move between the
 * marks, Escape lets go. Pointer and keyboard set the same index, so both see the same tooltip.
 * A tap keeps its tooltip open until the next tap elsewhere.
 */
export function useCursor(count: number, start: 'first' | 'last' = 'first') {
  const [raw, setIndex] = useState<number | null>(null);
  const index = raw !== null && raw < count ? raw : null;

  const onKeyDown = (e: KeyboardEvent) => {
    const at = index ?? (start === 'last' ? count : -1);
    const moves: Record<string, number | null> = {
      ArrowRight: Math.min(count - 1, at + 1),
      ArrowDown: Math.min(count - 1, at + 1),
      ArrowLeft: Math.max(0, at - 1),
      ArrowUp: Math.max(0, at - 1),
      Home: 0,
      End: count - 1,
      Escape: null,
    };
    if (count === 0 || !(e.key in moves)) return;
    e.preventDefault();
    setIndex(moves[e.key] ?? null);
  };

  return {
    index,
    setIndex,
    /** Spread on the focusable element around the marks. */
    handlers: {
      tabIndex: 0,
      onKeyDown,
      // Focus by pointer already has a position. Only the keyboard needs a place to start.
      onFocus: (e: FocusEvent) => {
        if (count > 0 && e.currentTarget.matches(':focus-visible'))
          setIndex((i) => i ?? (start === 'last' ? count - 1 : 0));
      },
      onBlur: () => setIndex(null),
      onPointerLeave: (e: PointerEvent) => {
        if (e.pointerType !== 'touch') setIndex(null);
      },
    },
  };
}
