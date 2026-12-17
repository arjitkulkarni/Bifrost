import { Button, EmptyState, ErrorState, PageHeader, Pagination, Skeleton } from '@/components/ui';
import { usePullRequests } from '@/data/hooks';
import { cn } from '@/lib/cn';
import { ListFilters } from './list/ListFilters';
import { PullRequestCards, PullRequestTable } from './list/PullRequestRows';
import { PAGE_SIZE, useListParams } from './list/useListParams';

export default function PullRequestsPage() {
  const params = useListParams();
  const pulls = usePullRequests(params.filters);
  return (
    <>
      <PageHeader
        title="Pull requests"
        description="Each change with the decision for its newest commit. Open one to see the evidence behind it."
      />
      <ListFilters params={params} />
      <div
        aria-busy={pulls.isPending}
        data-tour="pull-list"
        className={cn(
          'mt-5 overflow-hidden rounded-lg border border-line bg-surface transition-opacity duration-150',
          pulls.isPlaceholderData && 'opacity-60',
        )}
      >
        {pulls.isError ? (
          <ErrorState
            title="Could not load the pull requests"
            error={pulls.error}
            onRetry={pulls.refetch}
          />
        ) : !pulls.data ? (
          <div className="divide-y divide-line">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="px-5 py-4">
                <Skeleton lines={2} className="max-w-lg" />
              </div>
            ))}
          </div>
        ) : pulls.data.total === 0 ? (
          <NothingFound filtered={params.filtered} onClear={params.clear} />
        ) : (
          <>
            <div className="max-lg:hidden">
              <PullRequestTable items={pulls.data.items} params={params} />
            </div>
            <div className="lg:hidden">
              <PullRequestCards items={pulls.data.items} />
            </div>
          </>
        )}
      </div>
      {pulls.data && pulls.data.total > 0 && (
        <Pagination
          className="mt-4"
          noun={pulls.data.total === 1 ? 'pull request' : 'pull requests'}
          page={pulls.data.page}
          pageSize={PAGE_SIZE}
          total={pulls.data.total}
          onPageChange={params.setPage}
        />
      )}
    </>
  );
}

function NothingFound({ filtered, onClear }: { filtered: boolean; onClear: () => void }) {
  if (!filtered)
    return (
      <EmptyState
        title="No open pull requests"
        description="Merged and closed ones are still here. Change the state above to see them."
      />
    );
  return (
    <EmptyState
      title="No pull request matches these filters"
      description="Try fewer words, another decision or another state."
      action={
        <Button size="sm" onClick={onClear}>
          Clear filters
        </Button>
      }
    />
  );
}
