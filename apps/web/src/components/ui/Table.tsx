import type { ComponentPropsWithRef } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { cn } from '@/lib/cn';

/**
 * Table parts. `Table` owns the sideways scroll, so wide tables never make the page itself scroll
 * on a phone; it is focusable so that the scroll also works from the keyboard.
 */

export interface TableProps extends ComponentPropsWithRef<'table'> {
  /** Describes the table to screen readers, e.g. "Pull requests". */
  label: string;
  wrapperClassName?: string;
}

export function Table({ label, className, wrapperClassName, ...props }: TableProps) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className={cn('relative w-full overflow-x-auto -outline-offset-2', wrapperClassName)}
    >
      <table className={cn('w-full border-collapse text-left text-sm', className)} {...props} />
    </div>
  );
}

export const THead = ({ className, ...props }: ComponentPropsWithRef<'thead'>) => (
  <thead className={cn('border-b border-line bg-surface-2', className)} {...props} />
);

export const TBody = ({ className, ...props }: ComponentPropsWithRef<'tbody'>) => (
  <tbody className={cn('divide-y divide-line', className)} {...props} />
);

export interface TRProps extends ComponentPropsWithRef<'tr'> {
  /** Hover feedback for rows that contain a link to details. */
  interactive?: boolean;
  selected?: boolean;
}

export const TR = ({ className, interactive, selected, ...props }: TRProps) => (
  <tr
    data-selected={selected || undefined}
    className={cn(
      'data-selected:bg-accent-dim',
      interactive && 'transition-colors duration-150 hover:bg-surface-2',
      className,
    )}
    {...props}
  />
);

type Align = 'left' | 'right' | 'center';
const ALIGN: Record<Align, string> = {
  left: 'text-left',
  right: 'text-right',
  center: 'text-center',
};

export interface THProps extends Omit<ComponentPropsWithRef<'th'>, 'align'> {
  align?: Align;
  /** Current sort direction of this column; null when another column is sorted. */
  sort?: 'asc' | 'desc' | null;
  /** Makes the header a sort button. */
  onSort?: () => void;
}

export function TH({ className, align = 'left', sort, onSort, children, ...props }: THProps) {
  const SortIcon = sort === 'asc' ? ArrowUp : sort === 'desc' ? ArrowDown : ChevronsUpDown;
  return (
    <th
      scope="col"
      aria-sort={sort === 'asc' ? 'ascending' : sort === 'desc' ? 'descending' : undefined}
      className={cn(
        'h-10 px-4 text-[0.8125rem] font-medium whitespace-nowrap text-ink-muted',
        ALIGN[align],
        className,
      )}
      {...props}
    >
      {onSort ? (
        <button
          type="button"
          onClick={onSort}
          className={cn(
            '-mx-1 inline-flex items-center gap-1 rounded px-1 py-0.5 hover:text-ink',
            sort && 'text-ink',
          )}
        >
          {children}
          <SortIcon aria-hidden className={cn('size-3.5', !sort && 'opacity-50')} />
        </button>
      ) : (
        children
      )}
    </th>
  );
}

export interface TDProps extends Omit<ComponentPropsWithRef<'td'>, 'align'> {
  align?: Align;
  /** Right-aligned tabular figures for columns of numbers. */
  numeric?: boolean;
}

export const TD = ({ className, align, numeric, ...props }: TDProps) => (
  <td
    className={cn(
      'px-4 py-3 align-middle text-ink-2',
      ALIGN[align ?? (numeric ? 'right' : 'left')],
      numeric && 'nums',
      className,
    )}
    {...props}
  />
);
