import type { SceneModelNode } from '@/data/sceneModel';
import {
  KIND_WORD,
  placesOf,
  type Part,
  type PartGraph,
  type PartKind,
  type Reached,
} from './parts';
import { groupName, isIn, levelsOf, placeKey, type Place } from './places';

/**
 * What the map draws. A small graph is drawn part by part. A large one would be a heap of solids
 * that nobody can read, so parts are drawn in groups of one folder or one route, a group can be
 * opened, and choosing a part leaves only what it reaches and what it uses.
 *
 * Whatever is drawn, the wave of the scene has to reach exactly what the engine says, so the
 * links below are prepared for that as well.
 */

/** Up to this many parts are drawn one by one. */
export const SINGLE = 48;
const INSIDE = 40;
const REACHED = 36;
const NEAREST = 12;
const ASIDE = 12;

/** How many solids one kind may take on one plate. */
const ROOM: Record<PartKind, number> = {
  module: 9,
  endpoint: 12,
  collection: 12,
  migration: 4,
  envVar: 6,
  testSuite: 4,
};
/** The same for what lies around an open place. */
const ROOM_ASIDE: Record<PartKind, number> = {
  module: 7,
  endpoint: 9,
  collection: 9,
  migration: 2,
  envVar: 3,
  testSuite: 3,
};
/** Taken when the next coarser level would be one or two groups, which says nothing. */
const CROWDED = 16;

const GROUP_SHAPE: Partial<Record<PartKind, string>> = {
  module: 'component',
  endpoint: 'contract',
};

/** Captions for the plates of the map, in the layer order that toSceneModel assigns. */
const LAYER_NAMES = ['Data and settings', 'Service code', 'Endpoints', 'API clients', 'Screens'];

export interface Solid extends SceneModelNode {
  parts: readonly Part[];
  /** Null for a single part. */
  group: { place: Place | null } | null;
}

export interface Picture {
  nodes: SceneModelNode[];
  edges: Array<{ from: string; to: string }>;
  layers: string[];
  solids: ReadonlyMap<string, Solid>;
  /** The solid that shows a part, alone or within a group. */
  solidOf: ReadonlyMap<string, string>;
  isGrouped: boolean;
}

type Links = PartGraph['links'];

export interface MapView {
  hidden: ReadonlySet<PartKind>;
  place: Place | null;
  selected: Part | null;
  reached: readonly Reached[];
  /** Leaves out what the selected part neither reaches nor uses. Large graphs always do. */
  focus: boolean;
}

/**
 * The links between visible parts. One that runs through hidden parts is joined up, so a change
 * still reaches everything it really reaches. Dropping it would draw a smaller impact than the
 * true one.
 */
export function joinLinks(graph: PartGraph, isHidden: (part: Part) => boolean): Links {
  const hidden = new Set([...graph.parts.values()].filter(isHidden).map((p) => p.id));
  if (hidden.size === 0) return graph.links;
  const dependencies = new Map<string, string[]>();
  for (const [from, to] of graph.links) {
    const list = dependencies.get(from);
    if (list) list.push(to);
    else dependencies.set(from, [to]);
  }
  const joined: Array<readonly [string, string]> = [];
  for (const [id, direct] of dependencies) {
    if (hidden.has(id)) continue;
    const seen = new Set([id]);
    const queue = [...direct];
    for (let i = 0; i < queue.length; i++) {
      const next = queue[i]!;
      if (seen.has(next)) continue;
      seen.add(next);
      if (hidden.has(next)) queue.push(...(dependencies.get(next) ?? []));
      else joined.push([id, next]);
    }
  }
  return joined;
}

const single = (part: Part): Solid => ({
  id: part.id,
  label: part.label,
  sublabel: placesOf(part),
  layer: part.layer,
  kind: part.kind,
  status: 'idle',
  parts: [part],
  group: null,
});

function bundle<K>(parts: readonly Part[], key: (part: Part) => K): Map<K, Part[]> {
  const out = new Map<K, Part[]>();
  for (const part of parts) {
    const at = key(part);
    const list = out.get(at);
    if (list) list.push(part);
    else out.set(at, [part]);
  }
  return out;
}

