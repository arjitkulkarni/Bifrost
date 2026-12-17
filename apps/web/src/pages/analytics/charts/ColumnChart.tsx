import type { PointerEvent } from 'react';
import { cn } from '@/lib/cn';
import { useWidth } from '../../projects/useWidth';
import { ChartTooltip } from './ChartTooltip';
import { columnPath, countTicks } from './scale';
import { useCursor } from './useCursor';

export interface Series {
  label: string;
  /** Fill class of the bar segment. */
  fill: string;
  /** Background class of the key in the tooltip. */
  swatch: string;
  /** Drawn as an outline: something that has no result. */
  hollow?: boolean;
}

export interface Column {
  /** Text under the axis. */
  tick: string;
  /** Heading of the tooltip, and what screen readers hear first. */
  title: string;
  /** One value per series. */
  values: readonly number[];
}

interface ColumnChartProps {
  /** What the chart shows, for screen readers. */
  label: string;
  series: readonly Series[];
  columns: readonly Column[];
  /** The chart grows past this when its panel has room to spare. */
  minHeight?: number;
  /** Print each total on its column and leave the axis out. For a handful of columns. */
  valueLabels?: boolean;
  /** Put each tick at the lower edge of its column: the columns are intervals on a scale. */
  intervals?: boolean;
  /** A dashed line at a position on the x axis, in columns (2.5 = middle of the third). */
  marker?: { at: number; label: string };
  /** Which end the keyboard starts from: the newest for time, the lowest for a distribution. */
  start?: 'first' | 'last';
}

const TOP = 22;
const BOTTOM = 24;
const GAP = 2;

/** Stacked columns over a shared baseline, with a crosshair band and one tooltip per column. */
export function ColumnChart({
  label,
  series,
  columns,
  minHeight = 220,
  valueLabels = false,
  intervals = false,
  marker,
  start = 'first',
}: ColumnChartProps) {
  const [ref, width, measured] = useWidth<HTMLDivElement>();
  const height = Math.max(minHeight, measured);
  const cursor = useCursor(columns.length, start);
  const totals = columns.map((c) => c.values.reduce((a, b) => a + b, 0));
  const ticks = countTicks(Math.max(...totals, 0));
  const top = valueLabels ? Math.max(1, ...totals) : ticks.at(-1)!;

  const left = valueLabels ? 0 : 24;
  const plot = height - TOP - BOTTOM;
  const base = TOP + plot;
  const band = (width - left) / Math.max(1, columns.length);
  const bar = Math.min(24, Math.max(3, band * 0.62));
  const y = (value: number) => base - (value / top) * plot;
  const centre = (i: number) => left + (i + 0.5) * band;

  // As many tick labels as fit. Dates count from the newest, a scale counts from zero.
  const longest = Math.max(...columns.map((c) => c.tick.length), 1) * 6.4 + 14;
  const every = Math.max(1, Math.ceil(longest / band));
  const named = (i: number) => (intervals ? i : columns.length - 1 - i) % every === 0;

  const active = cursor.index;
  const activeColumn = active === null ? null : columns[active]!;
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((e.clientX - box.left - left) / band);
    cursor.setIndex(i >= 0 && i < columns.length ? i : null);
  };
  return (
    <div
      ref={ref}
      role="group"
      aria-roledescription="chart"
      aria-label={`${label} Use the arrow keys to read the columns.`}
      className="relative flex-1 outline-offset-4"
      style={{ minHeight }}
      {...cursor.handlers}
      onPointerMove={point}
      onPointerDown={point}
    >
      {/* Out of the flow: a drawing that follows its box must not also hold the box open. */}
      <svg
        aria-hidden
        width={width}
        height={height}
        className="absolute inset-0 touch-pan-y overflow-visible"
      >
        {!valueLabels &&
          ticks.map((t) => (
            <g key={t}>
              <line x1={left} x2={width} y1={y(t)} y2={y(t)} stroke="var(--bf-chart-grid)" />
              <text
                x={left - 8}
                y={y(t)}
                dy="0.32em"
                textAnchor="end"
                className="nums fill-(--bf-chart-axis) text-xs"
              >
                {t}
              </text>
            </g>
          ))}
        {active !== null && (
          <rect
            x={left + active * band}
            y={TOP - 4}
            width={band}
            height={plot + 4}
            rx={3}
            className="fill-accent-dim"
          />
        )}
        {columns.map((column, i) => {
          let sum = 0;
          const parts = column.values.map((value, s) => {
            const foot = y(sum);
            sum += value;
            return { value, s, y: y(sum), height: foot - y(sum) };
          });
          const last = parts.findLastIndex((p) => p.value > 0);
          const x = centre(i) - bar / 2;
          return (
            <g key={column.title}>
              {parts.map((p) => {
                if (p.value === 0) return null;
                const { fill, hollow } = series[p.s]!;
                // The gap that separates two segments is taken from the lower one's top edge.
                const trim = p.s === last ? 0 : GAP;
                const inset = hollow ? 0.75 : 0;
                return (
                  <path
                    key={p.s}
                    d={columnPath(
                      x + inset,
                      p.y + trim + inset,
                      bar - inset * 2,
                      Math.max(1, p.height - trim - inset * 2),
                      p.s === last ? 4 : 1,
                    )}
                    className={cn(fill, hollow && 'stroke-ink-muted')}
                    strokeWidth={hollow ? 1.5 : undefined}
                  />
                );
              })}
              {valueLabels && (
                <text
                  x={centre(i)}
                  y={y(totals[i]!) - 7}
                  textAnchor="middle"
                  className="nums fill-ink-2 text-xs font-medium"
                >
                  {totals[i]}
                </text>
              )}
              {named(i) && (
                <text
                  x={centre(i) - (intervals ? band / 2 : 0)}
                  y={height - 6}
                  textAnchor="middle"
                  className="nums fill-(--bf-chart-axis) text-xs"
                >
                  {column.tick}
                </text>
              )}
            </g>
          );
        })}
        <line
          x1={left}
          x2={width}
          y1={base}
          y2={base}
          stroke="var(--bf-chart-axis)"
          opacity={0.5}
        />
        {marker && (
          <g>
            <line
              x1={left + marker.at * band}
              x2={left + marker.at * band}
              y1={12}
              y2={base}
              strokeWidth={1.5}
              strokeDasharray="6 4"
              className="stroke-ink-muted"
            />
            <text
              x={left + marker.at * band + (marker.at > columns.length * 0.6 ? -7 : 7)}
              y={12}
              dy="0.32em"
              textAnchor={marker.at > columns.length * 0.6 ? 'end' : 'start'}
              className="fill-ink-3 text-xs font-medium"
            >
              {marker.label}
            </text>
          </g>
        )}
      </svg>
      {activeColumn && active !== null && (
        <ChartTooltip
          x={centre(active)}
          y={y(totals[active]!)}
          width={width}
          title={activeColumn.title}
          rows={
            series.length === 1
              ? [{ label: series[0]!.label, value: activeColumn.values[0] }]
              : series.map((s, i) => ({
                  label: s.label,
                  value: activeColumn.values[i],
                  key: s.swatch,
                }))
          }
        />
      )}
      <p className="sr-only" aria-live="polite">
        {activeColumn &&
          `${activeColumn.title}: ${series
            .map((s, i) => `${activeColumn.values[i]} ${s.label.toLowerCase()}`)
            .join(', ')}`}
      </p>
    </div>
  );
}
