import { useMemo } from 'react';
import type { AnalyticsOverviewDTO, Decision, EvidenceCategory } from '@bifrost/shared';
import { DECISION_LOOK } from '@/components/ui';
import { EMPTY, formatDate, formatMinutes, formatPercent, pluralize } from '@/lib/format';
import { CategoryBars, RESULT_SERIES, type CategoryRow } from './charts/CategoryBars';
import { ChartFrame, Legend } from './charts/ChartFrame';
import { ColumnChart, type Series } from './charts/ColumnChart';
import { bucketMinutes, bucketTrend, median } from './stats';

/** Amber and red are kept apart by the hollow grey, which also says "no result". */
const DECISIONS: ReadonlyArray<{ key: Decision } & Series> = [
  { key: 'READY', label: 'Ready', fill: 'fill-success-strong', swatch: 'bg-success-strong' },
  {
    key: 'READY_WITH_WARNINGS',
    label: 'Ready with warnings',
    fill: 'fill-warning',
    swatch: 'bg-warning',
  },
  {
    key: 'INCOMPLETE',
    label: 'Incomplete',
    fill: 'fill-surface',
    swatch: 'bg-ink-muted',
    hollow: true,
  },
  { key: 'BLOCKED', label: 'Blocked', fill: 'fill-danger', swatch: 'bg-danger' },
];

/** The trend's dates are calendar days. Noon keeps them on the same day in every time zone. */
const dayLabel = (date: string) => formatDate(`${date}T12:00:00`);

export function DecisionTrend({
  data,
  className,
}: {
  data: AnalyticsOverviewDTO;
  className: string;
}) {
  const buckets = useMemo(() => bucketTrend(data.decisionTrend), [data.decisionTrend]);
  const weekly = buckets.some((b) => b.from !== b.to);
  const title = (b: (typeof buckets)[number]) =>
    b.from === b.to ? dayLabel(b.from) : `${dayLabel(b.from)} to ${dayLabel(b.to)}`;
  return (
    <ChartFrame
      className={className}
      title="Decisions over time"
      description={`Pull requests by decision, per ${weekly ? 'week' : 'day'}`}
      legend={
        <Legend
          items={DECISIONS.map((d) => ({
            label: d.label,
            swatch: d.hollow ? 'border-[1.5px] border-ink-muted' : d.swatch,
          }))}
        />
      }
      table={{
        columns: [
          { label: weekly ? 'Week' : 'Day' },
          ...DECISIONS.map((d) => ({ label: DECISION_LOOK[d.key].label, numeric: true })),
        ],
        rows: [...buckets]
          .reverse()
          .map((b) => [title(b), ...DECISIONS.map((d) => b.counts[d.key])]),
      }}
    >
      <ColumnChart
        label={`Decisions per ${weekly ? 'week' : 'day'}.`}
        start="last"
        series={DECISIONS}
        columns={buckets.map((b) => ({
          tick: dayLabel(b.from),
          title: title(b),
          values: DECISIONS.map((d) => b.counts[d.key]),
        }))}
      />
    </ChartFrame>
  );
}

interface TimeToDecisionProps {
  minutes: readonly number[];
  mean: number | null;
  className: string;
}

export function TimeToDecision({ minutes, mean, className }: TimeToDecisionProps) {
  const buckets = useMemo(() => bucketMinutes(minutes), [minutes]);
  const middle = median(minutes);
  const slowest = minutes.length ? Math.max(...minutes) : null;
  const label = (minute: number) => `${minute} to ${minute + 1} minutes`;
  return (
    <ChartFrame
      className={className}
      title="Time to a decision"
      description="Minutes from opening to the first decision"
      table={{
        columns: [{ label: 'Time' }, { label: 'Pull requests', numeric: true }],
        rows: buckets.filter((b) => b.count > 0).map((b) => [label(b.minute), b.count]),
      }}
    >
      <p className="mb-4 text-sm leading-6 text-ink-3">
        Half had a decision within{' '}
        <strong className="font-semibold text-ink">{formatMinutes(middle)}</strong>. The slowest
        took <strong className="font-semibold text-ink">{formatMinutes(slowest)}</strong>, and the
        mean is {formatMinutes(mean)}.
      </p>
      <ColumnChart
        label="Pull requests by minutes to a decision."
        intervals
        series={[{ label: 'Pull requests', fill: 'fill-chart-1', swatch: 'bg-chart-1' }]}
        marker={middle === null ? undefined : { at: middle, label: 'Median' }}
        columns={buckets.map((b) => ({
          tick: String(b.minute),
          title: label(b.minute),
          values: [b.count],
        }))}
      />
    </ChartFrame>
  );
}

const CATEGORY: Record<EvidenceCategory, string> = {
  api_contract: 'API contract',
  database_migration: 'Migration',
  tests: 'Tests',
  typecheck: 'Type check',
  build: 'Build',
  environment: 'Environment',
  preview: 'Preview',
  integration: 'Integration tests',
  security: 'Security',
  impact: 'Impact analysis',
};

export function Checks({ data, className }: { data: AnalyticsOverviewDTO; className: string }) {
  // What caught the most comes first: that is the question the chart is read for.
  const rows: CategoryRow[] = data.validation.byCategory
    .map((row) => ({ ...row, name: CATEGORY[row.category] }))
    .sort((a, b) => b.failed + b.warning - (a.failed + a.warning) || b.passed - a.passed);
  return (
    <ChartFrame
      className={className}
      title="What the checks found"
      description="Results by kind of check, with the pass rate of those that ran"
      legend={<Legend items={RESULT_SERIES} />}
      table={{
        columns: [
          { label: 'Check' },
          ...RESULT_SERIES.map((s) => ({ label: s.label, numeric: true })),
          { label: 'Pass rate', numeric: true },
        ],
        rows: rows.map((row) => [
          row.name,
          ...RESULT_SERIES.map((s) => row[s.key]),
          row.rate === null ? EMPTY : formatPercent(row.rate),
        ]),
      }}
    >
      <CategoryBars rows={rows} />
    </ChartFrame>
  );
}

export function Coverage({ data, className }: { data: AnalyticsOverviewDTO; className: string }) {
  const { average, histogram } = data.impactCoverage;
  const total = histogram.reduce((sum, b) => sum + b.count, 0);
  const full = histogram.at(-1)?.count ?? 0;
  const name = (bucket: string) => bucket.replace('-', ' to ');
  return (
    <ChartFrame
      className={className}
      title="Impact coverage"
      description="Share of the affected components that a check ran for without a failure"
      table={{
        columns: [{ label: 'Coverage' }, { label: 'Pull requests', numeric: true }],
        rows: histogram.map((b) => [name(b.bucket), b.count]),
      }}
    >
      <p className="mb-4 text-sm leading-6 text-ink-3">
        <strong className="font-semibold text-ink">
          {full} of {pluralize(total, 'pull request')}
        </strong>{' '}
        had every affected component validated. The average is {formatPercent(average)}.
      </p>
      <ColumnChart
        label="Pull requests by impact coverage."
        valueLabels
        series={[{ label: 'Pull requests', fill: 'fill-chart-1', swatch: 'bg-chart-1' }]}
        columns={histogram.map((b) => ({
          tick: b.bucket,
          title: `${name(b.bucket)} covered`,
          values: [b.count],
        }))}
      />
    </ChartFrame>
  );
}
