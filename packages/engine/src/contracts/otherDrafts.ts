/**
 * Evidence for everything that is not a field-by-field comparison: removed endpoints, calls that
 * could belong to several endpoints, calls that nobody serves, and changes nobody is known to use.
 */
import type { EvidenceDraft, HttpMethod, SourceLocation } from '@bifrost/shared';
import { listText, MAX_DETAIL_ITEMS, sortedUnique } from '../checks/common';
import { endpointKey, remoteHostOf } from '../graph/matchEndpoints';
import type { ConsumerCall, ContractChange, EndpointInfo } from '../types';
import { toPosix } from '../util/paths';
import { diffShapes } from './diffShapes';
import {
  consumerDetails,
  consumerNodes,
  contractKey,
  draft,
  endpointNodes,
  inline,
  labelOf,
  placesText,
  placeText,
  plainLocation,
  shortSha,
} from './draftParts';
import type { IndexedEndpoint } from './endpoints';
import type { Project } from './project';
import { describeShape, typeSignature } from './shapeView';

const consumerOf = (call: ConsumerCall) => ({
  repoKey: call.repoKey,
  file: toPosix(call.file),
  line: call.location.line,
});

const producerOf = (e: IndexedEndpoint, at: SourceLocation = e.location) => ({
  ...plainLocation(at),
  handlerFile: toPosix(e.info.handlerFile),
});

export function removedDraft(
  project: Project,
  group: {
    removed: IndexedEndpoint;
    calls: ConsumerCall[];
    isInferred: boolean;
    fallback?: IndexedEndpoint;
  },
): EvidenceDraft {
  const { removed, calls, isInferred, fallback } = group;
  const [call] = calls as [ConsumerCall];
  const label = labelOf(removed.info);
  // What is missing is the route itself, so that line is cited and not where it sent its response.
  const routeAt = removed.info.location;
  const { baseSha, headSha } = project.input;
  const isProven = project.canProveRemoval(removed.info.repoKey);
  const replacement = findReplacement(project, removed);
  const places = placesText(calls.map((c) => c.location));

  const parts = [
    isProven
      ? `${label} was served at ${placeText(routeAt)} and is not part of the head any more.`
      : `${label} was served at ${placeText(routeAt)} and was not found in the head, but some routes or files there could not be read, so it may still exist.`,
    `It is still called at ${places}.`,
  ];
  if (replacement) parts.push(`Possible replacement: ${labelOf(replacement)}.`);
  if (fallback)
    parts.push(
      `The request would now reach ${labelOf(fallback.info)}, which is a different route.`,
    );
  if (isInferred)
    parts.push('The call was matched to this endpoint by path, because the base URL is not known.');

  return draft(project, {
    key: contractKey(label, call),
    status: isProven ? 'failed' : 'unknown',
    severity: isProven ? 'critical' : 'high',
    required: true,
    title: isProven
      ? `${label} was removed, but ${call.repoKey} still calls it`
      : `${label} may have been removed, and ${call.repoKey} still calls it`,
    summary: parts.join(' '),
    details: {
      endpointKey: removed.key,
      endpoint: label,
      change: 'removed',
      consumer: consumerOf(call),
      producer: producerOf(removed, routeAt),
      before: describeShape(removed.response),
      after: isProven ? 'endpoint removed' : 'unknown',
      missingReads: [],
      removedFields: [],
      addedFields: [],
      typeChanges: [],
      possibleRenames: replacement ? [{ from: label, to: labelOf(replacement) }] : [],
      consumers: consumerDetails(calls),
      confidence: isInferred ? 'inferred' : 'static',
    },
    relatedNodeIds: [...endpointNodes(project, removed), ...consumerNodes(project, calls)],
    at: routeAt,
    reproduce: `Search for the route ${label} at ${shortSha(baseSha)} and ${shortSha(headSha)}, then open ${places}.`,
  });
}

/** An added route with the same path, or with the same method and response, probably took over. */
function findReplacement(project: Project, removed: IndexedEndpoint): ContractChange | undefined {
  const { repoKey, method, path } = removed.info;
  const added = project.input.contractChanges.filter(
    (c) => c.change === 'added' && c.repoKey === repoKey,
  );
  const samePath = added.filter((c) => c.path === path);
  if (samePath.length === 1) return samePath[0];
  const signature = removed.response && typeSignature(removed.response);
  const sameResponse = added.filter((c) => {
    const response = project.head.endpoints.get(c.endpointKey)?.response;
    return c.method === method && response && signature && typeSignature(response) === signature;
  });
  return sameResponse.length === 1 ? sameResponse[0] : undefined;
}

