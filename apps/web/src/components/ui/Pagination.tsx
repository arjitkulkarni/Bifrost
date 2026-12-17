import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/cn';
import { formatNumber } from '@/lib/format';
import { IconButton } from './IconButton';

export interface PaginationProps {
  /** 1-based, as in the API's `Paginated<T>`. */
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  /** Plural noun for the summary: "1 to 20 of 64 releases". */
  noun?: string;
  className?: string;
}

/** Renders the count alone when everything fits on one page. */
export function Pagination({
  page,
  pageSize,
  total,
  onPageChange,
  noun = 'results',
  className,
}: PaginationProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  return (
    <nav
      aria-label="Pagination"
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 text-sm text-ink-muted',
        className,
      )}
    >
      <p role="status" className="nums">
        {pages === 1
          ? `${formatNumber(total)} ${noun}`
          : `${formatNumber(first)} to ${formatNumber(last)} of ${formatNumber(total)} ${noun}`}
      </p>
      {pages > 1 && (
        <div className="flex items-center gap-1">
          <IconButton
            label="Previous page"
            size="sm"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            <ChevronLeft aria-hidden />
          </IconButton>
          <span className="nums px-1">
            Page {page} of {pages}
          </span>
          <IconButton
            label="Next page"
            size="sm"
            disabled={page >= pages}
            onClick={() => onPageChange(page + 1)}
          >
            <ChevronRight aria-hidden />
          </IconButton>
        </div>
      )}
    </nav>
  );
}
