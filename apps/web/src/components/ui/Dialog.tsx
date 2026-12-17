import type { ComponentProps, ReactNode } from 'react';
import { X } from 'lucide-react';
import { Dialog as Radix } from 'radix-ui';
import { cn } from '@/lib/cn';
import { IconButton } from './IconButton';
import { useOpener } from './useOpener';

const SIZES = { sm: 'max-w-md', md: 'max-w-lg', lg: 'max-w-3xl' } as const;

export const OVERLAY_CLASS =
  'fixed inset-0 z-50 bg-(--bf-overlay) data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out';

export interface DialogProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Element that opens the dialog. Omit when `open` is controlled elsewhere. */
  trigger?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  size?: keyof typeof SIZES;
  /** Buttons, right-aligned and always visible below the scrolling body. */
  footer?: ReactNode;
  children?: ReactNode;
  /** Passed to Radix, e.g. to choose what receives focus on open or close. */
  onOpenAutoFocus?: ComponentProps<typeof Radix.Content>['onOpenAutoFocus'];
  onCloseAutoFocus?: ComponentProps<typeof Radix.Content>['onCloseAutoFocus'];
}

/** Modal dialog. Traps focus, closes on Escape and returns focus to whatever opened it. */
export function Dialog({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  size = 'md',
  footer,
  children,
  onOpenAutoFocus,
  onCloseAutoFocus,
}: DialogProps) {
  const focus = useOpener(Boolean(trigger), onOpenAutoFocus, onCloseAutoFocus);
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <Radix.Trigger asChild>{trigger}</Radix.Trigger>}
      <Radix.Portal>
        <Radix.Overlay className={cn(OVERLAY_CLASS, 'grid place-items-center overflow-y-auto p-4')}>
          <Radix.Content
            {...focus}
            {...(description ? {} : { 'aria-describedby': undefined })}
            className={cn(
              'relative flex max-h-[calc(100dvh-2rem)] w-full flex-col rounded-xl border border-line bg-surface shadow-pop outline-none',
              'data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out',
              SIZES[size],
            )}
          >
            <header className="px-5 pt-5 pr-14 sm:px-6">
              <Radix.Title className="text-lg leading-7 font-semibold">{title}</Radix.Title>
              {description && (
                <Radix.Description className="mt-1 text-sm text-ink-muted">
                  {description}
                </Radix.Description>
              )}
            </header>
            {children && (
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">{children}</div>
            )}
            {footer && (
              <footer className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-4 sm:px-6">
                {footer}
              </footer>
            )}
            <Radix.Close asChild>
              <IconButton label="Close" size="sm" className="absolute top-4 right-4">
                <X aria-hidden />
              </IconButton>
            </Radix.Close>
          </Radix.Content>
        </Radix.Overlay>
      </Radix.Portal>
    </Radix.Root>
  );
}

/** Wrap a footer button in this to close the dialog without extra state. */
export const DialogClose = ({ children }: { children: ReactNode }) => (
  <Radix.Close asChild>{children}</Radix.Close>
);
