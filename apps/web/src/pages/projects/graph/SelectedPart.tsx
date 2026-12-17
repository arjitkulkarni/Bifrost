import { useState } from 'react';
import { CornerDownRight, ExternalLink, X } from 'lucide-react';
import { Badge, IconButton, SegmentedControl, Switch } from '@/components/ui';
import { pluralize } from '@/lib/format';
import { KindIcon } from './kinds';
import { NothingFits } from './NothingFits';
import { PartRow, useSteps, type InspectorProps } from './PartRow';
import {
  EDGE_VERB,
  KIND_WORD,
  placesOf,
  whereIs,
  type Part,
  type Reached,
  type Used,
} from './parts';
import { placeName } from './places';
import type { GraphView } from './useGraphView';

type Side = 'reaches' | 'uses';

/** The chosen part: what a change to it reaches and how, and what it uses itself. */
export function SelectedPart({ view, part, onPoint, hrefOf }: InspectorProps & { part: Part }) {
  const { reached, used, matches, place, query } = view;
  const [side, setSide] = useState<Side>('reaches');
  const all = side === 'reaches' ? reached : used;
  const fitting = all.filter((r) => matches(r.part));
  const [rows, more] = useSteps<Reached | Used>(fitting, `${part.id}\n${side}\n${query}`);
  const isFiltered = fitting.length < all.length;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Facts view={view} part={part} href={hrefOf(part)} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-3 pb-1">
        <SegmentedControl<Side>
          label="Direction"
          options={[
            { value: 'reaches', label: `Reaches ${reached.length}` },
            { value: 'uses', label: `Uses ${used.length}` },
          ]}
          value={side}
          onValueChange={setSide}
        />
        {isFiltered && (
          <p role="status" className="text-xs text-ink-muted">
            {fitting.length} of {all.length} shown{place && `, in ${placeName(place)}`}
          </p>
        )}
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-3 max-lg:max-h-96">
        {all.length === 0 ? (
          <p className="px-2 pt-2 text-[0.8125rem] leading-5 text-ink-muted">
            {side === 'reaches'
              ? 'Nothing on this map depends on it.'
              : 'It uses no other part of this map.'}
          </p>
        ) : fitting.length === 0 ? (
          <NothingFits view={view} />
        ) : side === 'reaches' ? (
          <ByHops items={rows as Reached[]} view={view} onPoint={onPoint} />
        ) : (
          <ul>
            {(rows as Used[]).map((u) => (
              <li key={u.part.id}>
                <PartRow
                  part={u.part}
                  onSelect={view.select}
                  onPoint={onPoint}
                  className="items-start [&>:first-child]:mt-0.5"
                >
                  <UsedText item={u} />
                </PartRow>
              </li>
            ))}
          </ul>
        )}
        {more}
      </div>
    </div>
  );
}

