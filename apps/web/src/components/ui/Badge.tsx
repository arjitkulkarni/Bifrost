import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export type Tone =
  'neutral' | 'accent' | 'success' | 'danger' | 'warning' | 'orange' | 'purple' | 'teal';

const TONES: Record<Tone, string> = {
  neutral: 'bg-surface-3 text-ink-3',
  accent: 'bg-accent-tint text-accent-fg',
  success: 'bg-success-tint text-success-fg',
  danger: 'bg-danger-tint text-danger-fg',
  warning: 'bg-warning-tint text-warning-fg',
  orange: 'bg-orange-tint text-orange-fg',
  purple: 'bg-purple-tint text-purple-fg',
  teal: 'bg-teal-tint text-teal-fg',
};

export interface BadgeProps {
  /** Colour carries meaning: use `neutral` unless the tone says something. */
  tone?: Tone;
  icon?: ReactNode;
  /** A dashed outline with no fill marks something that has no result yet. */
  dashed?: boolean;
  className?: string;
  title?: string;
  children: ReactNode;
}

export function Badge({
  tone = 'neutral',
  icon,
  dashed = false,
  className,
  title,
  children,
}: BadgeProps) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex h-6 items-center gap-1.5 rounded px-2 text-xs font-medium whitespace-nowrap [&_svg]:size-3.5 [&_svg]:shrink-0',
        dashed ? 'border border-dashed border-(--ui-control-line) text-ink-muted' : TONES[tone],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}
