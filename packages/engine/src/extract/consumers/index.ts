import ts from 'typescript6';
import type { FieldRead } from '@bifrost/shared';
import type {
  ConsumerCall,
  EndpointInfo,
  FailureRead,
  ModuleInfo,
  ReadFallback,
} from '../../types';
import { guarded, type ExtractContext } from '../core/context';
import { compareLocations, compareText } from '../core/order';
import { ShapeBuilder } from '../core/shapes';
import type { TemplateEvaluator } from '../core/templates';
import { ClientFinder } from './clients';
import { failureAt, type IsBody } from './errorBranches';
import { RequestExpander, type Request } from './expand';
import { addValue, FallbackFinder } from './fallbacks';
import { ResponseFlow } from './flow';
import { isLeftOut, type TracedRead, type TypeRoot } from './flowState';
import { expectedOf, followRequest } from './follow';
import { serverOnlyFiles } from './serverFiles';
import { reportUnsupported } from './unsupported';
import { TypeReadIndex } from './typeReads';

/**
 * Extracts every HTTP request the repository makes, what it expects back, and which fields of the
 * response are really read, each with its exact location.
 */

const MAX_READS = 2000;

/** One request with everything that following its response established. */
interface Trace {
  call: ConsumerCall;
  roots: readonly TypeRoot[];
  untraced: ReadonlyArray<readonly string[]>;
  reads: ClassifiedRead[];
}

interface ClassifiedRead extends FieldRead {
  isShared?: boolean;
  alternatives?: string[][];
  failure?: Pick<FailureRead, 'flag' | 'isHttpError'>;
}

export function extractConsumers(
  ctx: ExtractContext,
  templates: TemplateEvaluator,
  endpoints: readonly EndpointInfo[],
  modules: readonly ModuleInfo[],
): ConsumerCall[] {
  reportUnsupported(ctx, modules);
  const expander = new RequestExpander(ctx, templates);
  const requests = new Map<string, Request[]>();
  for (const client of new ClientFinder(ctx, templates).find()) {
    const found = guarded(
      () => expander.expand(client),
      () => [],
    );
    for (const request of found) {
      const { file, line, column } = ctx.program.locate(request.site);
      const key = [file, line, column, request.method, request.path].join('|');
      const group = requests.get(key);
      // A retry inside a wrapper reaches the same call site twice; it is still one consumer.
      if (group) group.push(request);
      else requests.set(key, [request]);
    }
  }
  const shapes = new ShapeBuilder(ctx.program);
  const traces = [...requests.values()].map((group) => trace(ctx, group, shapes));

  // In a repository that contains both sides, the server's own use of a shared type is not a read.
  const callers = new Set(traces.map((t) => t.call.file));
  const serverOnly = serverOnlyFiles(modules, endpoints, callers);
  const followed = new Set(traces.flatMap((t) => t.reads.map((r) => placeOf(r.location))));
  const typeReads = new TypeReadIndex(ctx);
  return traces
    .map((t) =>
      guarded(
        () => withTypeReads(ctx, t, typeReads, (file) => !serverOnly.has(file), followed),
        () => t,
      ),
    )
    .map((t) => toCall(ctx, t))
    .sort(
      (a, b) =>
        compareLocations(a.location, b.location) ||
        compareText(a.method, b.method) ||
        compareText(a.path, b.path),
    );
}

function trace(ctx: ExtractContext, group: readonly Request[], shapes: ShapeBuilder): Trace {
  const first = group[0]!;
  const location = ctx.program.locate(first.site);
  const componentKey = ctx.componentOf(location.file);
  const base: ConsumerCall = {
    repoKey: ctx.repoKey,
    ...(componentKey ? { componentKey } : {}),
    file: location.file,
    location,
    method: first.method,
    path: first.path,
    rawUrl: first.rawUrl,
    hadBaseUrlPrefix: first.hadBaseUrlPrefix,
    reads: [],
  };
  const label = `${first.method} ${first.path}`;
  return guarded<Trace>(
    () => {
      const flow = new ResponseFlow(ctx);
      for (const request of group) followRequest(ctx, flow, request);
      const call = { ...base, ...(expectedOf(flow, shapes) ?? {}) };
      const untraced = flow.untraced();
      reportGaps(ctx, flow, label, call, untraced);
      const finder = new FallbackFinder(ctx.references, flow.values);
      const reads = classify(ctx, [...flow.reads.values()], flow.values, finder);
      return { call, roots: flow.roots, untraced, reads };
    },
    () => {
      ctx.sink.add(
        'warning',
        'unknown_consumer_type',
        `The use of the response of ${label} is too complex to follow.`,
        location,
      );
      return { call: base, roots: [], untraced: [[]], reads: [] };
    },
  );
}

/**
 * Add the reads that are known by the declared type alone: a value can travel in ways that are not
 * followed (a store, a context). A place that only another request was seen to reach proves less,
 * because two endpoints often share one type without sending the same fields.
 */
