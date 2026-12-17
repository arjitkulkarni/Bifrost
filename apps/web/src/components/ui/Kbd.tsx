import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/** A key on the keyboard. */
export const Kbd = ({ children, className }: { children: ReactNode; className?: string }) => (
  <kbd
    className={cn(
      'inline-flex h-5 min-w-5 items-center justify-center rounded border border-line bg-surface-2 px-1 font-sans text-2xs font-medium text-ink-muted',
      className,
    )}
  >
    {children}
  </kbd>
);

/** "⌘" on Apple devices, "Ctrl" elsewhere. */
export const MOD_KEY = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
