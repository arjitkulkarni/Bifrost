import type { ReactNode } from 'react';
import { CircleAlert, Info, TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/cn';

const LOOK = {
  info: { icon: Info, box: 'border-line', mark: 'text-ink-muted' },
  warning: {
    icon: TriangleAlert,
    box: 'border-transparent bg-warning-tint',
    mark: 'text-warning-fg',
  },
  danger: { icon: CircleAlert, box: 'border-transparent bg-danger-tint', mark: 'text-danger-fg' },
} as const;

export interface NoticeProps {
  tone?: keyof typeof LOOK;
  title?: ReactNode;
  children?: ReactNode;
  /** Buttons or links under the text. */
  actions?: ReactNode;
  /** `alert` for something that has just gone wrong, so that it is read out. */
  role?: 'alert' | 'status';
  className?: string;
}

/** One thing the reader has to know before they go on. */
export function Notice({ tone = 'info', title, children, actions, role, className }: NoticeProps) {
  const { icon: Icon, box, mark } = LOOK[tone];
  return (
    <div
      role={role}
      className={cn('flex gap-3 rounded-md border px-3.5 py-3 text-sm leading-6', box, className)}
    >
      <Icon aria-hidden className={cn('mt-1 size-4 shrink-0', mark)} />
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere] text-ink-3">
        {title && <p className="font-semibold text-ink">{title}</p>}
        {children}
        {actions && <div className="mt-3 flex flex-wrap gap-2">{actions}</div>}
      </div>
    </div>
  );
}
