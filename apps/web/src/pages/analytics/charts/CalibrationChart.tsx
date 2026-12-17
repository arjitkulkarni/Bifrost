import { useMemo, useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router';
import type { AnalyticsOverviewDTO, ReleaseDTO } from '@bifrost/shared';
import { DEFAULT_POLICY } from '@/data/policy';
import { formatPercent, humanize } from '@/lib/format';
import { useWidth } from '../../projects/useWidth';
import { OUTCOME_LOOK } from '../../releases/outcomes';
import { stackReleases, wilson, type PlacedRelease } from '../stats';
import { ChartTooltip } from './ChartTooltip';
import { OutcomeMark } from './OutcomeMark';
import { useCursor } from './useCursor';

interface CalibrationChartProps {
  calibration: AnalyticsOverviewDTO['riskCalibration'];
  releases: readonly ReleaseDTO[];
}

const LEFT = 40;
const HEADER = 40;
const RATES = 168;
const BETWEEN = 34;
const FOOTER = 24;

// Sample releases were all merged under the default limits. A policy edited later does not move them.
const { moderate, high, critical } = DEFAULT_POLICY.bands;
const EDGES = [0, moderate, high, critical, 100];

/** Baseline of the two-line label of a rate. It sits on its line, clear of the range's top edge. */
function labelPosition(line: number, rangeTop: number): number {
  const above = line - 22;
  if (above - 14 < HEADER) return line + 18;
  const crossed = rangeTop > above - 14 && rangeTop < above + 18;
  return crossed ? rangeTop - 20 : above;
}

/**
 * Two plots over one score axis. Above, how often releases of each band failed, as a step with its
 * 95% range. Below, every release at its score. The lower plot shows how few dots carry the upper
 * one, which a bar chart of the rates would hide.
 */
export function CalibrationChart({ calibration, releases }: CalibrationChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>(900);
  const navigate = useNavigate();
  const unit = (width - LEFT) / 100;
  // Steps that divide 25, so that a column never straddles two bands.
  const step = [1, 2.5, 5].find((s) => s * unit >= 10) ?? 5;
  const size = Math.min(step * unit, 13);
  const placed = useMemo(() => stackReleases(releases, step), [releases, step]);
  const tallest = Math.max(4, ...placed.map((p) => p.row + 1));

  const x = (score: number) => LEFT + score * unit;
  const rateY = (percent: number) => HEADER + RATES * (1 - percent / 100);
  const dotsTop = HEADER + RATES + BETWEEN;
  const axis = dotsTop + tallest * size + 4;
  const height = axis + FOOTER;
  const spot = (p: PlacedRelease) => ({
    x: x((p.column + 0.5) * step),
    y: axis - 3 - (p.row + 0.5) * size,
  });

  const cursor = useCursor(placed.length);
  const active = cursor.index === null ? null : placed[cursor.index]!;
  const open = (p: PlacedRelease) => void navigate(`/app/pull-requests/${p.release.pullRequestId}`);

  /** Dots are small, so the nearest one within reach answers. */
  const nearest = (e: MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const [px, py] = [e.clientX - box.left, e.clientY - box.top];
    let best: number | null = null;
    let distance = 18;
    placed.forEach((p, i) => {
      const at = spot(p);
      const d = Math.hypot(at.x - px, at.y - py);
      if (d < distance) [best, distance] = [i, d];
    });
    return best;
  };

  // Without hover, the first tap names the release and the second one opens it.
  const [tapped, setTapped] = useState<number | null>(null);
  const click = (e: MouseEvent<HTMLDivElement>) => {
    const hit = nearest(e);
    const touch = (e.nativeEvent as PointerEvent).pointerType === 'touch';
    if (touch) cursor.setIndex(hit);
    if (hit !== null && (!touch || tapped === hit)) open(placed[hit]!);
    setTapped(touch ? hit : null);
  };

  return (
    <div
      ref={ref}
      role="group"
      aria-roledescription="chart"
      aria-label="Releases by risk score, and how often each band failed. Use the arrow keys to move between releases and Enter to open one."
      className="relative outline-offset-4"
      style={{ cursor: active ? 'pointer' : undefined }}
      {...cursor.handlers}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && active) open(active);
        else cursor.handlers.onKeyDown(e);
      }}
      onPointerMove={(e) => cursor.setIndex(nearest(e))}
      onClick={click}
    >
      <svg aria-hidden width={width} height={height} className="block touch-pan-y overflow-visible">
        {[0, 50, 100].map((percent) => (
          <g key={percent}>
            <line
              x1={LEFT}
              x2={width}
              y1={rateY(percent)}
              y2={rateY(percent)}
              stroke="var(--bf-chart-grid)"
            />
            <text
              x={LEFT - 8}
              y={rateY(percent)}
              dy="0.32em"
              textAnchor="end"
              className="nums fill-(--bf-chart-axis) text-xs"
            >
              {percent}%
            </text>
          </g>
        ))}
        {calibration.map((row, i) => {
          const [from, to] = [x(EDGES[i]!), x(EDGES[i + 1]!)];
          const middle = (from + to) / 2;
          const range = wilson(row.incidents, row.withOutcome);
          const labelY = labelPosition(rateY(row.incidentRate ?? 0), rateY(range?.high ?? 0));
          return (
            <g key={row.band}>
              {i > 0 && (
                <line
                  x1={from}
                  x2={from}
                  y1={HEADER - 30}
                  y2={axis}
                  stroke="var(--bf-chart-grid)"
                />
              )}
              <text
                x={middle}
                y={12}
                textAnchor="middle"
                className="fill-ink-2 text-xs font-medium"
              >
                {humanize(row.band)}
              </text>
              <text x={middle} y={27} textAnchor="middle" className="nums fill-ink-muted text-xs">
                {EDGES[i]} to {i === 3 ? 100 : EDGES[i + 1]! - 1}
              </text>
              {range && row.incidentRate !== null ? (
                <>
                  <rect
                    x={from + 1}
                    width={to - from - 2}
                    y={rateY(range.high)}
                    height={rateY(range.low) - rateY(range.high)}
                    className="fill-chart-1"
                    opacity={0.13}
                  />
                  <line
                    x1={from + 1}
                    x2={to - 1}
                    y1={rateY(row.incidentRate)}
                    y2={rateY(row.incidentRate)}
                    strokeWidth={2.5}
                    className="stroke-chart-1"
                  />
                  <text
                    x={middle}
                    y={labelY}
                    textAnchor="middle"
                    className="fill-ink text-sm font-semibold"
                  >
                    {formatPercent(row.incidentRate)}
                  </text>
                  <text
                    x={middle}
                    y={labelY + 14}
                    textAnchor="middle"
                    className="nums fill-ink-3 text-xs"
                  >
                    {row.incidents} of {row.withOutcome}
                  </text>
                </>
              ) : (
                <text
                  x={middle}
                  y={rateY(50)}
                  textAnchor="middle"
                  className="fill-ink-muted text-xs"
                >
                  <tspan x={middle} dy="-0.5em">
                    {row.releases === 0 ? 'No releases' : 'No outcome'}
                  </tspan>
                  <tspan x={middle} dy="1.3em">
                    {row.releases === 0 ? 'in this band' : 'recorded yet'}
                  </tspan>
                </text>
              )}
            </g>
          );
        })}
        <line
          x1={LEFT}
          x2={width}
          y1={axis}
          y2={axis}
          stroke="var(--bf-chart-axis)"
          opacity={0.5}
        />
        {EDGES.map((edge) => (
          <text
            key={edge}
            x={x(edge)}
            y={axis + 17}
            textAnchor={edge === 100 ? 'end' : 'middle'}
            className="nums fill-(--bf-chart-axis) text-xs"
          >
            {edge}
          </text>
        ))}
        {placed.map((p, i) => {
          const at = spot(p);
          return (
            <g key={p.release.id}>
              {i === cursor.index && (
                <circle
                  cx={at.x}
                  cy={at.y}
                  r={size / 2 + 3}
                  strokeWidth={2}
                  className="fill-none stroke-accent"
                />
              )}
              <OutcomeMark outcome={p.release.outcome} r={size / 2 - 1} {...at} />
            </g>
          );
        })}
      </svg>
      {active && (
        <ChartTooltip
          {...spot(active)}
          width={width}
          title={active.release.title}
          rows={[
            { label: 'score at merge', value: active.score },
            { label: 'outcome', value: OUTCOME_LOOK[active.release.outcome].label },
          ]}
          note={`${active.release.repoFullName} #${active.release.prNumber}${tapped === cursor.index ? '. Tap again to open it.' : ''}`}
        />
      )}
      <p className="sr-only" aria-live="polite">
        {active &&
          `${active.release.title}, ${active.release.repoFullName} number ${active.release.prNumber}: score ${active.score}, ${active.band} risk, outcome ${OUTCOME_LOOK[active.release.outcome].label.toLowerCase()}`}
      </p>
    </div>
  );
}
