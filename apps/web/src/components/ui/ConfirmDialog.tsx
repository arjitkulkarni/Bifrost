import { useState, type ReactNode } from 'react';
import { AlertDialog as Radix } from 'radix-ui';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/api';
import { Button } from './Button';
import { OVERLAY_CLASS } from './Dialog';
import { useOpener } from './useOpener';

export interface ConfirmDialogProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactNode;
  /** A question naming the thing affected: "Revoke the key ci-nightly?" */
  title: ReactNode;
  /** What will happen, and whether it can be undone. */
  description: ReactNode;
  /** The action itself ("Revoke key"), never "OK". */
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  /** The dialog stays open with a spinner until this settles, and shows the error if it fails. */
  onConfirm: () => void | Promise<unknown>;
}

/** Asks before something destructive. Cancel has focus first, and clicking outside does nothing. */
export function ConfirmDialog({
  open: controlledOpen,
  onOpenChange,
  trigger,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'danger',
  onConfirm,
}: ConfirmDialogProps) {
  const [localOpen, setLocalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = controlledOpen ?? localOpen;
  const focus = useOpener(Boolean(trigger));

  const setOpen = (next: boolean) => {
    if (busy) return;
    setError(null);
    setLocalOpen(next);
    onOpenChange?.(next);
  };

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      setLocalOpen(false);
      onOpenChange?.(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Radix.Root open={open} onOpenChange={setOpen}>
      {trigger && <Radix.Trigger asChild>{trigger}</Radix.Trigger>}
      <Radix.Portal>
        <Radix.Overlay className={cn(OVERLAY_CLASS, 'grid place-items-center overflow-y-auto p-4')}>
          <Radix.Content
            {...focus}
            className="w-full max-w-md rounded-xl border border-line bg-surface p-5 shadow-pop outline-none data-[state=closed]:animate-pop-out data-[state=open]:animate-pop-in sm:p-6"
          >
            <Radix.Title className="text-lg leading-7 font-semibold">{title}</Radix.Title>
            <Radix.Description className="mt-1.5 text-sm text-ink-4">
              {description}
            </Radix.Description>
            {error && (
              <p role="alert" className="mt-4 text-sm text-danger-fg">
                {error}
              </p>
            )}
            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <Radix.Cancel asChild>
                <Button>{cancelLabel}</Button>
              </Radix.Cancel>
              <Button
                variant="primary"
                loading={busy}
                onClick={() => void confirm()}
                // Solid red is kept for this one button: the last step before it happens.
                className={cn(
                  tone === 'danger' &&
                    'bg-danger-fg text-surface hover:bg-[color-mix(in_oklab,var(--bf-danger-fg)_86%,var(--bf-ink))]',
                )}
              >
                {confirmLabel}
              </Button>
            </div>
          </Radix.Content>
        </Radix.Overlay>
      </Radix.Portal>
    </Radix.Root>
  );
}
