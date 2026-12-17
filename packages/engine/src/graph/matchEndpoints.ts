/**
 * Pairs an HTTP call with the endpoint that serves it.
 *
 * Routers disagree on precedence and registration order is not visible across files, so a pair is
 * only reported when one endpoint is at least as specific as every other candidate in every path
 * segment. Anything else is returned as ambiguous instead of being decided by a guess.
 */
import type { HttpMethod } from '@bifrost/shared';
import { compareText } from '../checks/common';
import type { ConsumerCall, EndpointInfo } from '../types';
import { normalizeRoutePath, PARAM } from '../util/paths';

export type ConsumerMatch =
  | { endpoint: EndpointInfo; confidence: 'static' | 'inferred' }
  | { ambiguous: EndpointInfo[] }
  | null;

export type EndpointMatcher = (call: ConsumerCall) => ConsumerMatch;

/** The identity of an endpoint everywhere in the engine. */
export const endpointKey = (e: { repoKey: string; method: string; path: string }): string =>
  `${e.repoKey} ${e.method} ${e.path}`;

interface CompiledEndpoint {
  endpoint: EndpointInfo;
  key: string;
  segments: string[];
  /** Index of the first wildcard segment, or -1. */
  wildcard: number;
}

/**
 * How a candidate matched, best first. `possible` means that a computed URL segment stands where
 * the route has a fixed word: `/users/${x}` can reach `/users/me`, but nothing shows that it does.
 */
const TIERS = ['exact', 'suffix', 'wildcard', 'possible'] as const;
type Tier = (typeof TIERS)[number];

interface Candidate extends CompiledEndpoint {
  tier: Tier;
  /** Specificity per compared segment, used to rank candidates. */
  scores: number[];
  methodRank: number;
  /** The base path that the stripped base URL would have to contain. */
  skipped: string[];
}

const SAME = 2;
const CAPTURED = 1;
const MAYBE = 0;

const segmentsOf = (path: string) => normalizeRoutePath(path).split('/').filter(Boolean);

/** Prepares the endpoints once, so that matching thousands of calls stays cheap. */
export function createEndpointMatcher(endpoints: readonly EndpointInfo[]): EndpointMatcher {
  const compiled = compile(endpoints);
  return (call) => match(call, compiled);
}

export function matchConsumer(call: ConsumerCall, endpoints: EndpointInfo[]): ConsumerMatch {
  return createEndpointMatcher(endpoints)(call);
}

/** Methods served at exactly the called path; explains calls that fail only because of the method. */
export function methodsServedAt(
  call: ConsumerCall,
  endpoints: readonly EndpointInfo[],
): HttpMethod[] {
  const methods = new Set<HttpMethod>();
  const segments = segmentsOf(call.path);
  for (const candidate of compile(endpoints)) {
    const result = comparePaths(segments, candidate, call.hadBaseUrlPrefix);
    if (result?.tier === 'exact' || result?.tier === 'suffix')
      methods.add(candidate.endpoint.method);
  }
  return [...methods].sort(compareText);
}

/**
 * The host when the URL names one literally. Nothing in the repositories says where they are
 * deployed, so a call to `https://api.example.com/users` may or may not reach our `/users`.
 */
export function remoteHostOf(call: ConsumerCall): string | undefined {
  const host = /^\s*["'`]?(?:https?:)?\/\/([^/"'`$?#\s]{1,253})/i.exec(
    call.rawUrl.slice(0, 300),
  )?.[1];
  if (host === undefined) return undefined;
  const name = host
    .toLowerCase()
    .replace(/^[^@]*@/, '')
    .replace(/:\d*$/, '');
  const isLocal = /^(localhost|.+\.localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1\])$/.test(name);
  return isLocal ? undefined : name;
}

function compile(endpoints: readonly EndpointInfo[]): CompiledEndpoint[] {
  const compiled = endpoints.map((endpoint) => {
    const segments = segmentsOf(endpoint.path);
    return {
      endpoint,
      key: endpointKey(endpoint),
      segments,
      wildcard: segments.findIndex((s) => s.startsWith('*')),
    };
  });
  // A route registered twice is served by its first registration, so the earliest one leads.
  return compiled.sort(
    (a, b) =>
      compareText(a.key, b.key) ||
      compareText(a.endpoint.handlerFile, b.endpoint.handlerFile) ||
      a.endpoint.location.line - b.endpoint.location.line ||
      (a.endpoint.location.column ?? 0) - (b.endpoint.location.column ?? 0),
  );
}

function methodRankOf(call: HttpMethod, endpoint: HttpMethod): number {
  if (call === endpoint) return 2;
  // Express answers HEAD with the GET handler when there is no HEAD route.
  if (endpoint === 'ALL' || (call === 'HEAD' && endpoint === 'GET')) return 1;
  return 0;
}

