import type { ReactNode } from 'react';
import { CircleX, RotateCw } from 'lucide-react';
import { errorMessage, isApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { Button } from './Button';

/** What a region shows when it has nothing, has failed, or is still loading. */

export interface EmptyStateProps {
  /** What is missing, in plain words: "No releases match these filters". */
  title: string;
  /** What to do about it. */
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
}

const STATE_CLASS = 'flex flex-col items-center px-4 py-12 text-center';

export function EmptyState({ title, description, icon, action, className }: EmptyStateProps) {
  return (
    <div className={cn(STATE_CLASS, className)}>
      {icon && (
        <div className="mb-3 text-ink-muted [&_svg]:size-6 [&_svg]:stroke-[1.5]">{icon}</div>
      )}
      <p className="font-medium text-ink">{title}</p>
      {description && <div className="mt-1 max-w-[46ch] text-sm text-ink-muted">{description}</div>}
      {action && <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

export interface ErrorStateProps {
  /** What could not be done: "Could not load this pull request". */
  title: string;
  /** The thrown value. API errors also print their code and request id, for bug reports. */
  error?: unknown;
  onRetry?: () => void;
  action?: ReactNode;
  className?: string;
}

export function ErrorState({ title, error, onRetry, action, className }: ErrorStateProps) {
  const reference = isApiError(error)
    ? [error.code, error.requestId && `request ${error.requestId}`].filter(Boolean).join(' · ')
    : null;
  return (
    <div role="alert" className={cn(STATE_CLASS, className)}>
      <CircleX aria-hidden className="mb-3 size-6 stroke-[1.5] text-danger-fg" />
      <p className="font-medium text-ink">{title}</p>
      {error !== undefined && (
        <p className="mt-1 max-w-[52ch] text-sm text-ink-muted">{errorMessage(error)}</p>
      )}
      {reference && <p className="mt-2 font-mono text-xs break-all text-ink-muted">{reference}</p>}
      {(onRetry || action) && (
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {onRetry && (
            <Button size="sm" onClick={onRetry} icon={<RotateCw aria-hidden />}>
              Try again
            </Button>
          )}
          {action}
        </div>
      )}
    </div>
  );
}

export interface SkeletonProps {
  className?: string;
  /** Draw this many text lines instead of one block. */
  lines?: number;
}

const BONE = 'animate-shimmer rounded bg-surface-3';

/** Placeholder the size of what is coming. Put `aria-busy` on the region that is loading. */
export function Skeleton({ className, lines }: SkeletonProps) {
  if (!lines) return <div aria-hidden className={cn('h-4', BONE, className)} />;
  return (
    <div aria-hidden className={cn('space-y-2.5', className)}>
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className={cn('h-3.5', BONE, i === lines - 1 && lines > 1 && 'w-3/5')} />
      ))}
    </div>
  );
}
