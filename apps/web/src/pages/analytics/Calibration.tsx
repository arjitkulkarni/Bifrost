import { Info } from 'lucide-react';
import type { AnalyticsOverviewDTO, ReleaseDTO } from '@bifrost/shared';
import { EMPTY, formatPercent, humanize } from '@/lib/format';
import { OUTCOMES, OUTCOME_LOOK } from '../releases/outcomes';
import { CalibrationChart } from './charts/CalibrationChart';
import { DataTable, ViewSwitch, useChartView } from './charts/ChartFrame';
import { OutcomeMark } from './charts/OutcomeMark';
import { judgeCalibration, wilson, type Verdict } from './stats';

const ANSWER: Record<Verdict['answer'], string> = {
  yes: 'Yes, in this window.',
  leaning: 'It leans that way, but this does not prove it.',
  no: 'No, not in this window.',
  unknown: 'There is not enough data to say.',
};

function evidence({ answer, lower, upper }: Verdict): string {
  if (answer === 'unknown')
    return upper.total === 0
      ? 'No release above low risk has a recorded outcome here. Choose a longer range or more projects.'
      : 'No low-risk release has a recorded outcome here, so there is nothing to compare with.';
  const counts = `${upper.hits} of ${upper.total} releases above low risk failed, against ${lower.hits} of ${lower.total} at low risk.`;
  if (answer === 'yes') return `${counts} The two 95% ranges do not overlap.`;
  if (answer === 'leaning')
    return `${counts} The two 95% ranges overlap, so chance alone could explain the gap.`;
  return counts;
}

function caution({ lower, upper, smallSample, sway }: Verdict): string | null {
  if (!smallSample || !sway) return null;
  const aboveIsSmaller = upper.total <= lower.total;
  const group = aboveIsSmaller ? upper : lower;
  const [up, down] = [Math.round(sway.up), Math.round(sway.down)];
  const moved =
    up === down
      ? `by ${up} points either way`
      : up === 0
        ? `down by ${down} points`
        : down === 0
          ? `up by ${up} points`
          : `up by ${up} points or down by ${down}`;
  return `${group.total} ${group.total === 1 ? 'outcome' : 'outcomes'} ${
    aboveIsSmaller ? 'above low risk' : 'at low risk'
  } is a small sample. One more release could move that rate ${moved}.`;
}

interface CalibrationProps {
  data: AnalyticsOverviewDTO;
  /** Every release inside the window. */
  releases: readonly ReleaseDTO[];
}

/** The question the whole product rests on: does the score mean anything? */
export function Calibration({ data, releases }: CalibrationProps) {
  const [view, setView] = useChartView();
  const verdict = judgeCalibration(data.riskCalibration);
  const warning = caution(verdict);
  const title = 'Do riskier releases fail more often?';
  return (
    <section
      aria-labelledby="calibration"
      className="grid gap-x-10 gap-y-8 border-y border-line py-8 xl:grid-cols-[19rem_minmax(0,1fr)]"
    >
      <div className="min-w-0 max-xl:max-w-[68ch]">
        <h2 id="calibration" className="text-xl leading-7 font-semibold">
          {title}
        </h2>
        <p className="mt-3 text-base leading-7 font-medium text-accent-fg">
          {ANSWER[verdict.answer]}
        </p>
        <p className="mt-1 text-[0.9375rem] leading-6 text-ink-3">{evidence(verdict)}</p>
        {warning && (
          <p className="mt-4 flex gap-2 text-sm leading-6 text-warning-fg">
            <Info aria-hidden className="mt-1 size-4 shrink-0" />
            {warning}
          </p>
        )}
        <p className="mt-4 text-sm leading-6 text-ink-muted">
          Failed means incident or rolled back. A degraded release does not count as failed, and one
          without an outcome is left out of the rate.
        </p>
        <p className="mt-2 text-sm leading-6 text-ink-muted">
          These outcomes are sample data. They show how the check works. They are not evidence that
          the score predicts failures.
        </p>
      </div>
      <div className="min-w-0">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          {view === 'chart' ? (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem] text-ink-3">
              <li className="flex items-center gap-1.5">
                <span aria-hidden className="h-3 w-4 border-t-2 border-chart-1 bg-chart-1/15" />
                Failure rate and its 95% range
              </li>
              {OUTCOMES.filter((o) => releases.some((r) => r.outcome === o)).map((outcome) => (
                <li key={outcome} className="flex items-center gap-1.5">
                  <svg aria-hidden width="12" height="12">
                    <OutcomeMark outcome={outcome} x={6} y={6} r={4.5} />
                  </svg>
                  {OUTCOME_LOOK[outcome].label}
                </li>
              ))}
            </ul>
          ) : (
            <span />
          )}
          <ViewSwitch of={title} view={view} onViewChange={setView} />
        </div>
        {view === 'chart' ? (
          <CalibrationChart calibration={data.riskCalibration} releases={releases} />
        ) : (
          <div className="overflow-hidden rounded-lg border border-line bg-surface">
            <DataTable label={title} table={calibrationTable(data)} />
          </div>
        )}
      </div>
    </section>
  );
}

function calibrationTable(data: AnalyticsOverviewDTO) {
  return {
    columns: [
      { label: 'Risk at merge' },
      { label: 'Releases', numeric: true },
      { label: 'With an outcome', numeric: true },
      { label: 'Failed', numeric: true },
      { label: 'Failure rate', numeric: true },
      { label: '95% range', numeric: true },
    ],
    rows: data.riskCalibration.map((row) => {
      const range = wilson(row.incidents, row.withOutcome);
      return [
        humanize(row.band),
        row.releases,
        row.withOutcome,
        row.incidents,
        formatPercent(row.incidentRate),
        range ? `${formatPercent(range.low)} to ${formatPercent(range.high)}` : EMPTY,
      ];
    }),
  };
}