function comparePaths(
  call: readonly string[],
  candidate: CompiledEndpoint,
  hadBaseUrlPrefix: boolean,
): Pick<Candidate, 'tier' | 'scores' | 'skipped'> | null {
  const { segments, wildcard } = candidate;
  if (wildcard >= 0) {
    // A bare catch-all is a fallback page or a 404 handler, not a contract with the caller.
    if (wildcard === 0 || candidate.endpoint.method === 'ALL' || call.length < wildcard)
      return null;
    const scores = scoreSegments(call.slice(0, wildcard), segments.slice(0, wildcard));
    return scores && !scores.includes(MAYBE) ? { tier: 'wildcard', scores, skipped: [] } : null;
  }

  const offset = segments.length - call.length;
  if (offset < 0 || (offset > 0 && (!hadBaseUrlPrefix || call.length === 0))) return null;
  const scores = scoreSegments(call, segments.slice(offset));
  if (!scores) return null;
  // Without one fixed word in common, "/:param" would pair with any route of the same length.
  const sharesWord = call.some((s, i) => s !== PARAM && s === segments[offset + i]);
  if (offset > 0 && !sharesWord) return null;
  if (scores.includes(MAYBE)) return sharesWord ? { tier: 'possible', scores, skipped: [] } : null;
  return { tier: offset === 0 ? 'exact' : 'suffix', scores, skipped: segments.slice(0, offset) };
}

function scoreSegments(call: readonly string[], route: readonly string[]): number[] | null {
  const scores: number[] = [];
  for (let i = 0; i < call.length; i += 1) {
    if (call[i] === route[i]) scores.push(SAME);
    else if (route[i] === PARAM) scores.push(CAPTURED);
    else if (call[i] === PARAM) scores.push(MAYBE);
    else return null;
  }
  return scores;
}

function match(call: ConsumerCall, endpoints: readonly CompiledEndpoint[]): ConsumerMatch {
  const segments = segmentsOf(call.path);
  const candidates: Candidate[] = [];
  for (const endpoint of endpoints) {
    const methodRank = methodRankOf(call.method, endpoint.endpoint.method);
    if (methodRank === 0) continue;
    const result = comparePaths(segments, endpoint, call.hadBaseUrlPrefix);
    if (result) candidates.push({ ...endpoint, ...result, methodRank });
  }

  const tier = TIERS.find((t) => candidates.some((c) => c.tier === t));
  if (tier === undefined) return null;
  const best = uniqueByKey(mostSpecific(candidates.filter((c) => c.tier === tier)));
  const ambiguous = () => ({ ambiguous: best.map((c) => c.endpoint) });
  if (tier === 'possible' || remoteHostOf(call) !== undefined) return ambiguous();

  if (best.length === 1) {
    const isProven = tier === 'exact' && !call.hadBaseUrlPrefix;
    return { endpoint: best[0]!.endpoint, confidence: isProven ? 'static' : 'inferred' };
  }
  // A relative URL goes to the page's own origin first, so the caller's own repository is likelier.
  const own = best.filter((c) => c.endpoint.repoKey === call.repoKey);
  if (!call.hadBaseUrlPrefix && own.length === 1) {
    return { endpoint: own[0]!.endpoint, confidence: 'inferred' };
  }
  return ambiguous();
}

function mostSpecific(candidates: Candidate[]): Candidate[] {
  // A base URL is a constant, so it cannot contain the parameter that such a route would need.
  const plain = candidates.filter((c) => !c.skipped.includes(PARAM));
  const pool = plain.length > 0 ? plain : candidates;
  // Compare the few distinct score patterns, not every pair of candidates.
  const patterns = [...new Map(pool.map((c) => [c.scores.join(), c.scores])).values()];
  const best = new Set(
    patterns.filter((p) => !patterns.some((other) => dominates(other, p))).map((p) => p.join()),
  );
  const undominated = pool.filter((c) => best.has(c.scores.join()));
  const bestMethod = Math.max(...undominated.map((c) => c.methodRank));
  return undominated.filter((c) => c.methodRank === bestMethod);
}

/** At least as specific in every segment and more specific in one. */
function dominates(a: readonly number[], b: readonly number[]): boolean {
  let isStrict = false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]! < b[i]!) return false;
    if (a[i]! > b[i]!) isStrict = true;
  }
  return isStrict;
}

function uniqueByKey(candidates: Candidate[]): Candidate[] {
  const seen = new Set<string>();
  return candidates.filter((c) => !seen.has(c.key) && seen.add(c.key));
}
