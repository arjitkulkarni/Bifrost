import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import type { Tone } from './Badge';

const TEXT: Record<Tone, string> = {
  neutral: 'text-ink',
  accent: 'text-accent-fg',
  success: 'text-success-fg',
  danger: 'text-danger-fg',
  warning: 'text-warning-fg',
  orange: 'text-orange-fg',
  purple: 'text-purple-fg',
  teal: 'text-teal-fg',
};

const FILL: Record<Tone, string> = {
  neutral: 'bg-ink-muted',
  accent: 'bg-accent',
  success: 'bg-success-strong',
  danger: 'bg-danger',
  warning: 'bg-warning',
  orange: 'bg-orange',
  purple: 'bg-purple',
  teal: 'bg-teal',
};

export interface StatProps {
  label: ReactNode;
  /** Already formatted. Pass `EMPTY` from lib/format when there is no data, never 0. */
  value: ReactNode;
  /** Unit or denominator in quieter type after the value, e.g. "of 12". */
  suffix?: ReactNode;
  /** One line of context under the value. */
  hint?: ReactNode;
  tone?: Tone;
  className?: string;
}

/** One number with its label. Put several inside a `<dl>`; borders are up to the group. */
export function Stat({ label, value, suffix, hint, tone = 'neutral', className }: StatProps) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd
        className={cn('nums mt-1 text-2xl leading-8 font-semibold tracking-[-0.02em]', TEXT[tone])}
      >
        {value}
        {suffix && (
          <span className="ml-1.5 text-sm font-normal tracking-normal text-ink-muted">
            {suffix}
          </span>
        )}
      </dd>
      {hint && <dd className="mt-0.5 text-[0.8125rem] text-ink-muted">{hint}</dd>}
    </div>
  );
}

export interface ProgressBarProps {
  /** Null shows activity without a known amount. */
  value: number | null;
  max?: number;
  /** Accessible name, e.g. "Checks completed". */
  label: string;
  tone?: Tone;
  size?: 'sm' | 'md';
  className?: string;
}

export function ProgressBar({
  value,
  max = 100,
  label,
  tone = 'accent',
  size = 'md',
  className,
}: ProgressBarProps) {
  const percent = value === null || max <= 0 ? 0 : Math.min(100, Math.max(0, (value / max) * 100));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value ?? undefined}
      className={cn(
        'w-full overflow-hidden rounded-full bg-surface-3',
        size === 'sm' ? 'h-1' : 'h-1.5',
        className,
      )}
    >
      {value === null ? (
        <div className={cn('h-full w-2/5 animate-progress rounded-full', FILL[tone])} />
      ) : (
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-250 ease-out-soft',
            FILL[tone],
          )}
          style={{ width: `${percent}%` }}
        />
      )}
    </div>
  );
}
