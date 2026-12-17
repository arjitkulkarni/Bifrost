/**
 * Endpoints by key, and their contract differences between base and head.
 */
import type { Shape, SourceLocation } from '@bifrost/shared';
import { compareText, sortedUnique } from '../checks/common';
import { endpointKey } from '../graph/matchEndpoints';
import type { ContractChange, EndpointInfo, RepoModel } from '../types';
import { toPosix } from '../util/paths';
import { diffShapes, isEmptyDiff } from './diffShapes';

export interface IndexedEndpoint {
  key: string;
  info: EndpointInfo;
  /** Undefined when the response could not be determined. */
  response: Shape | undefined;
  /** Body of failed requests, when the repository shows it. Not part of the contract. */
  errorResponse: Shape | undefined;
  /** Where the response is produced: the res.json() call if known, else the route. */
  location: SourceLocation;
  /** Handler and every file that contributes to the response. */
  files: string[];
}

/**
 * The same method and path can be registered more than once, for example by two servers in one
 * repository. Either one may answer, so the contract is the union of their responses.
 */
export function indexEndpoints(models: readonly RepoModel[]): Map<string, IndexedEndpoint> {
  const groups = new Map<string, EndpointInfo[]>();
  for (const endpoint of models.flatMap((m) => m.endpoints)) {
    const key = endpointKey(endpoint);
    const group = groups.get(key);
    if (group) group.push(endpoint);
    else groups.set(key, [endpoint]);
  }

  const index = new Map<string, IndexedEndpoint>();
  for (const key of [...groups.keys()].sort(compareText)) {
    const group = groups
      .get(key)!
      .sort(
        (a, b) => compareText(a.handlerFile, b.handlerFile) || a.location.line - b.location.line,
      );
    const info = group[0]!;
    const responses = group.map((e) => (e.responseSource === 'unknown' ? undefined : e.response));
    const errors = group.flatMap((e) => e.errorResponse ?? []);
    index.set(key, {
      key,
      info,
      response: mergeResponses(responses),
      errorResponse: errors.length > 0 ? mergeResponses(errors) : undefined,
      location: info.responseLocation ?? info.location,
      files: sortedUnique(
        group.flatMap((e) => [e.handlerFile, ...e.responseDependsOn]).map(toPosix),
      ),
    });
  }
  return index;
}

function mergeResponses(responses: ReadonlyArray<Shape | undefined>): Shape | undefined {
  const known = responses.filter((r) => r !== undefined);
  if (known.length < responses.length) return undefined;
  return known.length === 1 ? known[0] : { kind: 'union', options: known };
}

export function diffEndpointContracts(base: RepoModel[], head: RepoModel[]): ContractChange[] {
  const before = indexEndpoints(base);
  const after = indexEndpoints(head);
  const changes: ContractChange[] = [];

  for (const key of sortedUnique([...before.keys(), ...after.keys()])) {
    const old = before.get(key);
    const now = after.get(key);
    const { repoKey, method, path } = (now ?? old)!.info;
    const identity = { endpointKey: key, repoKey, method, path };
    if (old && now) {
      const diff = diffShapes(old.response, now.response);
      if (isEmptyDiff(diff)) continue;
      changes.push({
        ...identity,
        change: 'modified',
        removedFields: diff.removedFields,
        addedFields: diff.addedFields,
        typeChanges: diff.typeChanges.map(({ field, from, to }) => ({ field, from, to })),
        possibleRenames: diff.possibleRenames,
        location: now.location,
      });
    } else {
      changes.push({
        ...identity,
        change: now ? 'added' : 'removed',
        removedFields: [],
        addedFields: [],
        typeChanges: [],
        possibleRenames: [],
        location: (now ?? old)!.info.location,
      });
    }
  }
  return changes;
}
