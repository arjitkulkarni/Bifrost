/**
 * Resolves every API call of the project against every known endpoint. The graph and the contract
 * checks both build on this, so they can never disagree about who calls what.
 */
import { compareText, testFilesOf } from '../checks/common';
import type { ConsumerCall, ContractLink, EndpointInfo, RepoModel } from '../types';
import { toPosix } from '../util/paths';
import { createEndpointMatcher, endpointKey } from './matchEndpoints';

export interface MatchedCall {
  call: ConsumerCall;
  endpoint: EndpointInfo;
  confidence: 'static' | 'inferred';
}

export interface AmbiguousCall {
  call: ConsumerCall;
  candidates: EndpointInfo[];
}

export interface ConsumerResolution {
  matched: MatchedCall[];
  ambiguous: AmbiguousCall[];
  unmatched: ConsumerCall[];
  /** Calls made by test files: they select tests, but a test is not a consumer that can break. */
  fromTests: MatchedCall[];
}

const compareCalls = (a: ConsumerCall, b: ConsumerCall): number =>
  compareText(a.repoKey, b.repoKey) ||
  compareText(a.file, b.file) ||
  a.location.line - b.location.line ||
  (a.location.column ?? 0) - (b.location.column ?? 0) ||
  compareText(a.method, b.method) ||
  compareText(a.path, b.path) ||
  compareText(a.rawUrl, b.rawUrl);

export function resolveConsumers(models: readonly RepoModel[]): ConsumerResolution {
  const matcher = createEndpointMatcher(models.flatMap((m) => m.endpoints));
  const result: ConsumerResolution = { matched: [], ambiguous: [], unmatched: [], fromTests: [] };
  const tests = new Map(models.map((m) => [m.repoKey, testFilesOf(m)]));

  for (const call of models.flatMap((m) => m.consumers).sort(compareCalls)) {
    const match = matcher(call);
    const isTest = tests.get(call.repoKey)?.has(toPosix(call.file)) ?? false;
    if (match && 'endpoint' in match) {
      (isTest ? result.fromTests : result.matched).push({ call, ...match });
    } else if (!isTest) {
      if (match) result.ambiguous.push({ call, candidates: match.ambiguous });
      else result.unmatched.push(call);
    }
  }
  return result;
}

/** One link per endpoint and call site, sorted. */
export function toContractLinks(matched: readonly MatchedCall[]): ContractLink[] {
  const links = new Map<string, ContractLink>();
  for (const { call, endpoint, confidence } of matched) {
    const link: ContractLink = {
      endpointKey: endpointKey(endpoint),
      consumerRepoKey: call.repoKey,
      consumerFile: toPosix(call.file),
      consumerLine: call.location.line,
      confidence,
    };
    const id = [link.consumerRepoKey, link.consumerFile, link.consumerLine, link.endpointKey].join(
      '\0',
    );
    const known = links.get(id);
    if (!known || (known.confidence === 'inferred' && confidence === 'static')) links.set(id, link);
  }
  return [...links.values()].sort(
    (a, b) =>
      compareText(a.endpointKey, b.endpointKey) ||
      compareText(a.consumerRepoKey, b.consumerRepoKey) ||
      compareText(a.consumerFile, b.consumerFile) ||
      a.consumerLine - b.consumerLine,
  );
}
