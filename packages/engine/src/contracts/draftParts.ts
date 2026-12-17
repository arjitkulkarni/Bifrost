/**
 * Building blocks shared by all contract evidence: keys, locations, related graph nodes, wording.
 */
import { nodeId, type EvidenceDraft, type Shape, type SourceLocation } from '@bifrost/shared';
import { listText, MAX_DETAIL_ITEMS, sortedUnique } from '../checks/common';
import type { ConsumerCall } from '../types';
import { toPosix } from '../util/paths';
import { ROOT } from './diffShapes';
import type { IndexedEndpoint } from './endpoints';
import { uniqueLocations } from './findings';
import type { Project } from './project';
import { followPath } from './readPath';

export const CHECK_NAME = 'API contract compatibility';

export const labelOf = (e: { method: string; path: string }): string => `${e.method} ${e.path}`;

export const contractKey = (label: string, consumer: { repoKey: string; file: string }): string =>
  `contract:${label}:${consumer.repoKey}/${toPosix(consumer.file)}`;

/** Evidence is read across repositories, so every location names its repository. */
export const placeText = (l: SourceLocation): string => `${l.repoKey} ${toPosix(l.file)}:${l.line}`;

export const placesText = (locations: readonly SourceLocation[]): string =>
  listText(sortedUnique(locations.map(placeText)));

export const sentence = (text: string): string => (/[.!?…]$/.test(text) ? text : `${text}.`);

const MAX_INLINE = 240;

/** Shape text inside a sentence; the complete text is in the details. */
export const inline = (text: string): string =>
  text.length > MAX_INLINE ? `${text.slice(0, MAX_INLINE)}…` : text;

export const shortSha = (sha: string): string => sha.slice(0, 7);

/** Where a field is declared. Field names that contain dots cannot be split back and give nothing. */
export function fieldLocation(shape: Shape | undefined, field: string): SourceLocation | undefined {
  if (field === ROOT) return undefined;
  const result = followPath(shape, field.split('.'));
  const isFound = result.state === 'present' || result.state === 'optional';
  return isFound ? result.steps[result.steps.length - 1]?.location : undefined;
}

/** Nodes of an endpoint: itself, its handler and its component. */
export function endpointNodes(project: Project, endpoint: IndexedEndpoint): string[] {
  const { repoKey, method, path, handlerFile, componentKey } = endpoint.info;
  const side = project.head.endpoints.has(endpoint.key) ? project.head : project.base;
  const files = side.files.get(repoKey);
  const component = componentKey ?? files?.componentKeyOf(handlerFile);
  return [
    nodeId.endpoint(repoKey, method, path),
    files?.nodeFor(handlerFile) ?? nodeId.module(repoKey, toPosix(handlerFile)),
    ...(component === undefined ? [] : [nodeId.component(repoKey, component)]),
  ];
}

/** Nodes of a consumer: the calling file, the files that read the response, and their components. */
export function consumerNodes(project: Project, calls: readonly ConsumerCall[]): string[] {
  const places = calls.flatMap((c) => [
    { repoKey: c.repoKey, file: c.file, componentKey: c.componentKey },
    ...c.reads.map((r) => ({ ...r.location, componentKey: undefined })),
  ]);
  return sortedUnique(
    places.flatMap(({ repoKey, file, componentKey }) => {
      const files = project.head.files.get(repoKey);
      const component = componentKey ?? files?.componentKeyOf(file);
      return [
        files?.nodeFor(file) ?? nodeId.module(repoKey, toPosix(file)),
        ...(component === undefined ? [] : [nodeId.component(repoKey, component)]),
      ];
    }),
  );
}

export const plainLocation = ({ repoKey, file, line, column }: SourceLocation) => ({
  repoKey,
  file: toPosix(file),
  line,
  ...(column === undefined ? {} : { column }),
});

/** Consumer entries for the details: one per call, with the fields that were seen being read. */
export function consumerDetails(calls: readonly ConsumerCall[]) {
  return calls.slice(0, MAX_DETAIL_ITEMS).map((c) => ({
    repoKey: c.repoKey,
    file: toPosix(c.file),
    line: c.location.line,
    reads: sortedUnique(c.reads.map((r) => r.path.join('.')))
      .slice(0, MAX_DETAIL_ITEMS)
      .join(', '),
  }));
}

export const limitedLocations = (locations: readonly SourceLocation[]) =>
  uniqueLocations(locations).slice(0, MAX_DETAIL_ITEMS).map(plainLocation);

export function draft(
  project: Project,
  parts: Pick<
    EvidenceDraft,
    'key' | 'status' | 'severity' | 'required' | 'title' | 'summary' | 'details'
  > & {
    relatedNodeIds: string[];
    at: SourceLocation;
    reproduce: string;
  },
): EvidenceDraft {
  const { at, relatedNodeIds, reproduce, ...rest } = parts;
  const { baseSha, headSha } = project.input;
  return {
    ...rest,
    category: 'api_contract',
    checkName: CHECK_NAME,
    executor: 'static',
    source: { repoKey: at.repoKey, file: toPosix(at.file), line: at.line, baseSha, headSha },
    relatedNodeIds: sortedUnique(relatedNodeIds),
    reproduce: { description: reproduce },
  };
}
