import type { ReactNode } from 'react';
import { FlaskConical, Server } from 'lucide-react';
import { cn } from '@/lib/cn';

/**
 * Says where the data under it comes from. Settings mixes both kinds, so every section states
 * its own. Dashed means sample, the same mark as the badge in the top bar.
 */
export function SourceNote({
  kind,
  children,
  className,
}: {
  kind: 'live' | 'sample';
  children: ReactNode;
  className?: string;
}) {
  const live = kind === 'live';
  const Icon = live ? Server : FlaskConical;
  return (
    <p
      className={cn(
        'flex gap-2.5 rounded-md border px-3 py-2 text-[0.8125rem] leading-5 text-ink-4',
        live ? 'border-line' : 'border-dashed border-(--ui-control-line)',
        className,
      )}
    >
      <Icon
        aria-hidden
        className={cn('mt-0.5 size-4 shrink-0', live ? 'text-success-fg' : 'text-ink-muted')}
      />
      <span>
        <strong className="font-semibold text-ink-2">{live ? 'Live' : 'Sample'}</strong> {children}
      </span>
    </p>
  );
}
