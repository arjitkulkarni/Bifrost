import type { ReactNode } from 'react';
import { Tooltip as Radix } from 'radix-ui';
import { InsideTooltip } from './IconButton';

export interface TooltipProps {
  /** Short text. It must add to the control, not hold information found nowhere else. */
  content: ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  /** One focusable element, so the tooltip also opens from the keyboard. */
  children: ReactNode;
}

/** Carries its own provider, so it works anywhere without set-up. */
export function Tooltip({ content, side = 'top', align = 'center', children }: TooltipProps) {
  return (
    <Radix.Provider delayDuration={350} disableHoverableContent>
      <Radix.Root>
        <InsideTooltip value={true}>
          <Radix.Trigger asChild>{children}</Radix.Trigger>
        </InsideTooltip>
        <Radix.Portal>
          <Radix.Content
            side={side}
            align={align}
            sideOffset={6}
            collisionPadding={8}
            className="z-50 max-w-72 rounded-md bg-ink px-2.5 py-1.5 text-xs text-surface data-[state=delayed-open]:animate-fade-in"
          >
            {content}
          </Radix.Content>
        </Radix.Portal>
      </Radix.Root>
    </Radix.Provider>
  );
}
