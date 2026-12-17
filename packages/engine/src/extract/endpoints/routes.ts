import ts from 'typescript6';
import type { HttpMethod } from '@bifrost/shared';
import { isFunctionNode, memberAccess, snippet, unwrap } from '../core/ast';
import type { ExtractContext } from '../core/context';
import type { TemplateEvaluator } from '../core/templates';
import type { Env } from '../core/values';
import { loopEnvironments } from './loops';
import { RouterFinder, VERBS, type RouterOrigin } from './routers';

/** Collects route registrations and router mounts, in source order. */

export interface RouteRegistration {
  owner: RouterOrigin;
  method: HttpMethod;
  rawPath: string;
  call: ts.CallExpression;
  /** Node whose position identifies the route: the `.get` part, not the start of a long chain. */
  anchor: ts.Node;
  handlers: ts.Expression[];
  env?: Env;
}

export interface Mount {
  parent: RouterOrigin;
  child: RouterOrigin;
  /** Undefined when the prefix is computed. */
  prefix: string | undefined;
  call: ts.CallExpression;
}

export interface RouteTable {
  routes: RouteRegistration[];
  mounts: Mount[];
}

export function collectRoutes(ctx: ExtractContext, templates: TemplateEvaluator): RouteTable {
  const finder = new RouterFinder(ctx);
  const table: RouteTable = { routes: [], mounts: [] };
  for (const call of ctx.index.calls) {
    const access = memberAccess(unwrap(call.expression));
    if (!access || call.arguments.length === 0) continue;
    const method = VERBS.get(access.name as 'get');
    if (!method && access.name !== 'use') continue;
    if (finder.originsOf(access.target).length === 0) continue;
    for (const env of loopEnvironments(ctx, call)) {
      const site: Site = { call, target: access.target, anchor: access.nameNode, env };
      if (method) collectRoute(ctx, templates, finder, site, method, table);
      else collectMounts(ctx, templates, finder, site, table);
    }
  }
  return table;
}

/** One registration call, in one iteration when it is inside a loop over route definitions. */
interface Site {
  call: ts.CallExpression;
  target: ts.Expression;
  anchor: ts.Node;
  env: Env | undefined;
}

function collectRoute(
  ctx: ExtractContext,
  templates: TemplateEvaluator,
  finder: RouterFinder,
  { call, target, anchor, env }: Site,
  method: HttpMethod,
  table: RouteTable,
): void {
  for (const owner of finder.originsOf(target)) {
    const pathExpr = owner.routePath ?? call.arguments[0]!;
    const handlers = owner.routePath ? [...call.arguments] : call.arguments.slice(1);
    // `app.get('trust proxy')` reads a setting.
    if (handlers.length === 0) continue;
    const paths = constantPaths(templates, pathExpr, env);
    if (!paths) {
      ctx.sink.add(
        'warning',
        'dynamic_route',
        `The path of a ${method} route is computed (${snippet(pathExpr, 80)}), so the endpoint was not mapped.`,
        ctx.program.locate(anchor),
      );
      continue;
    }
    for (const rawPath of paths) {
      table.routes.push({
        owner,
        method,
        rawPath,
        call,
        anchor,
        handlers,
        ...(env ? { env } : {}),
      });
    }
  }
}

function collectMounts(
  ctx: ExtractContext,
  templates: TemplateEvaluator,
  finder: RouterFinder,
  { call, target, env }: Site,
  table: RouteTable,
): void {
  const parents = finder.originsOf(target);
  if (parents.length === 0) return;
  const children = flatten(call.arguments).flatMap((arg) => finder.originsOf(arg, env));
  if (children.length === 0) return;
  const first = call.arguments[0]!;
  let prefixes: Array<string | undefined> = ['/'];
  if (!isHandlerLike(ctx, finder, first, env))
    prefixes = constantPaths(templates, first, env) ?? [undefined];
  for (const parent of parents) {
    for (const child of children) {
      for (const prefix of prefixes) table.mounts.push({ parent, child, prefix, call });
    }
  }
}

/** Is the first argument of `use` a router or middleware rather than a path? */
function isHandlerLike(
  ctx: ExtractContext,
  finder: RouterFinder,
  expr: ts.Expression,
  env?: Env,
): boolean {
  const node = unwrap(expr);
  if (
    ts.isStringLiteralLike(node) ||
    ts.isTemplateExpression(node) ||
    node.kind === ts.SyntaxKind.RegularExpressionLiteral
  ) {
    return false;
  }
  if (finder.originsOf(node, env).length > 0) return true;
  const values = ctx.values.resolve(node, env);
  if (values.some((v) => isFunctionNode(v.node))) return true;
  if (values.some((v) => ts.isStringLiteralLike(v.node) || ts.isArrayLiteralExpression(v.node)))
    return false;
  const type = ctx.checker.getTypeAtLocation(node);
  if (type.flags & ts.TypeFlags.StringLike) return false;
  // Middleware from packages (`cors()`, `helmet()`) has type any; a computed path is a string.
  return !ts.isBinaryExpression(node);
}

/** Literal route paths of an argument; undefined when any part is computed or a regular expression. */
function constantPaths(
  templates: TemplateEvaluator,
  expr: ts.Expression,
  env?: Env,
): string[] | undefined {
  const node = unwrap(expr);
  const members = ts.isArrayLiteralExpression(node) ? [...node.elements] : [node];
  const out: string[] = [];
  for (const member of members) {
    const constants = templates.constants(member, env);
    if (!constants) return undefined;
    out.push(...constants);
  }
  return out.flatMap(expandOptional);
}

/** Express 5 optional groups (`/users{/:id}`) and Express 4 optional parameters match two paths. */
function expandOptional(path: string): string[] {
  const group = /^([^{}]{0,200})\{([^{}]{0,200})\}([^{}]{0,200})$/.exec(path);
  if (group && /[/:*]/.test(group[2]!))
    return [group[1]! + group[3]!, group[1]! + group[2]! + group[3]!];
  const optional = /^(.{0,200})\/:([\w$]+)\?$/.exec(path);
  return optional ? [optional[1]! || '/', `${optional[1]!}/:${optional[2]!}`] : [path];
}

export function flatten(args: Iterable<ts.Expression>): ts.Expression[] {
  const out: ts.Expression[] = [];
  for (const arg of args) {
    const node = unwrap(ts.isSpreadElement(arg) ? arg.expression : arg);
    if (ts.isArrayLiteralExpression(node)) out.push(...flatten(node.elements));
    else out.push(node);
  }
  return out;
}
