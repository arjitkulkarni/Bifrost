import { useRef } from 'react';

type FocusHandler = (event: Event) => void;

/** What opened the dialog. A menu item is gone by the time it closes; its menu button is not. */
function openerOf(element: Element | null): HTMLElement | null {
  const button = element?.closest('[role="menu"]')?.getAttribute('aria-labelledby');
  return button ? document.getElementById(button) : (element as HTMLElement | null);
}

/**
 * Focus handlers for a dialog's content. Radix returns focus to a dialog's own trigger, but one
 * that is opened from state has none, and a keyboard user would start again at the top of the page.
 * This remembers what had focus when the dialog opened and goes back there.
 */
export function useOpener(
  hasTrigger: boolean,
  onOpenAutoFocus?: FocusHandler,
  onCloseAutoFocus?: FocusHandler,
) {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: (event: Event) => {
      opener.current = openerOf(document.activeElement);
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      if (hasTrigger || event.defaultPrevented || !opener.current?.isConnected) return;
      event.preventDefault();
      opener.current.focus();
    },
  };
}
