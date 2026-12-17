/**
 * Evidence for one consumer file and the endpoint it calls.
 */
import type { EvidenceDraft, SourceLocation } from '@bifrost/shared';
import { listText, MAX_DETAIL_ITEMS, plural, sortedUnique } from '../checks/common';
import type { ConsumerCall } from '../types';
import { toPosix } from '../util/paths';
import { isEmptyDiff, type ShapeDiff } from './diffShapes';
import {
  consumerDetails,
  consumerNodes,
  contractKey,
  draft,
  endpointNodes,
  fieldLocation,
  inline,
  labelOf,
  limitedLocations,
  placesText,
  placeText,
  plainLocation,
  sentence,
  shortSha,
} from './draftParts';
import type { IndexedEndpoint } from './endpoints';
import { overallResult, type Finding } from './findings';
import type { Project } from './project';
import { describeShape, viewOf } from './shapeView';
import { isReturned, usesOf } from './uses';

/** What the cited consumer lines are. */
const LOCATION_ROLE: Record<Finding['basis'], string> = {
  read: 'read at',
  declared_type: 'declared for the call at',
  response: 'called at',
};

export interface Comparison {
  base: IndexedEndpoint | undefined;
  head: IndexedEndpoint;
  /** All calls of one consumer file to this endpoint. */
  calls: ConsumerCall[];
  isInferred: boolean;
  findings: Finding[];
  diff: ShapeDiff | undefined;
}

export function comparisonDraft(project: Project, c: Comparison): EvidenceDraft {
  const { base, head, calls, findings } = c;
  const [call] = calls as [ConsumerCall];
  const consumer = { repoKey: call.repoKey, file: toPosix(call.file), line: call.location.line };
  const label = labelOf(head.info);
  const producerAt = producerLocation(c);
  const isProducerChanged =
    head.info.repoKey === project.input.prRepoKey && c.diff !== undefined && !isEmptyDiff(c.diff);
  const at =
    isProducerChanged || !project.isConsumerChanged(base?.key ?? head.key, calls)
      ? producerAt
      : (findings[0]?.locations[0] ?? call.location);

  return draft(project, {
    key: contractKey(label, consumer),
    ...overallResult(findings),
    title: titleOf(c, label, consumer.repoKey),
    summary: summaryOf(c, producerAt, consumer),
    details: {
      endpointKey: head.key,
      endpoint: label,
      consumer,
      producer: { ...plainLocation(producerAt), handlerFile: toPosix(head.info.handlerFile) },
      before: describeShape(base?.response),
      after: describeShape(head.response),
      missingReads: findings
        .filter((f) => f.problem === 'missing')
        .slice(0, MAX_DETAIL_ITEMS)
        .map((f) => ({
          field: f.field,
          basis: f.basis,
          status: f.status,
          locations: limitedLocations(f.locations),
          ...declaredBefore(base, f.field),
        })),
      removedFields: c.diff?.removedFields.slice(0, MAX_DETAIL_ITEMS) ?? [],
      addedFields: c.diff?.addedFields.slice(0, MAX_DETAIL_ITEMS) ?? [],
      typeChanges: (c.diff?.typeChanges ?? [])
        .slice(0, MAX_DETAIL_ITEMS)
        .map(({ field, from, to }) => ({ field, from, to })),
      possibleRenames: c.diff?.possibleRenames.slice(0, MAX_DETAIL_ITEMS) ?? [],
      consumers: consumerDetails(calls),
      findings: findings.slice(0, MAX_DETAIL_ITEMS).map((f) => ({
        status: f.status,
        field: f.field,
        text: f.text,
        locations: limitedLocations(f.locations),
      })),
      confidence: c.isInferred ? 'inferred' : 'static',
    },
    relatedNodeIds: [...endpointNodes(project, head), ...consumerNodes(project, calls)],
    at,
    reproduce: reproduceText(project, c, producerAt, label),
  });
}

const declaredBefore = (base: IndexedEndpoint | undefined, field: string) => {
  const location =
    fieldLocation(base?.response, field) ?? fieldLocation(base?.errorResponse, field);
  return location ? { declaredBefore: plainLocation(location) } : {};
};

/** The line worth opening: the field that replaced the missing one, else where the response is built. */
function producerLocation({ findings, diff, head }: Comparison): SourceLocation {
  for (const { field } of findings) {
    const renamed = diff?.possibleRenames.find((r) => r.from === field)?.to;
    const location = fieldLocation(head.response, renamed ?? field);
    if (location) return location;
  }
  return head.location;
}

