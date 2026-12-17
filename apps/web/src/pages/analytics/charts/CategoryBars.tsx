import type { PointerEvent } from 'react';
import type { AnalyticsOverviewDTO } from '@bifrost/shared';
import { cn } from '@/lib/cn';
import { formatPercent } from '@/lib/format';
import { useWidth } from '../../projects/useWidth';
import { ChartTooltip } from './ChartTooltip';
import { useCursor } from './useCursor';

export type CategoryRow = AnalyticsOverviewDTO['validation']['byCategory'][number] & {
  name: string;
};

/** Worst news in the middle, next to the quiet grey: red never touches amber or green. */
export const RESULT_SERIES = [
  { key: 'passed', label: 'Passed', fill: 'fill-success-strong', swatch: 'bg-success-strong' },
  { key: 'warning', label: 'Warning', fill: 'fill-warning', swatch: 'bg-warning' },
  {
    key: 'missing',
    label: 'No result',
    fill: 'fill-surface stroke-ink-muted',
    swatch: 'border-[1.5px] border-ink-muted',
  },
  { key: 'failed', label: 'Failed', fill: 'fill-danger', swatch: 'bg-danger' },
] as const;

const ROW = 34;
const BAR = 14;
const RATE = 44;
const GAP = 2;

/** One bar per kind of check, all on one count scale, with the pass rate at the end of the row. */
export function CategoryBars({ rows }: { rows: readonly CategoryRow[] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const cursor = useCursor(rows.length);
  const compact = width < 440;
  const rowHeight = compact ? ROW + 16 : ROW;
  const left = compact ? 0 : 132;
  const total = (r: CategoryRow) => r.passed + r.failed + r.warning + r.missing;
  const max = Math.max(1, ...rows.map(total));
  const unit = (width - left - RATE) / max;
  const active = cursor.index === null ? null : rows[cursor.index]!;
  const barY = (i: number) => i * rowHeight + (compact ? 22 : (ROW - BAR) / 2);

  const point = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((e.clientY - box.top) / rowHeight);
    cursor.setIndex(i >= 0 && i < rows.length ? i : null);
  };

  return (
    <div
      ref={ref}
      role="group"
      aria-roledescription="chart"
      aria-label="Check results by kind of check. Use the arrow keys to read the rows."
      className="relative outline-offset-4"
      {...cursor.handlers}
      onPointerMove={point}
      onPointerDown={point}
    >
      <svg
        aria-hidden
        width={width}
        height={rows.length * rowHeight}
        className="block touch-pan-y overflow-visible"
      >
        {rows.map((row, i) => {
          let at = left;
          return (
            <g key={row.category}>
              {i === cursor.index && (
                <rect
                  x={-6}
                  width={width + 12}
                  y={i * rowHeight + 1}
                  height={rowHeight - 2}
                  rx={4}
                  className="fill-accent-dim"
                />
              )}
              <text
                x={0}
                y={compact ? i * rowHeight + 13 : barY(i) + BAR / 2}
                dy={compact ? 0 : '0.32em'}
                className="fill-ink-3 text-[0.8125rem]"
              >
                {row.name}
              </text>
              {RESULT_SERIES.map((s) => {
                const value = row[s.key];
                if (value === 0) return null;
                const x = at;
                at += value * unit;
                const hollow = s.key === 'missing';
                const inset = hollow ? 0.75 : 0;
                return (
                  <rect
                    key={s.key}
                    x={x + inset}
                    y={barY(i) + inset}
                    width={Math.max(1.5, value * unit - GAP - inset * 2)}
                    height={BAR - inset * 2}
                    rx={2}
                    strokeWidth={hollow ? 1.5 : undefined}
                    className={s.fill}
                  />
                );
              })}
              <text
                x={width}
                y={barY(i) + BAR / 2}
                dy="0.32em"
                textAnchor="end"
                className={cn(
                  'nums text-[0.8125rem]',
                  row.rate === null ? 'fill-ink-muted' : 'fill-ink font-medium',
                )}
              >
                {row.rate === null ? 'none' : formatPercent(row.rate)}
              </text>
            </g>
          );
        })}
      </svg>
      {active && cursor.index !== null && (
        <ChartTooltip
          x={left + total(active) * unit * 0.5}
          y={barY(cursor.index)}
          width={width}
          title={active.name}
          rows={RESULT_SERIES.map((s) => ({
            label: s.label.toLowerCase(),
            value: active[s.key],
            key: s.key === 'missing' ? 'bg-ink-muted' : s.swatch,
          }))}
        />
      )}
      <p className="sr-only" aria-live="polite">
        {active &&
          `${active.name}: ${RESULT_SERIES.map((s) => `${active[s.key]} ${s.label.toLowerCase()}`).join(', ')}. Pass rate ${active.rate === null ? 'not available' : formatPercent(active.rate)}`}
      </p>
    </div>
  );
}
