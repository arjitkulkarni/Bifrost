/**
 * Who uses which endpoint, before and after the pull request.
 *
 * Links say which endpoint a call site belongs to. Earlier use is looked up per repository, not
 * per file, so that moving a call to another file does not make its reads look new.
 */
import type { FieldRead, Shape } from '@bifrost/shared';
import { compareText, testFilesOf } from '../checks/common';
import { resolveConsumers, type AmbiguousCall } from '../graph/links';
import { endpointKey, matchConsumer } from '../graph/matchEndpoints';
import type { ConsumerCall, ContractLink, RepoModel } from '../types';
import { normalizeRoutePath, toPosix } from '../util/paths';
import { describeShape, typeSignature } from './shapeView';
import { readKey } from './uses';

export interface LinkedCall {
  call: ConsumerCall;
  endpointKey: string;
  confidence: 'static' | 'inferred';
}

export interface Usage {
  linked: LinkedCall[];
  ambiguous: AmbiguousCall[];
  unmatched: ConsumerCall[];
}

export interface KnownUse {
  reads: Set<string>;
  /** Reads that only concern failed requests. */
  failureReads: Set<string>;
  expected: Shape[];
  /** Parts of the response that already reached code which cannot be followed. */
  untraced: Set<string>;
  /** One signature per call, for telling whether the code of a consumer file changed. */
  signatures: Set<string>;
}

const siteKey = (repoKey: string, file: string, line: number) =>
  JSON.stringify([repoKey, toPosix(file), line]);

export function collectUsage(models: readonly RepoModel[], links: readonly ContractLink[]): Usage {
  const resolution = resolveConsumers(models);
  const endpoints = new Map(models.flatMap((m) => m.endpoints).map((e) => [endpointKey(e), e]));
  const resolved = new Map(resolution.matched.map((m) => [m.call, endpointKey(m.endpoint)]));
  const linksAt = new Map<string, ContractLink[]>();
  for (const link of links) {
    const key = siteKey(link.consumerRepoKey, link.consumerFile, link.consumerLine);
    linksAt.set(key, [...(linksAt.get(key) ?? []), link]);
  }

  const usage: Usage = { linked: [], ambiguous: [], unmatched: resolution.unmatched };
  const all = [
    ...resolution.matched,
    ...resolution.ambiguous,
    ...resolution.unmatched.map((call) => ({ call })),
  ];
  for (const { call } of all) {
    const here = linksAt.get(siteKey(call.repoKey, call.file, call.location.line)) ?? [];
    // Several calls can share a line; each belongs to the link that it resolves to.
    const link =
      here.find((l) => l.endpointKey === resolved.get(call)) ??
      here.find((l) => {
        const endpoint = endpoints.get(l.endpointKey);
        return (
          !resolved.has(call) && endpoint !== undefined && matchConsumer(call, [endpoint]) !== null
        );
      });
    if (link)
      usage.linked.push({ call, endpointKey: link.endpointKey, confidence: link.confidence });
  }
  const linked = new Set(usage.linked.map((l) => l.call));
  usage.ambiguous = resolution.ambiguous.filter((a) => !linked.has(a.call));
  usage.unmatched = resolution.unmatched.filter((call) => !linked.has(call));
  return usage;
}

export const useKey = (key: string, repoKey: string): string => JSON.stringify([key, repoKey]);

/** Reads and declared types per endpoint and consumer repository. */
export function indexKnownUse(linked: readonly LinkedCall[]): Map<string, KnownUse> {
  const index = new Map<string, KnownUse>();
  for (const { call, endpointKey: key } of linked) {
    const id = useKey(key, call.repoKey);
    const use = index.get(id) ?? {
      reads: new Set<string>(),
      failureReads: new Set<string>(),
      expected: [],
      untraced: new Set<string>(),
      signatures: new Set<string>(),
    };
    for (const read of call.reads) use.reads.add(readKey(read.path));
    for (const read of call.failureReads ?? []) {
      use.failureReads.add(readKey(read.path));
      if (!read.isHttpError) use.reads.add(readKey(read.path));
    }
    for (const path of call.untraced ?? []) use.untraced.add(readKey(path));
    if (call.expected) use.expected.push(call.expected);
    use.signatures.add(callSignature(call));
    index.set(id, use);
  }
  return index;
}

/** Describes a call without line numbers: moving code down a few lines does not change it. */
export function callSignature(call: ConsumerCall): string {
  const expected = call.expected && (typeSignature(call.expected) ?? describeShape(call.expected));
  const reads = [...call.reads, ...(call.failureReads ?? [])]
    .map((r) => JSON.stringify([toPosix(r.location.file), r.path]))
    .sort(compareText);
  return JSON.stringify([
    requestSignature(call),
    toPosix(call.file),
    expected,
    [...new Set(reads)],
  ]);
}

/** The request itself: calls with the same signature reach the same endpoint. */
export const requestSignature = (call: ConsumerCall): string =>
  JSON.stringify([call.method, normalizeRoutePath(call.path), call.hadBaseUrlPrefix]);

/** Drops reads in test files. They show what a test asserts, not what the product needs. */
export function withoutTestReads(
  models: readonly RepoModel[],
): (call: ConsumerCall) => ConsumerCall {
  const tests = new Map(models.map((m) => [m.repoKey, testFilesOf(m)]));
  return (call) => {
    const isProduction = (r: FieldRead) =>
      !tests.get(r.location.repoKey)?.has(toPosix(r.location.file));
    if ([...call.reads, ...(call.failureReads ?? [])].every(isProduction)) return call;
    return {
      ...call,
      reads: call.reads.filter(isProduction),
      ...(call.failureReads ? { failureReads: call.failureReads.filter(isProduction) } : {}),
    };
  };
}
