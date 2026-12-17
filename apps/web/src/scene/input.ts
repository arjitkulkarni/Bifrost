/**
 * Pointer handling. A press becomes a drag after a few pixels, otherwise it is a tap. Touch only
 * orbits sideways: the host sets `touch-action: pan-y`, so a vertical swipe scrolls the page and
 * arrives here as a cancel.
 */
export interface PointerHandlers {
  /** Position in CSS pixels relative to the host, or null when the pointer leaves. */
  hover(at: [number, number] | null, touch: boolean): void;
  drag(dx: number, dy: number, seconds: number): void;
  dragging(active: boolean): void;
  tap(at: [number, number], touch: boolean): void;
}

const SLOP = 5;

export function listenToPointer(host: HTMLElement, on: PointerHandlers): () => void {
  let pressed: { id: number; x: number; y: number; time: number; moved: boolean } | null = null;
  const local = (e: PointerEvent): [number, number] => {
    const box = host.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  };
  const isTouch = (e: PointerEvent) => e.pointerType !== 'mouse';
  /** Controls drawn over the scene get their own clicks; the parts behind them must not. */
  const onControls = (e: PointerEvent) =>
    e.target instanceof Element && !!e.target.closest('[data-scene-controls]');

  const down = (e: PointerEvent) => {
    if (e.button !== 0 || pressed || onControls(e)) return;
    pressed = { id: e.pointerId, x: e.clientX, y: e.clientY, time: e.timeStamp, moved: false };
  };
  const move = (e: PointerEvent) => {
    if (pressed && pressed.id === e.pointerId) {
      const dx = e.clientX - pressed.x;
      const dy = e.clientY - pressed.y;
      if (!pressed.moved) {
        if (Math.hypot(dx, dy) < SLOP) return;
        pressed.moved = true;
        host.setPointerCapture(e.pointerId);
        on.hover(null, isTouch(e));
        on.dragging(true);
      }
      on.drag(dx, isTouch(e) ? 0 : dy, (e.timeStamp - pressed.time) / 1000);
      Object.assign(pressed, { x: e.clientX, y: e.clientY, time: e.timeStamp });
      return;
    }
    if (!isTouch(e) && !onControls(e)) on.hover(local(e), false);
  };
  const up = (e: PointerEvent) => {
    if (!pressed || pressed.id !== e.pointerId) return;
    const { moved, time } = pressed;
    pressed = null;
    if (!moved) {
      on.tap(local(e), isTouch(e));
      return;
    }
    // A pause before letting go means "leave it here", so it must not coast.
    if (e.timeStamp - time > 90) on.drag(0, 0, 1);
    on.dragging(false);
  };
  const cancel = (e: PointerEvent) => {
    if (!pressed || pressed.id !== e.pointerId) return;
    if (pressed.moved) on.dragging(false);
    pressed = null;
  };
  const leave = () => {
    if (!pressed) on.hover(null, false);
  };

  const events = {
    pointerdown: down,
    pointermove: move,
    pointerup: up,
    pointercancel: cancel,
    pointerleave: leave,
  };
  for (const [name, fn] of Object.entries(events)) host.addEventListener(name, fn as EventListener);
  return () => {
    for (const [name, fn] of Object.entries(events)) {
      host.removeEventListener(name, fn as EventListener);
    }
  };
}
