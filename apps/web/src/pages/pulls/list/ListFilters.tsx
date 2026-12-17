import { Button, DECISION_LOOK, SearchInput, SegmentedControl, Select } from '@/components/ui';
import { ProjectFilter } from '../../releases/ProjectFilter';
import { DECISIONS, type ListParams, type Order, type SortKey } from './useListParams';

const SORT_CHOICES: ReadonlyArray<{ value: `${SortKey}-${Order}`; label: string }> = [
  { value: 'updated-desc', label: 'Last updated first' },
  { value: 'updated-asc', label: 'Longest untouched first' },
  { value: 'risk-desc', label: 'Highest risk first' },
  { value: 'risk-asc', label: 'Lowest risk first' },
  { value: 'number-desc', label: 'Highest number first' },
  { value: 'number-asc', label: 'Lowest number first' },
];

export function ListFilters({ params }: { params: ListParams }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <SearchInput
        label="Search pull requests"
        placeholder="Title, number, author or branch"
        size="sm"
        value={params.search}
        onValueChange={params.setSearch}
        className="w-full sm:w-72"
      />
      <SegmentedControl
        label="State"
        className="min-w-0 max-sm:w-full max-sm:*:flex-1 max-sm:*:justify-center"
        value={params.state}
        onValueChange={params.setState}
        options={[
          { value: 'open', label: 'Open' },
          { value: 'merged', label: 'Merged' },
          { value: 'closed', label: 'Closed' },
          { value: 'all', label: 'All' },
        ]}
      />
      <Select
        size="sm"
        aria-label="Decision"
        className="w-[calc(50%-0.375rem)] sm:w-48"
        value={params.decision}
        onValueChange={params.setDecision}
        options={[
          { value: 'any', label: 'Any decision' },
          ...DECISIONS.map((value) => ({ value, label: DECISION_LOOK[value].label })),
        ]}
      />
      <ProjectFilter
        className="w-[calc(50%-0.375rem)] sm:w-52"
        value={params.project}
        onValueChange={params.setProject}
      />
      {/* Wide screens sort with the column headers. */}
      <Select
        size="sm"
        aria-label="Sort"
        className="w-full sm:w-56 lg:hidden"
        value={`${params.sort}-${params.order}`}
        onValueChange={(next) => {
          const [key, order] = next.split('-') as [SortKey, Order];
          params.setSort(key, order);
        }}
        options={SORT_CHOICES}
      />
      {params.filtered && (
        <Button size="sm" variant="ghost" onClick={params.clear}>
          Clear filters
        </Button>
      )}
    </div>
  );
}
