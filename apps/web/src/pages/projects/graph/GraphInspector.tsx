import { Button } from '@/components/ui';
import { pluralize } from '@/lib/format';
import { NothingFits } from './NothingFits';
import { PartRow, useSteps, type InspectorProps } from './PartRow';
import { whereIs } from './parts';
import { placeName } from './places';
import { SelectedPart } from './SelectedPart';

/** The map in words: every part ranked by reach, or everything that depends on the chosen one. */
export function GraphInspector(props: InspectorProps) {
  const { selected } = props.view;
  return selected ? <SelectedPart {...props} part={selected} /> : <PartList {...props} />;
}

/* Both lists are `relative`: otherwise the screen-reader texts inside escape the scroll area. */
function PartList({ view, onPoint }: InspectorProps) {
  const { listed, suggestion, query, place } = view;
  const [rows, more] = useSteps(listed, `${query}\n${place && placeName(place)}`);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-4 pt-4 pb-3">
        <h2 className="text-sm font-semibold">What would a change reach?</h2>
        <p className="mt-1 text-[0.8125rem] leading-5 text-ink-muted">
          Choose a part {view.mode === 'map' ? 'on the map or below' : 'in the table or below'}. The
          wave travels to everything that depends on it.
        </p>
        {suggestion && !query && (
          <Button size="sm" className="mt-3 max-w-full" onClick={() => view.select(suggestion.id)}>
            <span className="truncate">Show the widest: {suggestion.label}</span>
          </Button>
        )}
      </div>
      <p className="flex justify-between gap-3 border-t border-line px-4 pt-3 pb-1 text-xs text-ink-muted">
        <span role="status" className="min-w-0 truncate">
          {pluralize(listed.length, 'part')}
          {place && ` in ${placeName(place)}`}
        </span>
        <span aria-hidden className="shrink-0">
          Parts reached
        </span>
      </p>
      {listed.length === 0 ? (
        <NothingFits view={view} />
      ) : (
        <div className="relative min-h-0 flex-1 overflow-y-auto px-2 pb-3 max-lg:max-h-96">
          <ul>
            {rows.map((p) => (
              <li key={p.id}>
                <PartRow part={p} onSelect={view.select} onPoint={onPoint}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[0.8125rem] text-ink-2">{p.label}</span>
                    <span className="block truncate text-xs text-ink-muted">{whereIs(p)}</span>
                  </span>
                  <span className="nums text-[0.8125rem] text-ink-3">
                    {p.reach}
                    <span className="sr-only"> parts reached</span>
                  </span>
                </PartRow>
              </li>
            ))}
          </ul>
          {more}
        </div>
      )}
    </div>
  );
}
