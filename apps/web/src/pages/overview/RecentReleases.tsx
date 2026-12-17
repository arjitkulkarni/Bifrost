import type { UseQueryResult } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { Paginated, ReleaseDTO, ReleaseOutcome } from '@bifrost/shared';
import { ErrorState, Skeleton } from '@/components/ui';
import { useHasRole } from '@/components/domain/permissions';
import { useReleases } from '@/data/hooks';
import { cn } from '@/lib/cn';
import { pluralize } from '@/lib/format';
import { reportPath, When } from '../pulls/report/links';
import { OUTCOME_LOOK } from '../releases/outcomes';
import { SectionHead } from './SectionHead';

const TONE: Record<ReleaseOutcome, string> = {
  pending: 'text-ink-muted',
  healthy: 'text-success-fg',
  degraded: 'text-warning-fg',
  incident: 'text-danger-fg',
  rolled_back: 'text-danger-fg',
};

export const SHOWN = 5;
const wentWrong = (r: ReleaseDTO) => r.outcome !== 'healthy' && r.outcome !== 'pending';

/** What went out last and how it went. A bad outcome brings its note along. */
export function RecentReleases({ releases }: { releases: UseQueryResult<Paginated<ReleaseDTO>> }) {
  const recent = releases.data?.items ?? [];
  return (
    <section aria-labelledby="recent-releases">
      <SectionHead
        id="recent-releases"
        title="Last releases"
        to="/app/releases"
        link="All releases"
      />
      {releases.isError ? (
        <ErrorState
          title="Could not load the releases"
          error={releases.error}
          onRetry={releases.refetch}
        />
      ) : !releases.data ? (
        <div aria-busy className="space-y-6 py-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} lines={2} className="max-w-md" />
          ))}
        </div>
      ) : recent.length === 0 ? (
        <p className="py-4 text-sm text-ink-muted">
          Nothing was released yet. A release is recorded when a pull request is merged, and then
          asks how it went.
        </p>
      ) : (
        <>
          <ul className="divide-y divide-line">
            {recent.map((r) => (
              <ReleaseLine key={r.id} release={r} />
            ))}
          </ul>
          <WithoutOutcome />
          {!recent.some(wentWrong) && releases.data.total > recent.length && <LastTrouble />}
        </>
      )}
    </section>
  );
}

function WithoutOutcome() {
  const waiting = useReleases({ outcome: 'pending', pageSize: 1 }).data?.total ?? 0;
  const mayRecord = useHasRole('reviewer');
  if (waiting === 0) return null;
  const them = waiting === 1 ? 'it' : 'them';
  return (
    <p className="border-t border-line py-3 text-sm text-ink-4">
      {pluralize(waiting, 'release')} {waiting === 1 ? 'has' : 'have'} no outcome yet.{' '}
      <Link
        to="/app/releases?outcome=pending"
        className="font-medium text-accent-fg underline-offset-4 hover:underline"
      >
        {mayRecord ? `Record how ${waiting === 1 ? 'it' : 'they'} went` : `See ${them}`}
      </Link>
    </p>
  );
}

/**
 * The newest releases rarely have an outcome yet, so the last one that went wrong joins them. It can
 * be any number of releases ago, which is why each outcome is asked for by itself.
 */
function LastTrouble() {
  const last = [
    useReleases({ outcome: 'degraded', pageSize: 1 }),
    useReleases({ outcome: 'incident', pageSize: 1 }),
    useReleases({ outcome: 'rolled_back', pageSize: 1 }),
  ];
  const [trouble] = last
    .flatMap((query) => query.data?.items ?? [])
    .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
  // One after the other would change the answer under the reader.
  if (!trouble || last.some((query) => query.isPending)) return null;
  return (
    <div className="mt-6">
      <h3 className="border-b border-line pb-2 text-sm font-semibold text-ink-3">
        The last one that went wrong
      </h3>
      <ul>
        <ReleaseLine release={trouble} />
      </ul>
    </div>
  );
}

function ReleaseLine({ release: r }: { release: ReleaseDTO }) {
  const { icon: Icon, label } = OUTCOME_LOOK[r.outcome];
  return (
    <li className="flex gap-3 py-3">
      <Icon aria-hidden className={cn('mt-1 size-4 shrink-0', TONE[r.outcome])} />
      <div className="min-w-0 flex-1">
        <Link
          to={reportPath(r.pullRequestId)}
          className="font-medium text-pretty [overflow-wrap:anywhere] text-ink underline-offset-4 hover:underline"
        >
          {r.title}
        </Link>
        <p className="text-[0.8125rem] leading-5 break-words text-ink-muted">
          {r.repoFullName}#{r.prNumber}, merged <When at={r.mergedAt} />
        </p>
        {wentWrong(r) && r.outcomeNote && (
          <p className="mt-1 max-w-[60ch] text-sm leading-6 [overflow-wrap:anywhere] text-ink-4">
            {r.outcomeNote}
          </p>
        )}
      </div>
      <span className={cn('shrink-0 text-[0.8125rem] leading-6 font-medium', TONE[r.outcome])}>
        <span className="sr-only">Outcome: </span>
        {r.outcome === 'pending' ? 'No outcome yet' : label}
      </span>
    </li>
  );
}
