import { Button, EmptyState } from '@/components/ui';
import { placeName } from './places';
import type { GraphView } from './useGraphView';

/** The search and the open place leave nothing over. Says which of them, and undoes it. */
export function NothingFits({ view }: { view: GraphView }) {
  const { query, place } = view;
  return (
    <EmptyState
      className="py-8"
      title={query ? `Nothing matches "${query}"` : 'Nothing to list'}
      description={
        place
          ? `Only ${placeName(place)} is searched at the moment.`
          : 'Search for a file name, a path, a repository or a component, or show more kinds.'
      }
      action={
        place ? (
          <Button size="sm" onClick={() => view.open(null)}>
            Search everywhere
          </Button>
        ) : (
          query && (
            <Button size="sm" onClick={() => view.search('')}>
              Clear search
            </Button>
          )
        )
      }
    />
  );
}