function Facts({ view, part, href }: { view: GraphView; part: Part; href: string | null }) {
  const { reached, isLarge, place, isFocused } = view;
  const farthest = reached.at(-1)?.distance ?? 0;
  const repos = new Set(reached.flatMap((r) => r.part.repoKeys));
  const inferred = reached.filter((r) => r.confidence === 'inferred').length;
  return (
    <div className="border-b border-line px-4 pt-4 pb-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-xs text-ink-muted">
            <KindIcon kind={part.kind} />
            {KIND_WORD[part.kind].one}
            {(part.componentName || placesOf(part)) &&
              ` in ${part.componentName || placesOf(part)}`}
          </p>
          <h2 className="mt-1 text-[0.9375rem] leading-5 font-semibold break-words">
            {part.label}
          </h2>
        </div>
        <IconButton label="Clear selection" size="sm" onClick={() => view.select(null)}>
          <X aria-hidden />
        </IconButton>
      </div>
      <p className="mt-2 font-mono text-xs leading-5 break-all text-ink-muted">
        {part.repoKeys.join(', ')}
        {part.file && `/${part.file}`}
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="ml-2 inline-flex items-center gap-1 font-sans whitespace-nowrap text-accent-fg underline-offset-4 hover:underline"
          >
            Open file
            <ExternalLink aria-hidden className="size-3" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        )}
      </p>
      <p className="mt-3 text-sm leading-6 text-ink-3" aria-live="polite">
        {reached.length === 0 ? (
          'Nothing on this map depends on it.'
        ) : (
          <>
            A change here reaches{' '}
            <strong className="font-semibold text-ink">{pluralize(reached.length, 'part')}</strong>{' '}
            in{' '}
            <strong className="font-semibold text-ink">
              {pluralize(repos.size, 'repository', 'repositories')}
            </strong>
            , up to {pluralize(farthest, 'hop')} away.
          </>
        )}
      </p>
      {inferred > 0 && (
        <p className="mt-1.5 text-[0.8125rem] leading-5 text-ink-muted">
          {pluralize(inferred, 'part')} reached through a link that was inferred from a partial
          match, so check {inferred === 1 ? 'it' : 'them'} by hand.
        </p>
      )}
      {!isLarge && !place && view.mode === 'map' && reached.length > 0 && (
        <div className="mt-3">
          <Switch
            label="Leave out the rest of the map"
            checked={isFocused}
            onCheckedChange={view.setFocus}
          />
        </div>
      )}
    </div>
  );
}

function ByHops({
  items,
  view,
  onPoint,
}: Pick<InspectorProps, 'view' | 'onPoint'> & { items: readonly Reached[] }) {
  const distances = [...new Set(items.map((r) => r.distance))];
  return (
    <ol>
      {distances.map((distance) => (
        <li key={distance} className="pt-2 first:pt-0">
          <p className="px-2 pb-1 text-xs font-medium text-ink-muted">
            {distance === 1 ? 'Directly' : `${distance} hops away`}
          </p>
          <ul>
            {items
              .filter((r) => r.distance === distance)
              .map((r) => (
                <li key={r.part.id}>
                  <PartRow
                    part={r.part}
                    onSelect={view.select}
                    onPoint={onPoint}
                    className="items-start [&>:first-child]:mt-0.5"
                  >
                    <ReachedText item={r} />
                  </PartRow>
                </li>
              ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

const LABEL = 'text-[0.8125rem] font-medium break-all text-ink-2';

function ReachedText({ item: { part, edge, from } }: { item: Reached }) {
  const crosses = !part.repoKeys.some((key) => from.repoKeys.includes(key));
  const line = edge.provenance.location?.line;
  return (
    <span className="min-w-0 flex-1">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={LABEL}>{part.label}</span>
        {crosses && (
          <Badge tone="accent" className="h-5 px-1.5 text-2xs">
            crosses to {placesOf(part)}
          </Badge>
        )}
        {edge.confidence === 'inferred' && <Inferred />}
      </span>
      <span className="mt-0.5 flex gap-1 text-xs leading-4.5 text-ink-muted">
        <CornerDownRight aria-hidden className="mt-0.5 size-3 shrink-0" />
        <span className="min-w-0 break-words">
          {EDGE_VERB[edge.kind]} {from.label}
          {line !== undefined && <span className="nums">, line {line}</span>}
        </span>
      </span>
    </span>
  );
}

function UsedText({ item: { part, edges } }: { item: Used }) {
  const verbs = [...new Set(edges.map((e) => EDGE_VERB[e.kind]))].join(' and ');
  const line = edges[0]?.provenance.location?.line;
  return (
    <span className="min-w-0 flex-1">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={LABEL}>{part.label}</span>
        {edges.every((e) => e.confidence === 'inferred') && <Inferred />}
      </span>
      <span className="mt-0.5 block truncate text-xs leading-4.5 text-ink-muted">
        {whereIs(part)}
      </span>
      <span className="block text-xs leading-4.5 text-ink-muted">
        {verbs} it{line !== undefined && <span className="nums">, line {line}</span>}
      </span>
    </span>
  );
}

const Inferred = () => (
  <Badge dashed className="h-5 px-1.5 text-2xs">
    inferred
  </Badge>
);
