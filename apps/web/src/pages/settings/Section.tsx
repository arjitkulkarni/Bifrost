import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface SectionProps {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * One topic on a settings tab: what it is on the left, the controls on the right. The line above
 * separates it from the one before, so the first one on a tab has none.
 */
export function Section({ title, description, children, className }: SectionProps) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cn(
        'grid gap-x-10 gap-y-4 border-t border-line py-7 first:border-t-0 first:pt-2 lg:grid-cols-[17rem_minmax(0,1fr)]',
        className,
      )}
    >
      <div>
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {description && (
          <div className="mt-1 max-w-[52ch] text-sm leading-6 text-ink-muted">{description}</div>
        )}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

/** Name and value pairs separated by hairlines. Use inside a `<dl>`. */
export function FactRow({ name, children }: { name: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-x-6 gap-y-0.5 border-b border-line py-2.5 text-sm first:pt-0 last:border-b-0 last:pb-0 sm:grid-cols-[13rem_minmax(0,1fr)] sm:items-baseline">
      <dt className="text-ink-muted">{name}</dt>
      <dd className="min-w-0 text-ink-2 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}