interface Arrangement {
  /** Parts are drawn one by one when there are no more than this. */
  upTo: number;
  room: Record<PartKind, number>;
  open: Place | null;
  /** A group that holds everything would only show the open place once more. */
  isInside?: boolean;
  /** Keeps apart two groups of the same folder: one that is reached and one that is used. */
  role: string;
  /** Everything, to say "4 of 12" when a group holds a share of its folder. */
  all: ReadonlyMap<string, Part>;
}

const byReach = (a: Part, b: Part) => b.reach - a.reach || a.title.localeCompare(b.title);

function arrange(parts: readonly Part[], options: Arrangement): Solid[] {
  if (parts.length <= options.upTo) return [...parts].sort(byReach).map(single);
  return [...bundle(parts, (p) => `${p.layer} ${p.kind}`).values()].flatMap((shelf) =>
    arrangeShelf(shelf.sort(byReach), options),
  );
}

/** The parts of one kind on one plate, in groups of one size: folders with folders, not a mix. */
function arrangeShelf(shelf: readonly Part[], options: Arrangement): Solid[] {
  const { kind } = shelf[0]!;
  const room = options.room[kind];
  if (shelf.length <= room) return shelf.map(single);

  const levels = new Map(shelf.map((p) => [p.id, levelsOf(p)]));
  const placeAt = (p: Part, depth: number) => {
    const own = levels.get(p.id)!;
    return own[Math.min(depth, own.length - 1)]!;
  };
  const deepest = Math.max(...[...levels.values()].map((l) => l.length)) - 1;
  const cuts = Array.from({ length: deepest + 1 }, (_, depth) => ({
    depth,
    groups: bundle(shelf, (p) => placeKey(placeAt(p, depth))),
  }));
  const fitting = cuts.findLast((c) => c.groups.size <= room) ?? cuts[0]!;
  const finer = cuts.find((c) => c.groups.size > fitting.groups.size && c.groups.size <= CROWDED);
  const { depth, groups } = fitting.groups.size < 3 && finer ? finer : fitting;

  const first = placeAt(shelf[0]!, depth);
  if (groups.size === 1 && (options.isInside || first.by === 'kind')) {
    // Nothing left to group by. The ones that matter most are drawn, the others in one solid.
    const shown = (options.isInside ? INSIDE : room) - 1;
    if (shelf.length <= shown + 1) return shelf.map(single);
    const place = options.isInside ? null : first;
    return [...shelf.slice(0, shown).map(single), rest(shelf.slice(shown), place, options)];
  }
  const solids = [...groups.values()]
    .sort((a, b) => b.length - a.length)
    .map((members) =>
      members.length === 1
        ? single(members[0]!)
        : group(members, placeAt(members[0]!, depth), options),
    );
  if (solids.length <= Math.max(room, CROWDED)) return solids;
  const left = solids.slice(room - 1).flatMap((s) => s.parts);
  return [...solids.slice(0, room - 1), rest(left, null, options)];
}

function group(members: readonly Part[], place: Place, { open, all, role }: Arrangement): Solid {
  const { kind, layer } = members[0]!;
  let total = 0;
  for (const p of all.values())
    if (p.kind === kind && p.layer === layer && isIn(place, p)) total += 1;
  const count = members.length < total ? `${members.length} of ${total}` : `${total}`;
  return {
    id: `${role} ${layer} ${kind} ${placeKey(place)}`,
    label: `${groupName(place, open)} (${count})`,
    sublabel: placesOf(members[0]!),
    layer,
    kind: GROUP_SHAPE[kind] ?? kind,
    status: 'idle',
    parts: members,
    group: { place },
  };
}

function rest(members: readonly Part[], place: Place | null, { role }: Arrangement): Solid {
  const { kind, layer } = members[0]!;
  return {
    id: `${role} ${layer} ${kind} more`,
    label: `${members.length} more ${KIND_WORD[kind].many.toLowerCase()}`,
    layer,
    kind: GROUP_SHAPE[kind] ?? kind,
    status: 'idle',
    parts: members,
    group: { place },
  };
}

