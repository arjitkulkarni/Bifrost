import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router';
import { cn } from '@/lib/cn';

export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Link above the title to the list this page came from. */
  back?: { to: string; label: string };
  /** Badges or facts on one line under the title. */
  meta?: ReactNode;
  className?: string;
}

/** The top of every app page. Holds the page's only h1, which receives focus after navigation. */
export function PageHeader({
  title,
  description,
  actions,
  back,
  meta,
  className,
}: PageHeaderProps) {
  return (
    <header
      className={cn('mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4', className)}
    >
      <div className="min-w-0 max-w-3xl flex-1 basis-72">
        {back && (
          <Link
            to={back.to}
            className="mb-2 inline-flex items-center gap-1.5 text-sm font-medium text-ink-muted hover:text-ink"
          >
            <ArrowLeft aria-hidden className="size-3.5" />
            {back.label}
          </Link>
        )}
        <h1 tabIndex={-1} className="display-title text-[1.75rem] outline-none sm:text-[2rem]">
          {title}
        </h1>
        {description && <p className="mt-2 max-w-[68ch] text-ink-4">{description}</p>}
        {meta && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink-muted">
            {meta}
          </div>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
