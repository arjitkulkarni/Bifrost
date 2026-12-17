import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** About as long as the closing animation, so focus does not move under a dialog still in view. */
const AFTER_CLOSE_MS = 180;

/** The control a person would go back to. A menu item is gone by then, its menu button is not. */
function openerOf(element: Element | null): HTMLElement | null {
  const button = element?.closest('[role="menu"]')?.getAttribute('aria-labelledby');
  return button ? document.getElementById(button) : (element as HTMLElement | null);
}

/** Focus is nowhere, or in a dialog that has closed and is only still there to fade out. */
function isLost(element: Element | null) {
  return (
    element === document.body ||
    element?.closest('[role="dialog"], [role="alertdialog"]')?.getAttribute('data-state') ===
      'closed'
  );
}

/**
 * Puts focus back after a dialog that is opened from state. Radix returns it to a dialog's own
 * trigger, but without one, or when the dialog deleted the row its trigger was in, focus falls to
 * the page and a keyboard user starts again from the top. `fallback` is where to go in that case.
 */
export function useReturnFocus(open: boolean, fallback: RefObject<HTMLElement | null>) {
  const opener = useRef<HTMLElement | null>(null);
  // Before paint, because the dialog takes focus right after.
  useLayoutEffect(() => {
    if (open) opener.current = openerOf(document.activeElement);
  }, [open]);

  useEffect(() => {
    if (open || !opener.current) return;
    const timer = setTimeout(() => {
      // A button can also be there and disabled, for example because there is nothing left to save.
      const usable = opener.current?.isConnected && !opener.current.matches(':disabled');
      const target = usable ? opener.current : fallback.current;
      opener.current = null;
      // Someone who already moved on stays where they are.
      if (isLost(document.activeElement)) target?.focus();
    }, AFTER_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [open, fallback]);
}
