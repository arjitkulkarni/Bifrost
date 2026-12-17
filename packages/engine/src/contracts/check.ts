/**
 * Checks every consumer that the pull request can affect against the endpoint it calls.
 *
 * Works from the calls as they are in the head. For each one it finds the endpoint that serves it
 * now and the one that served the same request before, which also covers routes that were removed,
 * replaced or shadowed by a more specific one.
 */
import type { EvidenceDraft } from '@bifrost/shared';
import { withUniqueKeys } from '../checks/evidenceKeys';
import { endpointKey, methodsServedAt, remoteHostOf } from '../graph/matchEndpoints';
import type { ConsumerCall } from '../types';
import { toPosix } from '../util/paths';
import { diffShapes } from './diffShapes';
import type { IndexedEndpoint } from './endpoints';
import { mergeFindings, type Finding } from './findings';
import { judgeDeclared } from './judgeDeclared';
import { judgeFailures } from './judgeFailures';
import { judgeReads, type LinkContext } from './judgeReads';
import { judgeUnread } from './judgeUnread';
import { comparisonDraft, type Comparison } from './comparisonDraft';
import { ambiguousDraft, removedDraft, unconsumedDraft, unservedDraft } from './otherDrafts';
import { prepareProject, type ContractCheckInput, type Project } from './project';
import { viewOf } from './shapeView';
import { usesOf } from './uses';

interface Group {
  calls: ConsumerCall[];
  isInferred: boolean;
}
interface ComparisonGroup extends Group {
  base: IndexedEndpoint | undefined;
  head: IndexedEndpoint;
}
interface RemovedGroup extends Group {
  removed: IndexedEndpoint;
  /** Less specific route that would answer the request now. */
  fallback?: IndexedEndpoint;
}

export function checkContracts(input: ContractCheckInput): EvidenceDraft[] {
  const project = prepareProject(input);
  const { usage } = project.head;
  const comparisons = new Map<string, ComparisonGroup>();
  const removals = new Map<string, RemovedGroup>();
  const drafts: EvidenceDraft[] = [];
  /** Endpoints that at least one connected repository uses, or may use. */
  const consumed = new Set<string>();

  const addRemoval = (
    call: ConsumerCall,
    removed: IndexedEndpoint,
    isInferred: boolean,
    fallback?: IndexedEndpoint,
  ) => {
    consumed.add(removed.key);
    const group = groupFor(removals, removed.key, call, () => ({
      removed,
      calls: [],
      isInferred: false,
      fallback,
    }));
    group.calls.push(call);
    group.isInferred ||= isInferred;
  };

  for (const { call, endpointKey: key, confidence } of usage.linked) {
    const head = project.head.endpoints.get(key);
    if (!head) continue;
    consumed.add(key);
    const isInferred = confidence === 'inferred';
    const previous = project.previousTargetOf(call);
    if (previous && isGone(project, previous) && !isSameRoute(previous, head)) {
      addRemoval(call, previous, isInferred, head);
      continue;
    }
    if (previous) consumed.add(previous.key);
    const base = previous ?? project.base.endpoints.get(key);
    const id = `${key} ${base?.key}`;
    const group = groupFor(comparisons, id, call, () => ({
      base,
      head,
      calls: [],
      isInferred: false,
    }));
    group.calls.push(call);
    group.isInferred ||= isInferred;
  }

  for (const { call, candidates } of usage.ambiguous) {
    const previous = project.previousTargetOf(call);
    if (previous && isGone(project, previous)) {
      addRemoval(call, previous, true);
      continue;
    }
    for (const c of candidates) consumed.add(endpointKey(c));
    const draft = ambiguousDraft(project, call, candidates);
    if (draft) drafts.push(draft);
  }

  for (const call of usage.unmatched) {
    const previous = project.previousTargetOf(call);
    if (previous && isGone(project, previous)) addRemoval(call, previous, call.hadBaseUrlPrefix);
    else if (isNewAndUnserved(project, call)) {
      const methods = methodsServedAt(
        call,
        input.head.flatMap((m) => m.endpoints),
      );
      drafts.push(unservedDraft(project, call, methods));
    }
  }

  for (const group of comparisons.values()) {
    const comparison = compare(project, group);
    if (comparison) drafts.push(comparisonDraft(project, comparison));
  }
  for (const group of removals.values()) drafts.push(removedDraft(project, group));
  for (const change of input.contractChanges) {
    if (change.change === 'added' || consumed.has(change.endpointKey)) continue;
    const draft = unconsumedDraft(project, change);
    if (draft) drafts.push(draft);
  }
  return withUniqueKeys(drafts);
}