/** Returns undefined when the pull request touches neither the call nor any possible endpoint. */
export function ambiguousDraft(
  project: Project,
  call: ConsumerCall,
  candidates: readonly EndpointInfo[],
): EvidenceDraft | undefined {
  const keys = sortedUnique(candidates.map(endpointKey));
  const endpoints = keys.flatMap((key) => project.head.endpoints.get(key) ?? []);
  const touched = endpoints.filter((e) => project.isTouched(e));
  const isCallChanged =
    call.repoKey === project.input.prRepoKey && !project.wasRequestedBefore(call);
  if (touched.length === 0 && !isCallChanged) return undefined;

  const about = touched.length > 0 ? touched : endpoints;
  const host = remoteHostOf(call);
  const reason =
    host !== undefined
      ? `The URL names the host ${host}, and nothing in the repositories shows whether that is the service of this project`
      : endpoints.length > 1
        ? `The URL fits ${endpoints.length} endpoints equally well`
        : 'The URL has a computed part where the route has a fixed word';
  const names = listText(about.map((e) => `${labelOf(e.info)} (${e.info.repoKey})`));
  const label = `${call.method} ${call.path}`;

  return draft(project, {
    key: contractKey(label, call),
    status: 'warning',
    severity: 'medium',
    required: false,
    title: `A call in ${call.repoKey} could not be assigned to one endpoint`,
    summary:
      `${reason}, so its contract was not compared (${placeText(call.location)}). ` +
      `${touched.length > 0 ? 'Changed by this pull request' : 'Possible endpoints'}: ${names}.`,
    details: {
      endpointKey: about[0]?.key ?? null,
      endpoint: label,
      consumer: consumerOf(call),
      producer: about[0] ? producerOf(about[0]) : null,
      candidates: keys.slice(0, MAX_DETAIL_ITEMS),
      before: 'not compared',
      after: 'not compared',
      missingReads: [],
      removedFields: [],
      addedFields: [],
      typeChanges: [],
      possibleRenames: [],
      consumers: consumerDetails([call]),
      confidence: 'inferred',
    },
    relatedNodeIds: [
      ...about.flatMap((e) => endpointNodes(project, e)),
      ...consumerNodes(project, [call]),
    ],
    at: call.location,
    reproduce: `Check which service answers ${label} when it is called at ${placeText(call.location)}.`,
  });
}

/** A call that this pull request adds although no connected repository answers it. */
export function unservedDraft(
  project: Project,
  call: ConsumerCall,
  otherMethods: readonly HttpMethod[],
): EvidenceDraft {
  const label = `${call.method} ${call.path}`;
  const hint =
    otherMethods.length > 0
      ? `The path exists, but only for ${listText(otherMethods)}.`
      : 'It may belong to a service that is not connected, or the path may be wrong.';
  return draft(project, {
    key: contractKey(label, call),
    status: 'warning',
    severity: 'medium',
    required: false,
    title: `No connected repository serves ${label}`,
    summary: `This pull request adds a call to ${label} (${placeText(call.location)}). ${hint}`,
    details: {
      endpointKey: null,
      endpoint: label,
      consumer: consumerOf(call),
      producer: null,
      servedMethods: [...otherMethods],
      before: 'unknown',
      after: 'unknown',
      missingReads: [],
      removedFields: [],
      addedFields: [],
      typeChanges: [],
      possibleRenames: [],
      consumers: consumerDetails([call]),
      confidence: 'inferred',
    },
    relatedNodeIds: consumerNodes(project, [call]),
    at: call.location,
    reproduce: `Open ${placeText(call.location)} and look for the route ${label} in the connected repositories.`,
  });
}

/** Returns undefined for changes that cannot break anyone, such as added fields. */
export function unconsumedDraft(
  project: Project,
  change: ContractChange,
): EvidenceDraft | undefined {
  const base = project.base.endpoints.get(change.endpointKey);
  const head = project.head.endpoints.get(change.endpointKey);
  const endpoint = head ?? base;
  if (!endpoint) return undefined;
  const isRemoved = change.change === 'removed';
  const typeChanges = isRemoved ? [] : diffShapes(base?.response, head?.response).typeChanges;
  const mayBreak =
    isRemoved ||
    change.removedFields.length > 0 ||
    typeChanges.some((t) => t.effect === 'may_break');
  const isUndetermined = !mayBreak && head !== undefined && head.response === undefined;
  if (!mayBreak && !isUndetermined) return undefined;

  const label = labelOf(change);
  const at = isRemoved ? endpoint.info.location : endpoint.location;
  const before = describeShape(base?.response);
  const after = isRemoved ? 'endpoint removed' : describeShape(head?.response);
  const what = isRemoved
    ? `${label} was removed`
    : isUndetermined
      ? `The response of ${label} can no longer be determined`
      : `The response of ${label} changed from ${inline(before)} to ${inline(after)}`;
  return draft(project, {
    key: `contract:${label}:${change.repoKey}:no-known-consumer`,
    status: isUndetermined ? 'unknown' : 'warning',
    severity: isRemoved ? 'medium' : 'low',
    required: false,
    title: `${label} changed, with no known consumer in connected repositories`,
    summary:
      `${what} (${placeText(at)}). There is no known consumer in connected repositories; ` +
      'external consumers may exist.',
    details: {
      endpointKey: change.endpointKey,
      endpoint: label,
      change: change.change,
      consumer: null,
      producer: producerOf(endpoint, at),
      before,
      after,
      missingReads: [],
      removedFields: change.removedFields.slice(0, MAX_DETAIL_ITEMS),
      addedFields: change.addedFields.slice(0, MAX_DETAIL_ITEMS),
      typeChanges: change.typeChanges
        .slice(0, MAX_DETAIL_ITEMS)
        .map(({ field, from, to }) => ({ field, from, to })),
      possibleRenames: change.possibleRenames
        .slice(0, MAX_DETAIL_ITEMS)
        .map(({ from, to }) => ({ from, to })),
      consumers: [],
      confidence: 'static',
    },
    relatedNodeIds: endpointNodes(project, endpoint),
    at,
    reproduce: `Check whether anything outside the connected repositories calls ${label}.`,
  });
}
