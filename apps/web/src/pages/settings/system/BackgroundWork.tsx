import { Link } from 'react-router';
import { toast } from 'sonner';
import type { JobsHealthDTO } from '@bifrost/shared';
import { RoleNote, useIsAdmin } from '@/components/domain/permissions';
import { Badge, Button, ErrorState, Skeleton } from '@/components/ui';
import { useJobsHealth, useSweepJobs } from '@/data/hooks';
import { errorMessage } from '@/lib/api';
import { formatDateTime, formatNumber, formatRelativeTime, pluralize } from '@/lib/format';
import { Notice } from '../Notice';
import { Section } from '../Section';
import { jobType } from './jobTypes';

/** Live only. What the server does for this organisation when nobody is waiting for an answer. */
export function BackgroundWork({ workerMode }: { workerMode: string | undefined }) {
  const isAdmin = useIsAdmin();
  const jobs = useJobsHealth({ enabled: isAdmin });
  return (
    <Section
      title="Background work"
      description="Analyses, checks, explanations and webhooks run after the request that asked for them. These are the ones of your organisation."
    >
      {!isAdmin ? (
        <RoleNote what="Seeing the background work" />
      ) : jobs.isError ? (
        <ErrorState
          title="Could not load the background work"
          error={jobs.error}
          onRetry={() => void jobs.refetch()}
        />
      ) : !jobs.data ? (
        <Skeleton className="h-40" />
      ) : (
        <Work jobs={jobs.data} workerMode={workerMode} />
      )}
    </Section>
  );
}

function Work({ jobs, workerMode }: { jobs: JobsHealthDTO; workerMode: string | undefined }) {
  const sweep = useSweepJobs();
  const { queued, running, dead, oldestQueuedAt, recentFailures } = jobs;
  const start = () =>
    sweep.mutate(undefined, {
      onSuccess: (now) =>
        toast.success('Cleaned up and started what was due', {
          description: `${formatNumber(now.queued)} waiting, ${formatNumber(now.running)} running.`,
        }),
    });
  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-3 gap-x-4 border-b border-line pb-5 sm:gap-x-8">
        <Count name="Waiting" value={queued}>
          {oldestQueuedAt && `the oldest since ${formatRelativeTime(oldestQueuedAt)}`}
        </Count>
        <Count name="Running" value={running} />
        <Count name="Given up" value={dead}>
          in the last 24 hours
        </Count>
      </dl>

      {workerMode === 'off' && queued > 0 && (
        <Notice tone="warning">
          This server has no worker, so what is waiting only starts with the button below or with a
          scheduled call of POST /api/v1/jobs/sweep.
        </Notice>
      )}

      {recentFailures.length > 0 ? (
        <div>
          <h3 className="text-sm font-semibold">Failed in the last 24 hours</h3>
          <ul className="mt-2 divide-y divide-line border-y border-line">
            {recentFailures.map((failure) => (
              <Failure key={failure.id} failure={failure} />
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-ink-4">Nothing failed in the last 24 hours.</p>
      )}

      <div>
        <Button loading={sweep.isPending} onClick={start}>
          Start waiting work now
        </Button>
        <p className="mt-2 max-w-[64ch] text-[0.8125rem] leading-5 text-ink-muted">
          Also takes up work that a stopped process left behind, ends checks that are overdue and
          deletes what is older than your organisation keeps. Pauses before another try stay.
        </p>
        {sweep.isError && (
          <Notice tone="danger" role="alert" className="mt-3">
            {errorMessage(sweep.error)}
          </Notice>
        )}
      </div>
    </div>
  );
}

interface CountProps {
  name: string;
  value: number;
  children?: React.ReactNode;
}

const Count = ({ name, value, children }: CountProps) => (
  <div>
    <dt className="text-sm text-ink-muted">{name}</dt>
    <dd>
      <span className="nums block text-2xl leading-9 font-semibold text-ink">
        {formatNumber(value)}
      </span>
      {children && <span className="text-[0.8125rem] text-ink-muted">{children}</span>}
    </dd>
  </div>
);

function Failure({ failure }: { failure: JobsHealthDTO['recentFailures'][number] }) {
  const { type, attempts, error, finishedAt } = failure;
  const { label, page } = jobType(type);
  return (
    <li className="py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium text-ink">{label}</span>
        {finishedAt ? <Badge tone="danger">Given up</Badge> : <Badge>Will be tried again</Badge>}
        <span className="text-[0.8125rem] text-ink-muted">
          {pluralize(attempts, 'try', 'tries')}
          {finishedAt && (
            <span title={formatDateTime(finishedAt)}>, ended {formatRelativeTime(finishedAt)}</span>
          )}
        </span>
      </div>
      <p className="mt-1 max-w-[80ch] leading-6 [overflow-wrap:anywhere] text-ink-3">{error}</p>
      {page && (
        <Link
          to={page.to}
          className="mt-1 inline-block text-[0.8125rem] text-accent-fg underline-offset-4 hover:underline"
        >
          Open {page.label}
        </Link>
      )}
    </li>
  );
}
