import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface TooltipRow {
  label: string;
  value: ReactNode;
  /** Background class of the line key. */
  key?: string;
}

interface ChartTooltipProps {
  /** Anchor in pixels, relative to the positioned chart box. */
  x: number;
  y: number;
  width: number;
  title: ReactNode;
  rows: readonly TooltipRow[];
  note?: ReactNode;
}

/**
 * Repeats, next to the pointer, what the table view also holds. The horizontal shift follows the
 * position in the chart, so the box never leaves it: flush left at the left edge, flush right at
 * the right edge.
 */
export function ChartTooltip({ x, y, width, title, rows, note }: ChartTooltipProps) {
  const share = Math.max(0, Math.min(1, x / Math.max(1, width)));
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute z-20 w-max max-w-64 rounded-md border border-line bg-surface px-3 py-2 text-[0.8125rem] shadow-pop"
      style={{ left: x, top: y - 8, transform: `translate(${-share * 100}%, -100%)` }}
    >
      <p className="font-medium text-ink">{title}</p>
      {rows.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {rows.map((row) => (
            <li key={row.label} className="flex items-center gap-2">
              {row.key && <span className={cn('h-0.5 w-3 shrink-0 rounded-full', row.key)} />}
              <span className="nums font-semibold text-ink">{row.value}</span>
              <span className="text-ink-muted">{row.label}</span>
            </li>
          ))}
        </ul>
      )}
      {note && <p className="mt-1 text-ink-muted">{note}</p>}
    </div>
  );
}
