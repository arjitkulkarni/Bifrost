import { useEffect, useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Button, CopyButton } from '@/components/ui';
import './secret.css';

export interface SecretCardProps {
  /** What the secret is for, e.g. "signing secret". */
  what: string;
  secret: string;
  /** What to do with it. */
  hint: string;
}

/**
 * Shows a new secret once. It stays covered until asked for, because the moment a key is created
 * is often a moment when someone else can see the screen, and it only enters the page then.
 */
export function SecretCard({ what, secret, hint }: SecretCardProps) {
  const [open, setOpen] = useState(false);
  const back = useRef<HTMLDivElement>(null);

  // The button that was pressed turns away, so focus moves to what it revealed.
  useEffect(() => {
    if (open) back.current?.focus({ preventScroll: true });
  }, [open]);

  return (
    <div className="secret-scene">
      <div className="secret-card" data-open={open || undefined}>
        <div
          className="secret-side secret-front flex flex-col items-center justify-center gap-3 p-4 text-center"
          inert={open}
        >
          <p className="max-w-[36ch] text-sm text-balance text-ink-3">
            The {what} is shown once, here. You cannot come back for it later.
          </p>
          <Button variant="primary" icon={<KeyRound aria-hidden />} onClick={() => setOpen(true)}>
            Show the {what}
          </Button>
        </div>
        <div
          ref={back}
          tabIndex={-1}
          role="group"
          aria-label={`The ${what}`}
          className="secret-side secret-back flex flex-col justify-between gap-3 p-4 outline-none"
          inert={!open}
        >
          {open && (
            <>
              <code className="text-sm leading-6 break-all text-ink select-all">{secret}</code>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="min-w-0 flex-1 basis-48 text-[0.8125rem] leading-5 text-ink-muted">
                  {hint}
                </p>
                <CopyButton value={secret} what={what} variant="primary">
                  Copy
                </CopyButton>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
