import picomatch from 'picomatch';
import type { BifrostRepoConfig } from '@bifrost/shared';

/**
 * Route-path utilities shared by producer extraction, consumer extraction and matching.
 * A normalised path has a leading slash, no trailing slash, no query string, and every
 * dynamic segment replaced by ":param" so `/users/:id`, `/users/{id}` and `/users/${id}`
 * all become `/users/:param`.
 */

export const PARAM = ':param';

export function normalizeRoutePath(raw: string): string {
  let p = raw.trim();
  const q = p.search(/[?#]/);
  if (q >= 0) p = p.slice(0, q);
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/{2,}/g, '/');
  const segments = p
    .split('/')
    .filter((s, i) => i === 0 || s.length > 0)
    .map((segment) => {
      if (segment === '') return segment;
      if (/^:[\w$]+\??$/.test(segment)) return PARAM; // express :id / :id?
      if (/^\{[^}]+\}$/.test(segment)) return PARAM; // openapi {id}
      if (/^\[[^\]]+\]$/.test(segment)) return PARAM; // next.js [id]
      if (/\$\{[^}]*\}/.test(segment) || segment === PARAM) return PARAM; // template literal part
      return segment;
    });
  let out = segments.join('/');
  if (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1);
  return out || '/';
}

export function joinRoutePaths(prefix: string, path: string): string {
  if (!prefix || prefix === '/') return normalizeRoutePath(path);
  if (!path || path === '/') return normalizeRoutePath(prefix);
  return normalizeRoutePath(`${prefix.replace(/\/$/, '')}/${path.replace(/^\//, '')}`);
}

const segmentsOf = (p: string) => normalizeRoutePath(p).split('/').filter(Boolean);

const segmentMatches = (a: string, b: string) => a === b || a === PARAM || b === PARAM;

/** Exact structural match: same number of segments, params match any segment. */
export function routePathsMatch(a: string, b: string): boolean {
  const sa = segmentsOf(a);
  const sb = segmentsOf(b);
  if (sa.length !== sb.length) {
    // Express wildcard on either side.
    const wa = sa.indexOf('*');
    const wb = sb.indexOf('*');
    if (wa >= 0)
      return sa.slice(0, wa).every((s, i) => sb[i] !== undefined && segmentMatches(s, sb[i]!));
    if (wb >= 0)
      return sb.slice(0, wb).every((s, i) => sa[i] !== undefined && segmentMatches(s, sa[i]!));
    return false;
  }
  return sa.every((s, i) => segmentMatches(s, sb[i]!));
}

/**
 * Suffix match for consumers whose base URL was stripped: the consumer's segments must
 * match the tail of the endpoint's segments, e.g. consumer `/users/:param` matches
 * endpoint `/api/users/:param`. Returns false for single-segment consumers to avoid noise.
 */
export function routePathSuffixMatch(consumerPath: string, endpointPath: string): boolean {
  const c = segmentsOf(consumerPath);
  const e = segmentsOf(endpointPath);
  if (c.length === 0 || c.length > e.length) return false;
  if (c.length === 1 && c[0] === PARAM) return false;
  const offset = e.length - c.length;
  return c.every((s, i) => segmentMatches(s, e[offset + i]!));
}

/** Normalise a filesystem path to repository-relative POSIX form. */
export function toPosix(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/** Resolve the component that owns a file, using the first matching component's globs. */
export function componentKeyForFile(
  config: BifrostRepoConfig | null,
  file: string,
): string | undefined {
  if (!config) return undefined;
  const posix = toPosix(file);
  for (const component of config.components) {
    const isMatch = picomatch(component.paths, { dot: true });
    if (isMatch(posix)) return component.id;
  }
  return undefined;
}

/** True when `file` matches any of the glob patterns. */
export function matchesAny(patterns: string[], file: string): boolean {
  if (patterns.length === 0) return false;
  return picomatch(patterns, { dot: true })(toPosix(file));
}
