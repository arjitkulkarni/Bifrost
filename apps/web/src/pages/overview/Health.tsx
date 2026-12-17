import type { AnalyticsOverviewDTO, Decision } from '@bifrost/shared';
import { DECISION_LOOK, ErrorState, Skeleton } from '@/components/ui';
import { useAnalytics } from '@/data/hooks';
import { cn } from '@/lib/cn';
import { formatMinutes, formatNumber, formatPercent, pluralize } from '@/lib/format';
import { SectionHead } from './SectionHead';

const DAYS = 30;

/** Four facts that say whether the process itself is healthy. The details live in analytics. */
export function Health({ wide = false }: { wide?: boolean }) {
  const { data, isError, error, refetch } = useAnalytics({ days: DAYS });
  return (
    <section aria-labelledby="health">
      <SectionHead id="health" title={`Last ${DAYS} days`} to="/app/analytics" link="Analytics" />
      {isError ? (
        <ErrorState title="Could not load the summary" error={error} onRetry={refetch} />
      ) : !data ? (
        <div aria-busy className="py-5">
          <Skeleton lines={6} />
        </div>
      ) : decided(data) === 0 ? (
        <p className="py-4 text-sm text-ink-muted">
          No pull request was decided in this time, so there is nothing to sum up.
        </p>
      ) : (
        <div className={cn(wide && 'grid gap-x-14 lg:grid-cols-[22rem_minmax(0,1fr)]')}>
          <DecisionMix totals={data.totals} />
          <dl
            className={cn(
              'mt-5 border-line',
              wide
                ? 'grid gap-x-14 border-t sm:grid-cols-2 lg:mt-1.5 lg:border-t-0'
                : 'divide-y divide-line border-t',
            )}
          >
            {factsOf(data).map(({ label, value, hint }) => (
              <div
                key={label}
                className={cn(
                  'flex items-baseline justify-between gap-4 py-2.5',
                  wide && 'border-b border-line',
                )}
              >
                <dt className="text-sm text-ink-3">
                  {label}
                  <span className="block text-[0.8125rem] leading-5 text-ink-muted">{hint}</span>
                </dt>
                <dd className="nums shrink-0 text-lg font-semibold text-ink">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </section>
  );
}

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const decided = ({ totals }: AnalyticsOverviewDTO) => sum(MIX.map((m) => totals[m.count]));

/** Below this a percentage sounds more certain than the handful of results behind it. */
const ENOUGH_FOR_PERCENT = 20;

const averageOf = (n: number) => (n === 1 ? 'One pull request' : `Average of ${n} pull requests`);

interface Fact {
  label: string;
  value: string;
  /** What the number was counted from. */
  hint: string;
}

/** A number without anything behind it is left out: a dash in its place only looks broken. */
function factsOf(a: AnalyticsOverviewDTO): Fact[] {
  const { byCategory, successRate } = a.validation;
  const passed = sum(byCategory.map((c) => c.passed));
  const answered = sum(byCategory.map((c) => c.passed + c.failed + c.warning));
  const covered = sum(a.impactCoverage.histogram.map((b) => b.count));
  const timed = a.decisionMinutes?.length ?? decided(a);
  const facts: Array<Fact | false> = [
    {
      label: 'Contract breaks caught',
      hint: 'Before they were merged',
      value: formatNumber(a.totals.contractBreaksCaught),
    },
    a.meanTimeToDecisionMinutes !== null && {
      label: 'Time to a decision',
      hint: `${averageOf(timed)}, from opening ${timed === 1 ? 'it' : 'them'}`,
      value: formatMinutes(a.meanTimeToDecisionMinutes),
    },
    successRate !== null &&
      (answered < ENOUGH_FOR_PERCENT
        ? {
            label: 'Checks that passed',
            hint: 'Of those that gave a result',
            value: `${passed} of ${answered}`,
          }
        : {
            label: 'Checks that passed',
            hint: `Of ${formatNumber(answered)} that gave a result`,
            value: formatPercent(successRate),
          }),
    a.impactCoverage.average !== null && {
      label: 'Affected components validated',
      hint: averageOf(covered),
      value: formatPercent(a.impactCoverage.average),
    },
  ];
  return facts.filter((f) => f !== false);
}

const MIX: ReadonlyArray<{
  decision: Decision;
  count: keyof AnalyticsOverviewDTO['totals'];
  fill: string;
  text: string;
}> = [
  { decision: 'READY', count: 'ready', fill: 'bg-success-strong', text: 'text-success-fg' },
  {
    decision: 'READY_WITH_WARNINGS',
    count: 'readyWithWarnings',
    fill: 'bg-warning',
    text: 'text-warning-fg',
  },
  { decision: 'BLOCKED', count: 'blocked', fill: 'bg-danger', text: 'text-danger-fg' },
  {
    decision: 'INCOMPLETE',
    count: 'incomplete',
    fill: 'border border-dashed border-ink-muted',
    text: 'text-ink-muted',
  },
];

function DecisionMix({ totals }: { totals: AnalyticsOverviewDTO['totals'] }) {
  const parts = MIX.map((m) => ({ ...m, n: totals[m.count] }));
  const all = sum(parts.map((p) => p.n));
  return (
    <div className="pt-4">
      <p className="text-sm text-ink-3">
        How {pluralize(all, 'pull request')} {all === 1 ? 'was' : 'were'} decided
      </p>
      <div aria-hidden className="mt-2.5 flex h-3 gap-0.5">
        {parts
          .filter((p) => p.n > 0)
          .map((p) => (
            <span
              key={p.decision}
              className={cn('min-w-1.5 first:rounded-l last:rounded-r', p.fill)}
              style={{ flexGrow: p.n, flexBasis: 0 }}
            />
          ))}
      </div>
      <ul className="mt-3 grid grid-cols-[2fr_3fr] gap-x-5 gap-y-1.5 text-sm">
        {parts.map(({ decision, n, text }) => {
          const { icon: Icon, label } = DECISION_LOOK[decision];
          return (
            <li key={decision} className="flex items-center gap-2 text-ink-3">
              <Icon aria-hidden className={cn('size-4 shrink-0', text)} />
              <span className="truncate">{label}</span>
              <span className="nums ml-auto font-medium text-ink">{n}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