function groupFor<T extends Group>(
  groups: Map<string, T>,
  key: string,
  call: ConsumerCall,
  create: () => T,
): T {
  const id = JSON.stringify([key, call.repoKey, toPosix(call.file)]);
  const group = groups.get(id) ?? create();
  groups.set(id, group);
  return group;
}

const isGone = (project: Project, endpoint: IndexedEndpoint) =>
  !project.head.endpoints.has(endpoint.key);

/** `router.get(path)` turned into `router.all(path)` is the same route under another key. */
const isSameRoute = (a: IndexedEndpoint, b: IndexedEndpoint) =>
  a.info.repoKey === b.info.repoKey && a.info.path === b.info.path;

/** Only reported for calls that this pull request adds; older ones are counted as a limitation. */
function isNewAndUnserved(project: Project, call: ConsumerCall): boolean {
  return (
    call.repoKey === project.input.prRepoKey &&
    project.head.endpoints.size > 0 &&
    remoteHostOf(call) === undefined &&
    !project.wasRequestedBefore(call)
  );
}

/** Returns undefined when the pull request cannot affect this consumer. */
function compare(project: Project, group: ComparisonGroup): Comparison | undefined {
  const { base, head, calls } = group;
  const [first] = calls;
  if (!first) return undefined;
  const previousKey = base?.key ?? head.key;
  const isTouched = project.isTouched(head);
  const isConsumerChanged = project.isConsumerChanged(previousKey, calls);
  const isUnknown = viewOf([head.response]).unknown;
  // An edit behind an unknown response cannot be ruled out.
  const isBlindSpot = isUnknown && !isTouched && project.mayBeTouched(head);
  // Error middleware answers for endpoints whose own files do not mention it.
  const failures = calls.flatMap((call) =>
    judgeFailures(call, base, head, project.knownUse(previousKey, call.repoKey)),
  );
  const diff = base && diffShapes(base.response, head.response);
  if (!isTouched && !isConsumerChanged && !isBlindSpot) {
    if (failures.length === 0) return undefined;
    return { ...group, findings: mergeFindings(failures), diff };
  }

  const findings = isUnknown
    ? [unknownResponse(head, calls, isTouched)]
    : calls.flatMap((call) => {
        const ctx: LinkContext = {
          base,
          head,
          diff,
          isTouched,
          isConsumerChanged,
          known: project.knownUse(previousKey, call.repoKey),
          isUsageUnclear: project.isUsageUnclear(call),
        };
        const uses = usesOf(call, base, head);
        return [
          ...judgeReads(call, uses, ctx),
          ...judgeDeclared(call, uses, ctx),
          ...judgeUnread(call, uses, ctx),
        ];
      });
  if (!isUnknown && base && viewOf([base.response]).unknown)
    findings.push(unknownBase(head, calls));
  return {
    ...group,
    findings: mergeFindings([...findings, ...failures]),
    diff,
  };
}

function unknownResponse(
  head: IndexedEndpoint,
  calls: readonly ConsumerCall[],
  isTouched: boolean,
): Finding {
  return {
    status: 'unknown',
    severity: isTouched ? 'high' : 'medium',
    required: isTouched,
    field: '(root)',
    basis: 'response',
    problem: 'other',
    text: `The response of ${head.info.method} ${head.info.path} could not be determined from the code`,
    locations: calls.map((c) => c.location),
  };
}

function unknownBase(head: IndexedEndpoint, calls: readonly ConsumerCall[]): Finding {
  return {
    ...unknownResponse(head, calls, false),
    text: 'The previous response could not be determined, so changed types cannot be excluded',
  };
}