function withTypeReads(
  ctx: ExtractContext,
  current: Trace,
  index: TypeReadIndex,
  isIncluded: (file: string) => boolean,
  followed: ReadonlySet<string>,
): Trace {
  const known = new Set(current.reads.map(readKey));
  const found = index
    .readsOf(current.roots, isIncluded)
    .filter((read) => !known.has(readKey(read)) && !isUnusedName(ctx, read.at));
  if (found.length === 0) return current;
  const isLost = (path: readonly string[]) =>
    current.untraced.some((p) => p.every((part, i) => part === path[i]));
  const values = new Map<ts.Node, ReadonlyArray<readonly string[]>>();
  for (const { at, path } of found) addValue(values, ctx.references, at, path);
  const finder = new FallbackFinder(ctx.references, values);
  const added = classify(ctx, found, values, finder).map((read) =>
    followed.has(placeOf(read.location)) && !isLost(read.path) ? { ...read, isShared: true } : read,
  );
  return { ...current, reads: [...current.reads, ...added] };
}

const isUnusedName = (ctx: ExtractContext, at: ts.Node): boolean =>
  ts.isBindingElement(at.parent) && isLeftOut(at.parent, ctx.references.usesOfRead(at).length);

const placeOf = ({ file, line, column }: FieldRead['location']): string =>
  `${file}|${line}|${column}`;

const readKey = (read: { path: readonly string[]; location: FieldRead['location'] }): string =>
  `${read.path.join('\u0000')}|${placeOf(read.location)}`;

/** Find out under which conditions each read happens, and whether it only sees error bodies. */
function classify(
  ctx: ExtractContext,
  reads: readonly TracedRead[],
  values: ReadonlyMap<ts.Node, ReadonlyArray<readonly string[]>>,
  finder: FallbackFinder,
): ClassifiedRead[] {
  const isBody: IsBody = (node) => values.has(node);
  return reads.map(({ path, location, at, isError }) => {
    const found = finder.alternativesOf(at, path);
    const read: ClassifiedRead = {
      path: [...path],
      location,
      ...(found ? { alternatives: found.map((p) => [...p]) } : {}),
    };
    if (isError) return { ...read, failure: { isHttpError: true } };
    const nodes = ctx.references.usesOfRead(at);
    const failures = nodes.map((node) => failureAt(node, isBody));
    if (failures.length > 0 && failures.every((f) => f !== undefined)) {
      const reported = failures.find((f) => f.kind === 'reported');
      if (!reported) return { ...read, failure: { isHttpError: true } };
      const { flag } = reported;
      const target = flag && values.get(flag.target)?.[0];
      const name = flag?.name !== undefined ? [flag.name] : [];
      return { ...read, failure: target ? { flag: [...target, ...name] } : {} };
    }
    return read;
  });
}

function toCall(ctx: ExtractContext, { call, reads, untraced: gaps }: Trace): ConsumerCall {
  // What is left out may be the read that breaks, so the whole use counts as not known.
  const untraced = reads.length > MAX_READS ? [[]] : gaps;
  if (reads.length > MAX_READS) reportTooManyReads(ctx, call);
  const sorted = [...reads]
    .sort(
      (a, b) =>
        compareText(a.path.join('\u0000'), b.path.join('\u0000')) ||
        compareLocations(a.location, b.location),
    )
    .slice(0, MAX_READS);
  const plain: FieldRead[] = [];
  const fallbacks: ReadFallback[] = [];
  const sharedReads: FieldRead[] = [];
  const failureReads: FailureRead[] = [];
  for (const { path, location, alternatives, failure, isShared } of sorted) {
    if (alternatives) fallbacks.push({ path, location, alternatives });
    if (failure) {
      failureReads.push({ path, location, ...failure });
      continue;
    }
    plain.push({ path, location });
    if (isShared) sharedReads.push({ path, location });
  }
  const lost = untraced
    .filter((p) => !untraced.some((q) => q.length < p.length && q.every((x, i) => x === p[i])))
    .map((p) => [...p])
    .sort((a, b) => compareText(a.join('\u0000'), b.join('\u0000')));
  return {
    ...call,
    reads: plain,
    ...(fallbacks.length > 0 ? { fallbacks } : {}),
    ...(sharedReads.length > 0 ? { sharedReads } : {}),
    ...(failureReads.length > 0 ? { failureReads } : {}),
    ...(lost.length > 0 ? { untraced: lost } : {}),
  };
}

function reportTooManyReads(ctx: ExtractContext, call: ConsumerCall): void {
  const message = `The response of ${call.method} ${call.path} is read in more than ${MAX_READS} places; only those are listed.`;
  ctx.sink.add('warning', 'unknown_consumer_type', message, call.location);
}

function reportGaps(
  ctx: ExtractContext,
  flow: ResponseFlow,
  label: string,
  call: ConsumerCall,
  untraced: Trace['untraced'],
): void {
  const add = (message: string) =>
    ctx.sink.add('warning', 'unknown_consumer_type', message, call.location);
  if (flow.ambiguousData) {
    add(
      `Whether ".data" of the response of ${label} is the body or a field of it could not be determined.`,
    );
  }
  if (flow.truncated)
    add(`The response of ${label} is used in too many places to follow all of them.`);
  if (untraced.some((path) => path.length === 0) && !call.expected) {
    add(
      `The response of ${label} is untyped and passed to code that could not be followed; the fields it needs are unknown.`,
    );
  }
}
