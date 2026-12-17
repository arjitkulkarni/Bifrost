import type { HttpMethod, SourceLocation } from '@bifrost/shared';
import type { EndpointInfo } from '../../types';
import { joinRoutePaths } from '../../util/paths';
import { guarded, type ExtractContext } from '../core/context';
import { ExpressionShapes } from '../core/expressionShapes';
import { compareLocations, compareText, sortedUnique } from '../core/order';
import { UNKNOWN, unionOf } from '../core/shapeOps';
import type { TemplateEvaluator } from '../core/templates';
import { joinErrors, middlewareErrorShape } from './errorBodies';
import { MountResolver, routePath, type Prefix } from './mounts';
import { applyOpenApi } from './openapi';
import { collectNextEndpoints } from './next';
import { describeResponse, type ResponseInfo } from './responses';
import { collectRoutes, type RouteRegistration } from './routes';

/** Extracts every HTTP endpoint a repository serves, with its complete path and response shape. */

const MAX_ENDPOINTS = 5000;

export function extractEndpoints(
  ctx: ExtractContext,
  templates: TemplateEvaluator,
): EndpointInfo[] {
  const shapes = new ExpressionShapes(ctx);
  const { routes, mounts } = collectRoutes(ctx, templates);
  const resolver = new MountResolver(mounts);
  const found: EndpointInfo[] = [];
  const unmounted = new Map<string, { count: number; location: SourceLocation }>();
  const computed = new Map<string, { count: number; location: SourceLocation }>();

  for (const route of routes) {
    const handlerFile = ctx.program.fileOf(route.call)!;
    const componentKey = ctx.componentOf(handlerFile);
    const location = routeLocation(ctx, route);
    const paths = new Set<string>();
    for (const prefix of resolver.prefixesOf(route.owner)) {
      if (prefix.computed) {
        count(computed, handlerFile, ctx.program.locate(prefix.computed.call));
        continue;
      }
      const path = fullPath(ctx, componentKey, route.rawPath, prefix);
      if (!prefix.rooted && path.assumed) count(unmounted, handlerFile, location);
      if (path.value !== undefined) paths.add(path.value);
    }
    if (paths.size === 0) continue;
    const label = `${route.method} ${[...paths][0]!}`;
    const response = guarded<ResponseInfo>(
      () =>
        describeResponse(ctx, shapes, {
          label,
          handlers: route.handlers,
          location,
          ...(route.env ? { env: route.env } : {}),
        }),
      () => unresolvable(ctx, label, location),
    );
    for (const path of paths) {
      found.push({
        repoKey: ctx.repoKey,
        ...(componentKey ? { componentKey } : {}),
        method: route.method,
        path,
        rawPath: route.rawPath,
        handlerFile,
        location,
        ...response,
      });
    }
  }
  for (const [file, { count: n, location }] of computed) {
    ctx.sink.add(
      'warning',
      'dynamic_route',
      `${routesIn(n, file)} mounted under a computed path and not mapped.`,
      location,
    );
  }
  for (const [file, { count: n, location }] of unmounted) {
    ctx.sink.add(
      'warning',
      'dynamic_route',
      `${routesIn(n, file)} on a router whose mount point was not found; set apiBasePath in bifrost.config.json if it is mounted elsewhere.`,
      location,
    );
  }
  found.push(...collectNextEndpoints(ctx, shapes));
  if (found.length > MAX_ENDPOINTS) {
    ctx.sink.add(
      'warning',
      'file_limit',
      `Only the first ${MAX_ENDPOINTS} of ${found.length} endpoints were kept.`,
    );
    found.length = MAX_ENDPOINTS;
  }
  return applyOpenApi(ctx, withMiddlewareErrors(ctx, shapes, mergeDuplicates(found)));
}

/** Any route can end in the error middleware of its application. */
function withMiddlewareErrors(
  ctx: ExtractContext,
  shapes: ExpressionShapes,
  endpoints: EndpointInfo[],
): EndpointInfo[] {
  const common = endpoints.length > 0 ? middlewareErrorShape(ctx, shapes) : undefined;
  if (!common) return endpoints;
  return endpoints.map((e) => ({
    ...e,
    errorResponse: joinErrors([common, e.errorResponse]) ?? common,
  }));
}

const routesIn = (n: number, file: string) =>
  `${n} ${n === 1 ? 'route' : 'routes'} in ${file} ${n === 1 ? 'is' : 'are'}`;

function count(
  map: Map<string, { count: number; location: SourceLocation }>,
  file: string,
  location: SourceLocation,
) {
  const entry = map.get(file);
  if (entry) entry.count++;
  else map.set(file, { count: 1, location });
}

/**
 * Complete path of a route. Without a known mount, the configured `apiBasePath` decides. Failing
 * that, a path with a literal first segment is kept as written; `/:id` alone would match anything.
 */
function fullPath(
  ctx: ExtractContext,
  componentKey: string | undefined,
  rawPath: string,
  prefix: Prefix,
): { value?: string; assumed: boolean } {
  const path = joinRoutePaths(prefix.path, routePath(rawPath));
  if (prefix.rooted) return { value: path, assumed: false };
  const base = ctx.config?.components.find((c) => c.id === componentKey)?.apiBasePath;
  if (base !== undefined) return { value: joinRoutePaths(routePath(base), path), assumed: false };
  return /^\/[^:*/]/.test(path) ? { value: path, assumed: true } : { assumed: true };
}

/** Points at the `.get(` of a chained registration and at the start of an ordinary one. */
function routeLocation(ctx: ExtractContext, route: RouteRegistration): SourceLocation {
  const start = ctx.program.locate(route.call);
  const anchor = ctx.program.locate(route.anchor);
  return start.line === anchor.line ? start : anchor;
}

function unresolvable(ctx: ExtractContext, label: string, location: SourceLocation): ResponseInfo {
  ctx.sink.add(
    'warning',
    'unknown_response_type',
    `The response of ${label} could not be determined: its types are too complex.`,
    location,
  );
  return { response: UNKNOWN, responseSource: 'unknown', responseDependsOn: [location.file] };
}

/**
 * Endpoint identity is repository + method + path. The same route registered twice (two services in
 * one repository, or a fallback handler) becomes one endpoint that may answer with either response.
 */
export function mergeDuplicates(endpoints: readonly EndpointInfo[]): EndpointInfo[] {
  const groups = new Map<string, EndpointInfo[]>();
  for (const endpoint of endpoints) {
    const key = `${endpoint.path} ${endpoint.method satisfies HttpMethod}`;
    const group = groups.get(key);
    if (group) group.push(endpoint);
    else groups.set(key, [endpoint]);
  }
  const merged = [...groups.values()].map((group) => {
    const sorted = [...group].sort((a, b) => compareLocations(a.location, b.location));
    const first = sorted[0]!;
    if (sorted.length === 1) return first;
    const response = unionOf(sorted.map((e) => e.response ?? UNKNOWN)) ?? UNKNOWN;
    const errorResponse = joinErrors(sorted.map((e) => e.errorResponse));
    return {
      ...first,
      ...(errorResponse ? { errorResponse } : {}),
      response,
      responseSource: response.kind === 'unknown' ? ('unknown' as const) : first.responseSource,
      responseDependsOn: sortedUnique(sorted.flatMap((e) => e.responseDependsOn)),
    };
  });
  return merged.sort((a, b) => compareText(a.path, b.path) || compareText(a.method, b.method));
}
