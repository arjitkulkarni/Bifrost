/**
 * What the code around one request needs from the response, field by field.
 *
 * A read alone does not say that the field has to be there: `user.fullName ?? user.name` works with
 * either of two fields, and `if (body.error)` asks a question that only failed requests answer.
 */
import type { FieldRead, Shape, SourceLocation } from '@bifrost/shared';
import type { ConsumerCall } from '../types';
import type { IndexedEndpoint } from './endpoints';
import { followPath } from './readPath';

export interface FieldUse {
  path: string[];
  places: Place[];
}

export interface Place {
  location: SourceLocation;
  /**
   * Set when the place can do without the field: the fields that are used instead, or none when it
   * only guards against the absence.
   */
  alternatives?: string[][];
  /** Only known by the declared type, see `ConsumerCall.sharedReads`. */
  isShared?: boolean;
}

export const locationsOf = (use: FieldUse): SourceLocation[] => use.places.map((p) => p.location);

/** Does every place allow for the absence of the field in some way? */
export const isGuarded = (use: FieldUse): boolean =>
  use.places.every((p) => p.isShared || p.alternatives !== undefined);

export const readKey = (path: readonly string[]): string => JSON.stringify(path);

const placeKey = ({ path, location: l }: FieldRead): string =>
  JSON.stringify([path, l.repoKey, l.file, l.line, l.column]);

/** What the code around a read uses when the field is absent; undefined when it relies on it. */
export function alternativesAt(call: ConsumerCall): (read: FieldRead) => string[][] | undefined {
  const fallbacks = new Map((call.fallbacks ?? []).map((f) => [placeKey(f), f.alternatives]));
  return (read) => fallbacks.get(placeKey(read));
}

/** Fields that this call reads itself, by path. */
export function usesOf(
  call: ConsumerCall,
  base: IndexedEndpoint | undefined,
  head: IndexedEndpoint,
): Map<string, FieldUse> {
  const shared = new Set(call.sharedReads?.map(placeKey));
  const own = [
    ...call.reads.filter((r) => !shared.has(placeKey(r))),
    ...failureReadsThatCount(call, base, head),
  ];
  const alternativesOf = alternativesAt(call);
  const uses = new Map<string, FieldUse>();
  for (const read of own) {
    const { path, location } = read;
    if (path.length === 0) continue;
    const alternatives = alternativesOf(read);
    const use = uses.get(readKey(path)) ?? { path, places: [] };
    use.places.push({ location, ...(alternatives ? { alternatives } : {}) });
    uses.set(readKey(path), use);
  }
  // Places that are only known by the declared type are cited too, once the field is known to be read.
  for (const { path, location } of call.sharedReads ?? [])
    uses.get(readKey(path))?.places.push({ location, isShared: true });
  return uses;
}

/**
 * `job.error ? job.error.text : …` concerns the successful response only if that has an `error`.
 * Otherwise the branch runs for failed requests, whose bodies are not part of the contract.
 */
function failureReadsThatCount(
  call: ConsumerCall,
  base: IndexedEndpoint | undefined,
  head: IndexedEndpoint,
): FieldRead[] {
  const contract = base?.response ?? head.response;
  return (call.failureReads ?? []).filter(
    ({ path, flag, isHttpError }) =>
      !isHttpError &&
      isReturned(contract, path) &&
      (flag === undefined || isReturned(contract, flag)) &&
      !isReturned(head.errorResponse, path),
  );
}

export function isReturned(shape: Shape | undefined, path: readonly string[]): boolean {
  if (shape === undefined) return false;
  const { state } = followPath(shape, path);
  return state === 'present' || state === 'optional';
}

/** Fields that only failed requests are expected to have, so that their absence proves nothing. */
export const isFailureField = (head: IndexedEndpoint, path: readonly string[]): boolean =>
  /^errors?$/i.test(path[0] ?? '') || isReturned(head.errorResponse, path);
