import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface PanelProps {
  title?: ReactNode;
  description?: ReactNode;
  /** Buttons or links on the right of the header. */
  actions?: ReactNode;
  /** Pad the body (default). Turn off for tables and lists that run to the edge. */
  padded?: boolean;
  /** Heading level of `title`, to keep the page outline in order. */
  level?: 2 | 3;
  footer?: ReactNode;
  className?: string;
  bodyClassName?: string;
  id?: string;
  children?: ReactNode;
}

/** A titled region of a page: surface, hairline border, no shadow. */
export function Panel({
  title,
  description,
  actions,
  padded = true,
  level = 2,
  footer,
  className,
  bodyClassName,
  id,
  children,
}: PanelProps) {
  const titleId = useId();
  const Heading = `h${level}` as const;
  const hasHeader = Boolean(title || description || actions);
  return (
    <section
      id={id}
      aria-labelledby={title ? titleId : undefined}
      className={cn('min-w-0 overflow-hidden rounded-lg border border-line bg-surface', className)}
    >
      {hasHeader && (
        <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-3 sm:px-5">
          <div className="min-w-0 flex-1 basis-56">
            {title && (
              <Heading id={titleId} className="text-[0.9375rem] leading-6 font-semibold">
                {title}
              </Heading>
            )}
            {description && <p className="text-sm text-ink-muted">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={cn(padded && 'p-4 sm:p-5', bodyClassName)}>{children}</div>
      {footer && (
        <footer className="border-t border-line px-4 py-3 text-sm text-ink-muted sm:px-5">
          {footer}
        </footer>
      )}
    </section>
  );
}
