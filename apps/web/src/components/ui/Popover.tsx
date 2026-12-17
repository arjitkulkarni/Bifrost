import type { ReactNode } from 'react';
import { Popover as Radix } from 'radix-ui';
import { cn } from '@/lib/cn';
import { FLOATING_CLASS } from './DropdownMenu';

export interface PopoverProps {
  /** A single button element. */
  trigger: ReactNode;
  /** Accessible name of the panel. */
  label: string;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'left' | 'right';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}

/** Non-modal panel for details or a few controls. Use DropdownMenu for lists of actions. */
export function Popover({
  trigger,
  label,
  align = 'end',
  side = 'bottom',
  open,
  onOpenChange,
  className,
  children,
}: PopoverProps) {
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      <Radix.Trigger asChild>{trigger}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          aria-label={label}
          align={align}
          side={side}
          sideOffset={6}
          collisionPadding={12}
          className={cn(FLOATING_CLASS, 'w-80 max-w-[calc(100vw-1.5rem)] p-4 text-sm', className)}
        >
          {children}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

export const PopoverClose = ({ children }: { children: ReactNode }) => (
  <Radix.Close asChild>{children}</Radix.Close>
);
