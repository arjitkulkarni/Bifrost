import { useLayoutEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router';
import type { ComponentDTO, ProjectGraphDTO } from '@bifrost/shared';
import { useSearchText } from '../useSearchText';
import {
  PART_KINDS,
  buildParts,
  reachOf,
  repoName,
  usedBy,
  widestReach,
  type Part,
  type PartKind,
} from './parts';
import { SINGLE } from './picture';
import { isIn, parsePlace, placeKey, type Place } from './places';

export type GraphMode = 'map' | 'table';

/**
 * Tests and settings matter to the result but crowd the picture, so they start hidden on the map.
 * The table holds everything.
 */
const HIDDEN_AT_FIRST: Record<GraphMode, readonly PartKind[]> = {
  map: ['envVar', 'testSuite'],
  table: [],
};
const NONE = 'none';

const modeIn = (params: URLSearchParams): GraphMode =>
  params.get('view') === 'table' ? 'table' : 'map';

function hiddenIn(hide: string | null, mode: GraphMode): ReadonlySet<PartKind> {
  const listed: readonly string[] = hide?.split(',') ?? HIDDEN_AT_FIRST[mode];
  return new Set(PART_KINDS.filter((k) => listed.includes(k)));
}

export interface PlaceOption {
  key: string;
  label: string;
  isComponent: boolean;
}

/** Repositories, each followed by its components. */
function placeOptions(parts: Iterable<Part>): PlaceOption[] {
  const repos = new Map<string, Map<string, string>>();
  for (const part of parts)
    for (const repoKey of part.repoKeys) {
      const components = repos.get(repoKey) ?? new Map<string, string>();
      repos.set(repoKey, components);
      if (part.componentId && part.componentName)
        components.set(part.componentId, part.componentName);
    }
  return [...repos]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([repoKey, components]) => [
      { key: placeKey({ by: 'repo', repoKey }), label: repoName(repoKey), isComponent: false },
      ...[...components]
        .sort(([, a], [, b]) => a.localeCompare(b))
        .map(([key, label]) => ({ key, label, isComponent: true })),
    ]);
}

/**
 * Selection, filters and the derived lists of the graph tab. All of it is in the URL: `node`,
 * `in` (the open place), `hide` (kinds), `focus`, `view` and `q`, so a link shows somebody else the
 * same impact.
 */
export function useGraphView(data: ProjectGraphDTO, components: readonly ComponentDTO[]) {
  const [params, setParams] = useSearchParams();
  const graph = useMemo(() => buildParts(data.graph, components), [data.graph, components]);
  const { parts } = graph;

  const mode = modeIn(params);
  const rawHide = params.get('hide');
  const hidden = useMemo(() => hiddenIn(rawHide, mode), [rawHide, mode]);
  const rawPlace = params.get('in');
  const place = useMemo(() => parsePlace(rawPlace, parts), [rawPlace, parts]);
  const [query, search] = useSearchText();
  const selected = parts.get(params.get('node') ?? '') ?? null;

  const shown = useMemo(
    () => [...parts.values()].filter((p) => !hidden.has(p.kind)),
    [parts, hidden],
  );
  /** More than the map can draw one by one: it shows groups, and then what surrounds a choice. */
  const isLarge = shown.length > SINGLE;

  // The router does not queue updates, and `params` only follows once the map has been drawn
  // again. Two quick clicks would both start from the old URL, and the first would be lost.
  const written = useRef(params);
  useLayoutEffect(() => {
    written.current = params;
  }, [params]);
  const update = (change: (next: URLSearchParams) => void, isStep = false) => {
    const next = new URLSearchParams(written.current);
    change(next);
    written.current = next;
    setParams(next, { replace: !isStep, preventScrollReset: true });
  };

  const setHidden = (kinds: ReadonlySet<PartKind>) => (next: URLSearchParams) => {
    const list = PART_KINDS.filter((k) => kinds.has(k));
    if (list.join() === HIDDEN_AT_FIRST[modeIn(next)].join()) next.delete('hide');
    else next.set('hide', list.join() || NONE);
  };

  // Where the map then shows something else, "Back" leads to what it showed before.
  const select = (id: string | null) =>
    update(
      (next) => {
        // The place was a way to find the part. What a change reaches lies outside of it too.
        if (id !== next.get('node')) next.delete('in');
        if (!id) return next.delete('node');
        next.set('node', id);
        // Selecting a part from the list or from a link has to make it visible on the map too.
        const kind = parts.get(id)?.kind;
        const kinds = new Set(hiddenIn(next.get('hide'), modeIn(next)));
        if (kind && kinds.delete(kind)) setHidden(kinds)(next);
      },
      isLarge && mode === 'map',
    );

  /** Opens a place. With a part selected, only what it reaches there is listed. */
  const open = (to: Place | string | null) =>
    update((next) => {
      if (to) next.set('in', typeof to === 'string' ? to : placeKey(to));
      else next.delete('in');
    }, mode === 'map');

  const showAll = () =>
    update((next) => {
      next.delete('in');
      next.delete('node');
    }, mode === 'map');

  const toggleKind = (kind: PartKind) =>
    update((next) => {
      const kinds = new Set(hiddenIn(next.get('hide'), modeIn(next)));
      if (!kinds.delete(kind)) kinds.add(kind);
      setHidden(kinds)(next);
      // The selected part cannot disappear while its reach is on screen.
      const current = parts.get(next.get('node') ?? '');
      if (current && kinds.has(current.kind)) next.delete('node');
    });

  const setMode = (to: GraphMode) =>
    update((next) => (to === 'table' ? next.set('view', to) : next.delete('view')));

  const setFocus = (on: boolean) =>
    update((next) => (on ? next.set('focus', '1') : next.delete('focus')));

  const texts = useMemo(
    () =>
      new Map(
        [...parts.values()].map((p) => [
          p,
          `${p.title} ${p.label} ${p.repoKeys.join(' ')} ${p.componentName}`.toLowerCase(),
        ]),
      ),
    [parts],
  );
  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (part: Part) =>
      (!place || isIn(place, part)) && words.every((w) => texts.get(part)!.includes(w));
  }, [texts, query, place]);

  const listed = useMemo(
    () => shown.filter(matches).sort((a, b) => b.reach - a.reach || a.label.localeCompare(b.label)),
    [shown, matches],
  );
  const reached = useMemo(() => (selected ? reachOf(graph, selected.id) : []), [graph, selected]);
  const used = useMemo(() => (selected ? usedBy(graph, selected.id) : []), [graph, selected]);

  const counts = useMemo(() => {
    const out = new Map<PartKind, number>();
    for (const p of parts.values())
      out.set(p.kind, (out.get(p.kind) ?? 0) + (!place || isIn(place, p) ? 1 : 0));
    return out;
  }, [parts, place]);

  return {
    graph,
    parts,
    /** Number of parts per kind in the open place. */
    counts,
    hidden,
    mode,
    query,
    place,
    places: useMemo(() => placeOptions(parts.values()), [parts]),
    selected,
    /** What a change to the selected part reaches, and what that part uses. */
    reached,
    used,
    /** Whether a part fits the search and lies in the open place. */
    matches,
    /** Every part of a shown kind that does, the ones that reach the most first. */
    listed,
    isLarge,
    isFocused: params.has('focus'),
    suggestion: useMemo(() => widestReach(place ? listed : parts.values()), [parts, listed, place]),
    select,
    open,
    showAll,
    toggleKind,
    search,
    setMode,
    setFocus,
  };
}

export type GraphView = ReturnType<typeof useGraphView>;