function titleOf({ findings }: Comparison, label: string, consumer: string): string {
  const { status } = overallResult(findings);
  if (status === 'passed') return `${label} provides everything that ${consumer} uses`;
  if (status === 'unknown')
    return `Compatibility of ${consumer} with ${label} could not be determined`;
  if (status === 'warning') return `${label} and ${consumer} may not agree`;

  const failed = findings.filter((f) => f.status === 'failed');
  const missing = failed.filter((f) => f.problem === 'missing');
  const relevant = missing.length > 0 ? missing : failed;
  const fields = listText(
    sortedUnique(relevant.map((f) => (f.field === '(root)' ? 'its response' : f.field))),
  );
  const use = relevant.some((f) => f.basis === 'read') ? 'reads' : 'requires';
  return missing.length > 0
    ? `${label} does not return ${fields}, which ${consumer} ${use}`
    : `${label} changed the type of ${fields}, which ${consumer} ${use}`;
}

function summaryOf(
  c: Comparison,
  producerAt: SourceLocation,
  consumer: { repoKey: string; file: string },
): string {
  const { findings, diff, base, head, calls } = c;
  const parts: string[] = [];

  for (const f of findings.slice(0, 3)) {
    const places =
      f.locations.length > 0 ? ` (${LOCATION_ROLE[f.basis]} ${placesText(f.locations)})` : '';
    parts.push(sentence(`${f.text}${places}`));
  }
  if (findings.length > 3)
    parts.push(`${plural(findings.length - 3, 'more finding')} in the details.`);
  if (findings.length === 0) parts.push(passedText(c, consumer));

  const isComparable = !viewOf([base?.response]).unknown && !viewOf([head.response]).unknown;
  const before = inline(describeShape(base?.response));
  const after = inline(describeShape(head.response));
  if (diff && !isEmptyDiff(diff) && !isComparable) {
    // "Changed to unknown" would claim a change that nobody has seen.
    if (before !== 'unknown') parts.push(`Before this pull request it was ${before}.`);
    if (after !== 'unknown') parts.push(`It is ${after} now (${placeText(producerAt)}).`);
  } else if (diff && !isEmptyDiff(diff)) {
    parts.push(`The response changed from ${before} to ${after} (${placeText(producerAt)}).`);
  } else if (findings.length > 0) {
    parts.push(`The response is built at ${placeText(producerAt)}.`);
  }
  const missing = new Set(findings.filter((f) => f.problem === 'missing').map((f) => f.field));
  const renames = diff?.possibleRenames.filter((r) => missing.has(r.from)) ?? [];
  if (renames.length > 0) {
    parts.push(`Possible rename: ${listText(renames.map((r) => `${r.from} → ${r.to}`))}.`);
  }
  if (c.isInferred) {
    const which = calls.length === 1 ? 'The call was' : 'The calls were';
    parts.push(`${which} matched to this endpoint by path, because the base URL is not known.`);
  }
  return parts.join(' ');
}

/** Says what exactly was compared, so that "passed" never claims more than was checked. */
function passedText(c: Comparison, consumer: { repoKey: string; file: string }): string {
  const { calls, diff, base, head } = c;
  const uses = calls.flatMap((call) => [...usesOf(call, base, head).values()]);
  const isSent = (path: readonly string[]) => isReturned(head.response, path);
  const names = (paths: readonly string[][]) => sortedUnique(paths.map((p) => p.join('.')));
  const missing = names(uses.map((u) => u.path).filter((path) => !isSent(path)));
  const fields = names([
    ...uses.map((u) => u.path),
    ...calls.flatMap((call) => call.sharedReads?.map((r) => r.path) ?? []).filter(isSent),
  ]).filter((name) => !missing.includes(name));
  const where = `${consumer.repoKey} ${consumer.file}`;
  if (fields.length > 0 || missing.length > 0) {
    const needed = `The response contains every field that ${where} ${missing.length > 0 ? 'needs' : 'reads'}`;
    const absent = ` It does not contain ${listText(missing, 8)}, which the code can do without.`;
    return `${needed}${fields.length > 0 ? `: ${listText(fields, 8)}` : ''}.${missing.length > 0 ? absent : ''}`;
  }
  if (calls.some((c) => c.expected))
    return `The response contains every field that the declared type in ${where} requires.`;
  return diff && !isEmptyDiff(diff)
    ? `No field was removed or changed incompatibly, so any use in ${where} still works.`
    : `The type of the response did not change, so any use in ${where} still works.`;
}

function reproduceText(
  project: Project,
  c: Comparison,
  producerAt: SourceLocation,
  label: string,
): string {
  const { baseSha, headSha } = project.input;
  const reads = c.findings.flatMap((f) => f.locations);
  const consumerAt = reads.length > 0 ? reads : c.calls.map((call) => call.location);
  return (
    `Compare the response of ${label} at ${placeText(producerAt)} between ${shortSha(baseSha)} and ` +
    `${shortSha(headSha)} with its use at ${placesText(consumerAt)}.`
  );
}
