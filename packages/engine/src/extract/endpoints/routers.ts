import ts from 'typescript6';
import { isFunctionNode, memberAccess, unwrap } from '../core/ast';
import type { ExtractContext } from '../core/context';
import { externalMember, type Env } from '../core/values';

/**
 * Identifies Express applications and routers. A router is represented by the expression that
 * creates it, so every alias, import, factory result or class property of one router leads to the
 * same node.
 */

export const VERBS = new Map([
  ['get', 'GET'],
  ['post', 'POST'],
  ['put', 'PUT'],
  ['patch', 'PATCH'],
  ['delete', 'DELETE'],
  ['head', 'HEAD'],
  ['options', 'OPTIONS'],
  ['all', 'ALL'],
] as const);

/** Methods that return the application or router they are called on. */
const CHAINING = new Set([
  ...VERBS.keys(),
  'use',
  'set',
  'enable',
  'disable',
  'param',
  'engine',
  'on',
]);
const ROUTER_PACKAGES = new Set([
  'express',
  'express-promise-router',
  'router',
  'express-async-router',
  '@types/express',
]);
const EXPRESS_TYPES = new Set(['Express', 'Application', 'Router', 'IRouter', 'IRoutes']);

export interface RouterOrigin {
  node: ts.Node;
  /**
   * `app`: serves requests by itself, so its routes have complete paths. `router`: needs a mount.
   */
  kind: 'app' | 'router';
  /** Set when the expression is `router.route('/path')`. */
  routePath?: ts.Expression;
}

export class RouterFinder {
  private readonly cache = new Map<ts.Node, RouterOrigin[]>();
  private readonly active = new Set<ts.Node>();

  constructor(private readonly ctx: ExtractContext) {}

  /** Routers an expression may evaluate to. Empty when it is something else. */
  originsOf(expr: ts.Expression, env?: Env): RouterOrigin[] {
    const node = unwrap(expr);
    const cached = env ? undefined : this.cache.get(node);
    if (cached) return cached;
    if (this.active.has(node)) return [];
    this.active.add(node);
    const out = new Map<ts.Node, RouterOrigin>();
    for (const value of this.ctx.values.resolve(node, env)) {
      if (value.external || value.absent) continue;
      for (const origin of this.fromValue(value.node, value.env)) {
        if (!out.has(origin.node)) out.set(origin.node, origin);
      }
    }
    this.active.delete(node);
    const result = [...out.values()];
    if (!env) this.cache.set(node, result);
    return result;
  }

  private fromValue(node: ts.Node, env: Env | undefined): RouterOrigin[] {
    if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
      const kind = this.creation(node, env);
      if (kind) return [{ node, kind }];
    }
    if (ts.isCallExpression(node)) {
      const access = memberAccess(unwrap(node.expression));
      if (access?.name === 'route' && node.arguments[0]) {
        return this.originsOf(access.target, env).map((o) => ({
          ...o,
          routePath: node.arguments[0]!,
        }));
      }
      if (access && CHAINING.has(access.name)) return this.originsOf(access.target, env);
      return [];
    }
    return ts.isParameter(node) ? this.fromParameter(node) : [];
  }

  private creation(
    node: ts.CallExpression | ts.NewExpression,
    env: Env | undefined,
  ): RouterOrigin['kind'] | undefined {
    const external = this.ctx.values.externalOf(node.expression, env);
    if (!external || !ROUTER_PACKAGES.has(external.module)) return undefined;
    const member = externalMember(external);
    if (member === 'Router') return 'router';
    if (member !== '') return undefined;
    return external.module === 'express' ? 'app' : 'router';
  }

  /** `function registerRoutes(app) { app.get(...) }`: the router is whatever callers pass. */
  private fromParameter(param: ts.ParameterDeclaration): RouterOrigin[] {
    const fn = param.parent;
    if (!isFunctionNode(fn)) return [];
    const position = fn.parameters.indexOf(param);
    const out = new Map<ts.Node, RouterOrigin>();
    let isCalled = false;
    for (const reference of this.ctx.references.ofFunction(fn)) {
      const call = reference.parent;
      if (!ts.isCallExpression(call) || call.expression !== reference) continue;
      const argument = call.arguments[position];
      if (!argument) continue;
      isCalled = true;
      for (const origin of this.originsOf(argument)) out.set(origin.node, origin);
    }
    if (out.size > 0) return [...out.values()];
    // Nobody in this repository passes a router, but the annotation says the parameter is one.
    if (isCalled || !param.type || !ts.isTypeReferenceNode(param.type)) return [];
    const name = param.type.typeName;
    const typeName = ts.isIdentifier(name) ? name.text : name.right.text;
    return EXPRESS_TYPES.has(typeName)
      ? [{ node: param, kind: typeName.includes('Rout') ? 'router' : 'app' }]
      : [];
  }
}
