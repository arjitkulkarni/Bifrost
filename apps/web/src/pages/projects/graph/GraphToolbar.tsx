import { SearchInput, SegmentedControl, Select } from '@/components/ui';
import { cn } from '@/lib/cn';
import { KindIcon } from './kinds';
import { KIND_WORD, PART_KINDS, repoName } from './parts';
import { placeKey, placeName } from './places';
import type { GraphMode, GraphView } from './useGraphView';

const EVERYWHERE = '';

/** Search, the place and the kinds to show, and the choice between the 3D map and the table. */
export function GraphToolbar({ view }: { view: GraphView }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-line px-4 py-3">
      <SearchInput
        label="Find a part"
        size="sm"
        value={view.query}
        onValueChange={view.search}
        className="w-full sm:w-52"
      />
      <WhereSelect view={view} />
      <fieldset className="flex min-w-0 flex-wrap items-center gap-1">
        <legend className="sr-only">Kinds of part to show</legend>
        {PART_KINDS.filter((kind) => view.counts.has(kind)).map((kind) => {
          const shown = !view.hidden.has(kind);
          return (
            <label
              key={kind}
              className={cn(
                'relative flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-[0.8125rem] transition-colors duration-150 select-none',
                'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent',
                shown
                  ? 'border-(--ui-control-line) bg-surface text-ink-2 hover:border-(--ui-control-line-hover)'
                  : 'border-dashed border-line text-ink-muted hover:border-(--ui-control-line) hover:text-ink',
              )}
            >
              <input
                type="checkbox"
                checked={shown}
                onChange={() => view.toggleKind(kind)}
                className="absolute inset-0 cursor-[inherit] appearance-none outline-none"
              />
              <KindIcon kind={kind} className={cn(shown && 'text-accent-fg')} />
              {KIND_WORD[kind].many}
              <span className="nums text-xs text-ink-muted">{view.counts.get(kind)}</span>
            </label>
          );
        })}
      </fieldset>
      <SegmentedControl<GraphMode>
        label="View"
        className="ml-auto"
        options={[
          { value: 'map', label: 'Map' },
          { value: 'table', label: 'Table' },
        ]}
        value={view.mode}
        onValueChange={view.setMode}
      />
    </div>
  );
}

/** One repository or component. A folder that was opened on the map is added while it is open. */
function WhereSelect({ view }: { view: GraphView }) {
  const { place, places } = view;
  const current = place ? placeKey(place) : EVERYWHERE;
  const isListed = !place || places.some((p) => p.key === current);
  if (places.length < 2) return null;
  return (
    <Select
      size="sm"
      aria-label="Repository or component to show"
      className="w-full sm:w-48"
      value={current}
      onValueChange={(key) => view.open(key || null)}
      options={[
        { value: EVERYWHERE, label: 'All repositories' },
        ...places.map((p) => ({
          value: p.key,
          // A native list has no other way to show that a component belongs to a repository.
          label: p.isComponent ? ` ${p.label}` : p.label,
        })),
        ...(isListed
          ? []
          : [
              {
                value: current,
                label:
                  'repoKey' in place
                    ? `${placeName(place)} in ${repoName(place.repoKey)}`
                    : placeName(place),
              },
            ]),
      ]}
    />
  );
}
