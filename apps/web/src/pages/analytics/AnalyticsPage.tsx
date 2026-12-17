import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { AnalyticsOverviewDTO } from '@bifrost/shared';
import {
  Button,
  EmptyState,
  ErrorState,
  PageHeader,
  SegmentedControl,
  Skeleton,
  Stat,
  useParamState,
} from '@/components/ui';
import { useAnalytics, useReleases } from '@/data/hooks';
import { cn } from '@/lib/cn';
import { formatDate, formatPercent } from '@/lib/format';
import { ProjectFilter, useProjectParam } from '../releases/ProjectFilter';
import { Calibration } from './Calibration';
import { Checks, Coverage, DecisionTrend, TimeToDecision } from './panels';

const RANGES = ['7', '30', '90'] as const;
const NO_MINUTES: number[] = [];

export default function AnalyticsPage() {
  const [, setParams] = useSearchParams();
  const project = useProjectParam();
  const [days] = useParamState('days', RANGES, '90');
  const scope = { projectId: project || null, days: Number(days) };
  const analytics = useAnalytics(scope);
  const releases = useReleases({ projectId: project, pageSize: 100 });

  const setFilter = (name: string, value: string | null) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true, preventScrollReset: true },
    );

  const data = analytics.data;
  const inWindow = useMemo(
    () => releases.data?.items.filter((r) => data && r.mergedAt >= data.range.from) ?? [],
    [releases.data, data],
  );

  return (
    <>
      <PageHeader
        title="Analytics"
        description="How decisions were reached, what the checks caught, and whether the risk score holds up against what happened in production."
      />
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <SegmentedControl
          label="Time range"
          size="md"
          value={days}
          onValueChange={(next) => setFilter('days', next === '90' ? null : next)}
          options={RANGES.map((value) => ({ value, label: `${value} days` }))}
        />
        <ProjectFilter
          className="w-56 max-w-full"
          value={project}
          onValueChange={(id) => setFilter('project', id)}
        />
        {data && (
          <p className="text-sm text-ink-muted">
            {formatDate(data.range.from)} to {formatDate(data.range.to)}
          </p>
        )}
      </div>
      {analytics.isError ? (
        <ErrorState
          title="Could not load the analytics"
          error={analytics.error}
          onRetry={analytics.refetch}
        />
      ) : !data ? (
        <div aria-busy className="space-y-6">
          <Skeleton className="h-24" />
          <Skeleton className="h-96" />
          <Skeleton className="h-72" />
        </div>
      ) : data.totals.pullRequests === 0 && inWindow.length === 0 ? (
        <EmptyState
          className="rounded-lg border border-dashed border-(--ui-control-line)"
          title="Nothing was decided in this window"
          description="Analytics are calculated from pull requests and releases. Choose a longer range or another project."
          action={
            <Button size="sm" onClick={() => setParams({}, { replace: true })}>
              Show 90 days of all projects
            </Button>
          }
        />
      ) : (
        <div
          className={cn(
            'transition-opacity duration-150',
            (analytics.isPlaceholderData || releases.isPlaceholderData) && 'opacity-60',
          )}
        >
          <Headlines
            data={data}
            waiting={inWindow.filter((r) => r.outcome === 'pending').length}
            project={project}
          />
          <Calibration data={data} releases={inWindow} />
          <div className="mt-8 grid gap-6 lg:grid-cols-5">
            <DecisionTrend data={data} className="lg:col-span-3" />
            <TimeToDecision
              minutes={data.decisionMinutes ?? NO_MINUTES}
              mean={data.meanTimeToDecisionMinutes}
              className="lg:col-span-2"
            />
            <Checks data={data} className="lg:col-span-3" />
            <Coverage data={data} className="lg:col-span-2" />
          </div>
        </div>
      )}
    </>
  );
}

interface HeadlinesProps {
  data: AnalyticsOverviewDTO;
  waiting: number;
  project: string;
}

function Headlines({ data, waiting, project }: HeadlinesProps) {
  const { totals, validation } = data;
  const share = (n: number) =>
    totals.pullRequests ? `${formatPercent((100 * n) / totals.pullRequests)} of decisions` : '';
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-6 border-t border-line py-6 md:grid-cols-3 xl:grid-cols-5">
      <Stat
        label="Pull requests decided"
        value={totals.pullRequests}
        hint={`${totals.evidenceRecords} pieces of evidence`}
      />
      <Stat label="Blocked" value={totals.blocked} hint={share(totals.blocked)} />
      <Stat
        label="Contract breaks found"
        value={totals.contractBreaksCaught}
        hint="Before the merge"
      />
      <Stat
        label="Checks passed"
        value={formatPercent(validation.successRate)}
        hint="Of those that gave a result"
      />
      <Stat
        label="Releases"
        value={totals.releases}
        hint={
          waiting > 0 ? (
            <Link
              to={`/app/releases?outcome=pending${project ? `&project=${project}` : ''}`}
              className="text-accent-fg underline-offset-4 hover:underline"
            >
              {waiting} waiting for an outcome
            </Link>
          ) : (
            'All have an outcome'
          )
        }
      />
    </dl>
  );
}