/** The other ends of links that have one end in `inside`. */
function around(inside: ReadonlySet<string>, links: Links, way: 'both' | 'used'): Set<string> {
  const found = new Set<string>();
  for (const [from, to] of links) {
    if (inside.has(from) && !inside.has(to)) found.add(to);
    if (way === 'both' && inside.has(to) && !inside.has(from)) found.add(from);
  }
  return found;
}

export function drawMap(graph: PartGraph, links: Links, view: MapView): Picture {
  const { hidden, place, selected, reached } = view;
  const all = graph.parts;
  const visible = [...all.values()].filter((p) => !hidden.has(p.kind) || p === selected);
  const hit = new Set(reached.map((r) => r.part.id));
  if (selected) hit.add(selected.id);
  const pick = (ids: ReadonlySet<string>) => visible.filter((p) => ids.has(p.id));
  const main = { room: ROOM, open: place, isInside: place !== null, all };
  const aside = { upTo: ASIDE, room: ROOM_ASIDE, open: place, all };

  let solids: Solid[];
  if (selected && (view.focus || place || visible.length > SINGLE)) {
    const others = pick(hit).filter((p) => p !== selected);
    const direct = new Set(reached.filter((r) => r.distance === 1).map((r) => r.part.id));
    const isSplit = others.length > REACHED && direct.size <= NEAREST;
    const nearest = isSplit ? pick(direct) : [];
    const farther = others.filter((p) => !nearest.includes(p));
    const used = pick(around(new Set([selected.id]), links, 'used')).filter((p) => !hit.has(p.id));
    solids = [
      single(selected),
      ...nearest.map(single),
      ...arrange(
        farther.filter((p) => !place || isIn(place, p)),
        { ...main, upTo: REACHED, role: 'reached' },
      ),
      ...arrange(
        farther.filter((p) => place && !isIn(place, p)),
        { ...aside, role: 'elsewhere' },
      ),
      ...arrange(used, { ...aside, role: 'used' }),
    ];
  } else if (place) {
    const inside = visible.filter((p) => isIn(place, p));
    const neighbours = pick(around(new Set(inside.map((p) => p.id)), links, 'both'));
    solids = [
      ...arrange(inside, { ...main, upTo: INSIDE, role: 'inside' }),
      ...arrange(neighbours, { ...aside, role: 'neighbour' }),
    ];
  } else solids = arrange(visible, { ...main, upTo: SINGLE, role: 'all' });

  return compose(solids, links, hit);
}

function compose(solids: readonly Solid[], links: Links, hit: ReadonlySet<string>): Picture {
  const solidOf = new Map(solids.flatMap((s) => s.parts.map((p) => [p.id, s.id] as const)));
  const edges = new Map<string, { from: string; to: string }>();
  for (const [dependent, dependency] of links) {
    let [from, to] = [solidOf.get(dependent), solidOf.get(dependency)];
    if (!from || !to || from === to) continue;
    // The scene sends its wave to everything that depends on what it has reached. The engine knows
    // dependents that a change does not reach, such as the other routes of a file that mounts a
    // router. Turned round, their link stays where it is and the wave does not take it.
    if (hit.has(dependency) && !hit.has(dependent)) [from, to] = [to, from];
    edges.set(`${from}\n${to}`, { from, to });
  }
  return {
    nodes: solids.map(({ parts: _parts, group: _group, ...node }) => node),
    edges: [...edges.values()],
    layers: layerNames(solids),
    solids: new Map(solids.map((s) => [s.id, s])),
    solidOf,
    isGrouped: solids.some((s) => s.group),
  };
}

/** Caption per plate that is in use. */
export function layerNames(nodes: ReadonlyArray<{ layer: number }>): string[] {
  return [...new Set(nodes.map((n) => n.layer))].sort((a, b) => a - b).map((l) => LAYER_NAMES[l]!);
}
