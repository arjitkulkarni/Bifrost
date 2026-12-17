import { useMemo, useState } from 'react';
import { Pagination, Table, TBody, TD, TH, THead, TR } from '@/components/ui';
import { KindIcon } from './kinds';
import { NothingFits } from './NothingFits';
import { KIND_WORD, placesOf, type Part } from './parts';
import { placeKey } from './places';
import type { GraphView } from './useGraphView';

type Column = 'title' | 'kind' | 'place' | 'componentName' | 'direct' | 'reach' | 'hops';

const PAGE = 100;

/**
 * The same facts as the map, for every part of the graph: its dependents, what a change to it
 * reaches, and its distance from the selected part. Sorting covers all pages.
 */
export function GraphTable({ view }: { view: GraphView }) {
  const { selected, reached, listed, query, place, hidden } = view;
  const [sort, setSort] = useState<{ by: Column; order: 1 | -1 } | null>(null);
  const hops = useMemo(() => {
    const out = new Map(reached.map((r) => [r.part.id, r.distance]));
    if (selected) out.set(selected.id, 0);
    return out;
  }, [reached, selected]);

  // With a selection the natural order is distance from it; without one, how much a part reaches.
  const by = sort?.by ?? (selected ? 'hops' : 'reach');
  const order = sort?.order ?? (selected ? 1 : -1);
  const rows = useMemo(() => {
    const value = (p: Part) =>
      by === 'hops' ? (hops.get(p.id) ?? Infinity) : by === 'place' ? placesOf(p) : p[by];
    return listed
      .map((part) => ({ part, value: value(part) }))
      .sort(({ part: a, value: x }, { part: b, value: y }) => {
        if (x === y) return a.title.localeCompare(b.title);
        return order * (typeof x === 'number' ? x - (y as number) : x.localeCompare(String(y)));
      })
      .map(({ part }) => part);
  }, [listed, hops, by, order]);

  // Another order or another filter starts on the first page again.
  const list = [by, order, query, place && placeKey(place), [...hidden], selected?.id].join('\n');
  const [at, setAt] = useState({ list, page: 1 });
  const page = at.list === list ? at.page : 1;

  const header = (column: Column, firstOrder: 1 | -1) => ({
    sort: by === column ? (order === 1 ? ('asc' as const) : ('desc' as const)) : null,
    onSort: () => setSort({ by: column, order: by === column ? (-order as 1 | -1) : firstOrder }),
  });

  if (rows.length === 0) return <NothingFits view={view} />;
  return (
    <div className="flex flex-col lg:absolute lg:inset-0">
      <Table
        label="Parts of the dependency graph"
        wrapperClassName="min-h-0 flex-1 overflow-auto max-lg:max-h-[30rem]"
      >
        <THead className="sticky top-0 z-10">
          <tr>
            <TH {...header('title', 1)}>Part</TH>
            {selected && <TH {...header('hops', 1)}>Hops away</TH>}
            <TH {...header('kind', 1)}>Kind</TH>
            <TH {...header('place', 1)}>Repository</TH>
            <TH {...header('componentName', 1)}>Component</TH>
            <TH align="right" {...header('direct', -1)}>
              Used by
            </TH>
            <TH align="right" {...header('reach', -1)}>
              Reaches
            </TH>
          </tr>
        </THead>
        <TBody>
          {rows.slice((page - 1) * PAGE, page * PAGE).map((p) => {
            const hop = hops.get(p.id);
            return (
              <TR key={p.id} interactive selected={p.id === selected?.id}>
                <TD className="max-w-96 min-w-56 py-2">
                  <button
                    type="button"
                    aria-pressed={p.id === selected?.id}
                    onClick={() => view.select(p.id === selected?.id ? null : p.id)}
                    className="rounded text-left font-medium break-all text-ink-2 underline-offset-4 hover:text-accent-fg hover:underline"
                  >
                    {p.title}
                  </button>
                </TD>
                {selected && (
                  <TD className="nums py-2 whitespace-nowrap">
                    {hop === undefined ? (
                      <span className="text-ink-muted">not reached</span>
                    ) : (
                      hop || 'selected'
                    )}
                  </TD>
                )}
                <TD className="py-2 whitespace-nowrap">
                  <span className="inline-flex items-center gap-1.5">
                    <KindIcon kind={p.kind} />
                    {KIND_WORD[p.kind].one}
                  </span>
                </TD>
                <TD className="py-2 whitespace-nowrap">{placesOf(p) || <Unknown />}</TD>
                <TD className="py-2 whitespace-nowrap">{p.componentName || <Unknown />}</TD>
                <TD numeric className="py-2">
                  {p.direct}
                </TD>
                <TD numeric className="py-2">
                  {p.reach}
                </TD>
              </TR>
            );
          })}
        </TBody>
      </Table>
      <Pagination
        page={page}
        pageSize={PAGE}
        total={rows.length}
        onPageChange={(next) => setAt({ list, page: next })}
        noun={rows.length === 1 ? 'part' : 'parts'}
        className="border-t border-line px-4 py-2 text-[0.8125rem]"
      />
    </div>
  );
}

const Unknown = () => <span className="text-ink-muted">none</span>;
