import { lazy, Suspense, useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button, EmptyState, Spinner } from '@/components/ui';
import { pluralize } from '@/lib/format';
import { drawMap, joinLinks, type Picture } from './picture';
import { wayTo } from './places';
import type { GraphView } from './useGraphView';

const ImpactScene = lazy(() => import('@/scene'));

interface GraphMapProps {
  view: GraphView;
  /** Part that the list points at, which the map rings. */
  pointed: string | null;
}

/** The 3D map. What it draws, and how parts are grouped when there are many, is in picture.ts. */
export function GraphMap({ view, pointed }: GraphMapProps) {
  const { graph, hidden, place, selected, reached, isFocused } = view;
  // A part that a link selects is drawn even when its kind is hidden.
  const kept = selected && hidden.has(selected.kind) ? selected : null;
  const links = useMemo(
    () => joinLinks(graph, (p) => hidden.has(p.kind) && p !== kept),
    [graph, hidden, kept],
  );
  const picture = useMemo(
    () => drawMap(graph, links, { hidden, place, selected, reached, focus: isFocused }),
    [graph, links, hidden, place, selected, reached, isFocused],
  );

  const choose = (id: string | null) => {
    const solid = id === null ? undefined : picture.solids.get(id);
    if (!solid?.group) view.select(id);
    else if (solid.group.place) view.open(solid.group.place);
    else view.setMode('table');
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {(view.isLarge || place) && <Crumbs view={view} picture={picture} />}
      <div className="relative min-h-0 flex-1">
        {picture.nodes.length === 0 ? (
          <EmptyState
            className="h-full min-h-[26rem] justify-center"
            title={place ? 'Nothing here is of a kind you show' : 'Every kind is hidden'}
            description="Switch at least one kind back on to draw the map."
          />
        ) : (
          <Suspense
            fallback={
              <div className="grid h-[26rem] place-items-center text-ink-muted lg:h-full">
                <Spinner />
              </div>
            }
          >
            <ImpactScene
              className="h-[26rem] lg:h-full"
              mode="panel"
              nodes={picture.nodes}
              edges={picture.edges}
              layers={picture.layers}
              origin={selected?.id ?? null}
              selected={(pointed && picture.solidOf.get(pointed)) ?? null}
              onSelect={choose}
              ariaLabel="Dependency graph, from data on the left to screens on the right"
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}

/** Where the map is at the moment, with a way back to the whole. */
function Crumbs({ view, picture }: { view: GraphView; picture: Picture }) {
  const { place, selected } = view;
  const steps = [
    ...(selected ? [{ name: selected.label, go: () => view.open(null) }] : []),
    ...(place ? wayTo(place) : []).map((step) => ({
      name: step.name,
      go: () => view.open(step.place),
    })),
  ];
  const drawn = picture.solidOf.size;
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-1.5 text-[0.8125rem]">
      <nav aria-label="Where the map is" className="min-w-0">
        <ol className="flex flex-wrap items-center gap-x-0.5">
          {steps.length === 0 ? (
            <li className="font-medium text-ink-2">Whole map</li>
          ) : (
            <li>
              <Button variant="ghost" size="sm" className="-ml-2 px-2" onClick={view.showAll}>
                Whole map
              </Button>
            </li>
          )}
          {steps.map(({ name, go }, i) => (
            <li key={i} className="flex min-w-0 items-center gap-0.5">
              <ChevronRight aria-hidden className="size-3.5 shrink-0 text-ink-muted" />
              {i === steps.length - 1 ? (
                <span aria-current="location" className="px-1 font-medium break-all text-ink-2">
                  {name}
                </span>
              ) : (
                <Button variant="ghost" size="sm" className="px-1.5" onClick={go}>
                  {name}
                </Button>
              )}
            </li>
          ))}
        </ol>
      </nav>
      <p className="ml-auto text-xs text-ink-muted" role="status">
        {picture.isGrouped
          ? `${pluralize(drawn, 'part')}, grouped by folder and route. Choose a group to open it.`
          : pluralize(drawn, 'part')}
      </p>
    </div>
  );
}
