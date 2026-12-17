import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { ReleaseDTO, ReleaseOutcome } from '@bifrost/shared';
import {
  Button,
  EmptyState,
  ErrorState,
  PageHeader,
  Pagination,
  SearchInput,
  SegmentedControl,
  Skeleton,
  useParamState,
} from '@/components/ui';
import { useReleases } from '@/data/hooks';
import { cn } from '@/lib/cn';
import { useSearchText } from '../projects/useSearchText';
import { useReturnFocus } from '../settings/useReturnFocus';
import { ProjectFilter, useProjectParam } from './ProjectFilter';
import { RecordOutcomeDialog } from './RecordOutcomeDialog';
import { ReleaseRow } from './ReleaseRow';
import { OUTCOMES, OUTCOME_LOOK } from './outcomes';

const PAGE_SIZE = 15;
const FILTERS = ['all', ...OUTCOMES] as const;
type Filter = (typeof FILTERS)[number];

const month = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' });

/** Consecutive releases of the same month. The list is already sorted, newest first. */
function byMonth(items: readonly ReleaseDTO[]) {
  const groups: Array<{ label: string; items: ReleaseDTO[] }> = [];
  for (const item of items) {
    const label = month.format(new Date(item.mergedAt));
    const last = groups.at(-1);
    if (last?.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

export default function ReleasesPage() {
  const [, setParams] = useSearchParams();
  const project = useProjectParam();
  const [outcome] = useParamState<Filter>('outcome', FILTERS, 'all');
  const [page] = useParamState('page', null, '1');
  const [search, setSearch] = useSearchText('q', ['page']);
  const [recording, setRecording] = useState<ReleaseDTO | null>(null);
  const list = useRef<HTMLDivElement>(null);
  // Under "Waiting" a recorded release leaves the list, and its button goes with it.
  useReturnFocus(recording !== null, list);

  const scope = { projectId: project, q: search };
  const releases = useReleases({
    ...scope,
    outcome: outcome === 'all' ? null : outcome,
    page: Number(page) || 1,
    pageSize: PAGE_SIZE,
  });
  // The counts on the filter: the same scope without the outcome itself.
  const everything = useReleases({ ...scope, pageSize: 100 });

  /** Changes one filter and goes back to the first page. */
  const setFilter = (name: string, value: string) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(name, value);
        else next.delete(name);
        if (name !== 'page') next.delete('page');
        return next;
      },
      { replace: true, preventScrollReset: name !== 'page' },
    );
  const clear = () => {
    setSearch('');
    setParams({}, { replace: true, preventScrollReset: true });
  };

  const count = (o: ReleaseOutcome) =>
    everything.data?.items.filter((r) => r.outcome === o).length ?? 0;
  const filtered = Boolean(project || search || outcome !== 'all');

  return (
    <>
      <PageHeader
        title="Releases"
        description={
          <>
            What was merged, what was decided about it, and how it went in production. Outcomes feed
            the{' '}
            <Link
              to={`/app/analytics${project ? `?project=${project}` : ''}`}
              className="font-medium text-accent-fg underline-offset-4 hover:underline"
            >
              risk calibration
            </Link>
            .
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput
          label="Search releases"
          placeholder="Title, repository, number or commit"
          size="sm"
          value={search}
          onValueChange={setSearch}
          className="w-full sm:w-72"
        />
        <ProjectFilter
          className="w-full sm:w-52"
          value={project}
          onValueChange={(id) => setFilter('project', id)}
        />
        <SegmentedControl
          label="Outcome"
          // A fieldset refuses to shrink below its content unless told to.
          className="min-w-0"
          value={outcome}
          onValueChange={(next) => setFilter('outcome', next === 'all' ? '' : next)}
          options={FILTERS.map((value) => ({
            value,
            label: (
              <>
                {value === 'all' ? 'All' : OUTCOME_LOOK[value].label}
                <span className="nums text-xs font-normal text-ink-muted">
                  {value === 'all' ? (everything.data?.total ?? 0) : count(value)}
                </span>
              </>
            ),
          }))}
        />
        {filtered && (
          <Button size="sm" variant="ghost" onClick={clear}>
            Clear filters
          </Button>
        )}
      </div>
      <div
        ref={list}
        role="region"
        aria-label="Matching releases"
        tabIndex={-1}
        className="mt-6 border-t border-line pt-8 outline-none"
      >
        {releases.isError ? (
          <ErrorState
            title="Could not load the releases"
            error={releases.error}
            onRetry={releases.refetch}
          />
        ) : !releases.data ? (
          <div aria-busy className="space-y-8">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} lines={2} className="xl:ml-38 xl:w-1/2" />
            ))}
          </div>
        ) : releases.data.total === 0 ? (
          <NoReleases outcome={outcome} filtered={filtered} onClear={clear} />
        ) : (
          <div
            className={cn(
              'transition-opacity duration-150',
              releases.isPlaceholderData && 'opacity-60',
            )}
          >
            {byMonth(releases.data.items).map((group) => (
              <section key={group.label} aria-label={group.label} className="mb-6">
                <h2 className="mb-5 text-sm font-semibold text-ink-3 max-xl:ml-10 xl:ml-38">
                  {group.label}
                </h2>
                <ul>
                  {group.items.map((release) => (
                    <ReleaseRow key={release.id} release={release} onRecord={setRecording} />
                  ))}
                </ul>
              </section>
            ))}
            <Pagination
              className="border-t border-line pt-4"
              noun="releases"
              page={releases.data.page}
              pageSize={PAGE_SIZE}
              total={releases.data.total}
              onPageChange={(next) => setFilter('page', next === 1 ? '' : String(next))}
            />
          </div>
        )}
      </div>
      <RecordOutcomeDialog release={recording} onClose={() => setRecording(null)} />
    </>
  );
}

function NoReleases({
  outcome,
  filtered,
  onClear,
}: {
  outcome: Filter;
  filtered: boolean;
  onClear: () => void;
}) {
  if (!filtered)
    return (
      <EmptyState
        title="No releases yet"
        description="A release appears here when a pull request is merged."
      />
    );
  return (
    <EmptyState
      title={
        outcome === 'pending'
          ? 'Every release here has an outcome'
          : 'No release matches these filters'
      }
      description={
        outcome === 'pending'
          ? 'Nothing is waiting to be recorded.'
          : 'Try another outcome, project or search.'
      }
      action={
        <Button size="sm" onClick={onClear}>
          Clear filters
        </Button>
      }
    />
  );
}
