import { KIND_WORD, PART_KINDS, repoName, type Part, type PartKind } from './parts';

/**
 * A place is a piece of the project that can be opened on the map: a repository, a component, a
 * folder, the start of a route, or all parts of one kind. It is written as one string, because the
 * URL holds it and a solid on the map is named after it.
 */

export type Place =
  | { by: 'repo'; repoKey: string }
  | { by: 'component'; id: string; name: string; repoKey: string }
  /** `path` ends in "*" for what lies directly in a folder, without the folders below. */
  | { by: 'folder' | 'route'; repoKey: string; path: string }
  | { by: 'kind'; kind: PartKind };

export function placeKey(place: Place): string {
  if (place.by === 'repo') return `repo:${place.repoKey}`;
  if (place.by === 'component') return place.id;
  if (place.by === 'kind') return `kind:${place.kind}`;
  return `${place.by}:${place.repoKey}:${place.path}`;
}

const FILES: ReadonlySet<string> = new Set<PartKind>(['module', 'migration', 'testSuite']);
const trim = (path: string) => path.replace(/\/?\*$/, '');

export function isIn(place: Place, part: Part): boolean {
  if (place.by === 'kind') return part.kind === place.kind;
  if (place.by === 'component') return part.componentId === place.id;
  if (!part.repoKeys.includes(place.repoKey)) return false;
  if (place.by === 'repo') return true;
  if (place.by === 'folder' ? !FILES.has(part.kind) : part.kind !== 'endpoint') return false;
  const path = trim(place.path);
  return part.within === path || (!place.path.endsWith('*') && part.within.startsWith(`${path}/`));
}

/** The place that a key stands for. Null when nothing in this graph is there any more. */
export function parsePlace(key: string | null, parts: ReadonlyMap<string, Part>): Place | null {
  if (!key) return null;
  const [by = '', repoKey = '', ...rest] = key.split(':');
  const path = rest.join(':');
  let place: Place;
  if (by === 'kind') {
    const kind = PART_KINDS.find((k) => k === repoKey);
    if (!kind) return null;
    place = { by, kind };
  } else if (by === 'component') {
    const member = [...parts.values()].find((p) => p.componentId === key);
    if (!member) return null;
    place = { by, id: key, name: member.componentName || path, repoKey };
  } else if (by === 'repo') place = { by, repoKey };
  else if (by === 'folder' || by === 'route') place = { by, repoKey, path };
  else return null;
  for (const part of parts.values()) if (isIn(place, part)) return place;
  return null;
}

const asRoute = (path: string) => `/${path}`;

/** What to call a place on its own: "src/services", "Checkout", "shop-api". */
export function placeName(place: Place): string {
  if (place.by === 'repo') return repoName(place.repoKey);
  if (place.by === 'component') return place.name;
  if (place.by === 'kind') return KIND_WORD[place.kind].many;
  if (place.path === '*') return place.by === 'route' ? '/' : 'Top level';
  return place.by === 'route' ? asRoute(place.path) : place.path;
}

/** The way from the repository down to a place, as places of their own. */
export function wayTo(place: Place): Array<{ place: Place; name: string }> {
  if (place.by === 'repo' || place.by === 'kind') return [{ place, name: placeName(place) }];
  const { repoKey } = place;
  const repo = { place: { by: 'repo', repoKey } as const, name: repoName(repoKey) };
  if (place.by === 'component') return [repo, { place, name: place.name }];
  // A route is one thing to a reader, "/api/orders", while folders are entered one by one.
  if (place.by === 'route' || place.path === '*') return [repo, { place, name: placeName(place) }];
  const segments = place.path.split('/');
  return [
    repo,
    ...segments.map((name, i) => ({
      place: { by: 'folder', repoKey, path: segments.slice(0, i + 1).join('/') } as const,
      name,
    })),
  ];
}

/**
 * The places that a part belongs to, from its repository down to its own folder. Groups on the map
 * are formed on one of these levels.
 */
export function levelsOf(part: Part): Place[] {
  const repoKey = part.repoKeys[0];
  if (part.kind === 'collection' || part.kind === 'envVar' || !repoKey)
    return [{ by: 'kind', kind: part.kind }];
  const by = part.kind === 'endpoint' ? 'route' : 'folder';
  const segments = part.within.split('/').filter(Boolean);
  const levels = segments.map(
    (_, i) => ({ by, repoKey, path: segments.slice(0, i + 1).join('/') }) as const,
  );
  return [
    { by: 'repo', repoKey },
    ...levels,
    { by, repoKey, path: part.within ? `${part.within}/*` : '*' },
  ];
}

const SEGMENTS = 3;

/** Name of a group on the map. Inside an open folder only the rest of the path is news. */
export function groupName(place: Place, open: Place | null): string {
  if (place.by !== 'folder' && place.by !== 'route') return placeName(place);
  const name = placeName(place);
  if (place.by === 'route') return name;
  const outer =
    open?.by === 'folder' && open.repoKey === place.repoKey && !open.path.endsWith('*')
      ? `${open.path}/`
      : null;
  if (outer && name.startsWith(outer) && name.length > outer.length)
    return name.slice(outer.length) === '*' ? name : name.slice(outer.length);
  const segments = name.split('/');
  return segments.length > SEGMENTS ? `…/${segments.slice(-SEGMENTS).join('/')}` : name;
}
