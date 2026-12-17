import ts from 'typescript6';
import { isFunctionNode, memberAccess, unwrap, type FunctionNode } from '../core/ast';
import type { ExtractContext } from '../core/context';
import type { Env } from '../core/values';
import { declaredBody } from './declaredBody';
import { isInCatch, priorStatus, statusOf, type SendStatus } from './status';

/**
 * Finds what a handler sends. Follows the response object through chained calls
 * (`res.status(201).json(x)`) and into helpers it is passed to (`ok(res, user)`), keeping the
 * arguments of each call so the body can be evaluated where it was written.
 */

export interface Send {
  /** `json`: a body; `empty`: ends without one; `other`: redirect, file, stream or rendered page. */
  kind: 'json' | 'empty' | 'other';
  status: SendStatus;
  body?: ts.Expression;
  env?: Env;
  node: ts.Node;
}

export interface SendCollection {
  sends: Send[];
  /** Functions that took part, for dependency tracking. */
  functions: Set<FunctionNode>;
  /** The response object reached code that is not in the snapshot. */
  escaped: boolean;
  /** The body type the handler is annotated with, e.g. `Response<User>`. */
  declared?: ts.TypeNode;
}

const PASS_THROUGH = new Set([
  'set',
  'header',
  'setHeader',
  'type',
  'contentType',
  'cookie',
  'clearCookie',
  'location',
  'links',
  'vary',
  'append',
  'attachment',
  'removeHeader',
]);
const BODY = new Set(['json', 'jsonp', 'send']);
const OTHER = new Set([
  'redirect',
  'render',
  'sendFile',
  'sendfile',
  'download',
  'write',
  'writeHead',
  'pipe',
  'format',
  'flushHeaders',
]);
const MAX_HELPER_DEPTH = 6;

/** A handler expression of a route: a function, a list of them, or a wrapper around one. */
export function handlerFunctions(
  ctx: ExtractContext,
  expr: ts.Expression,
  env?: Env,
  depth = 0,
): Array<{ fn: FunctionNode; env?: Env }> {
  if (depth > 5) return [];
  return ctx.values.resolve(expr, env).flatMap((value) => {
    if (isFunctionNode(value.node))
      return value.node.body ? [{ fn: value.node, ...(value.env ? { env: value.env } : {}) }] : [];
    if (ts.isArrayLiteralExpression(value.node)) {
      return value.node.elements.flatMap((e) =>
        handlerFunctions(ctx, ts.isSpreadElement(e) ? e.expression : e, value.env, depth + 1),
      );
    }
    // `asyncHandler(async (req, res) => …)` from a package: the handler is the argument.
    if (ts.isCallExpression(value.node)) {
      return value.node.arguments
        .filter((a) => !ts.isSpreadElement(a))
        .flatMap((a) => handlerFunctions(ctx, a, value.env, depth + 1))
        .filter(({ fn }) => fn.parameters.length >= 2);
    }
    return [];
  });
}

export function collectSends(ctx: ExtractContext, fn: FunctionNode, env?: Env): SendCollection {
  const out: SendCollection = { sends: [], functions: new Set(), escaped: false };
  // Four parameters mean Express error middleware, which never produces the successful response.
  const response = fn.parameters.length === 4 ? undefined : fn.parameters[1];
  if (response) follow(ctx, fn, response, env, out, []);
  else out.functions.add(fn);
  const declared = declaredBody(ctx, fn);
  if (declared) out.declared = declared;
  out.sends.sort((a, b) =>
    a.node.getSourceFile() === b.node.getSourceFile() ? a.node.pos - b.node.pos : 0,
  );
  return out;
}

/** Answers of Express error middleware `(err, req, res, next)`. All of them are error answers. */
export function collectErrorSends(
  ctx: ExtractContext,
  fn: FunctionNode,
  env?: Env,
): SendCollection {
  const out: SendCollection = { sends: [], functions: new Set(), escaped: false };
  const response = fn.parameters[2];
  if (response) follow(ctx, fn, response, env, out, []);
  return { ...out, sends: out.sends.map((send) => ({ ...send, status: 'error' })) };
}

function follow(
  ctx: ExtractContext,
  fn: FunctionNode,
  param: ts.ParameterDeclaration,
  env: Env | undefined,
  out: SendCollection,
  stack: readonly FunctionNode[],
): void {
  if (stack.length > MAX_HELPER_DEPTH || !ts.isIdentifier(param.name)) {
    out.escaped = true;
    return;
  }
  out.functions.add(fn);
  const symbol = ctx.checker.getSymbolAtLocation(param.name);
  if (!symbol) return;
  for (const id of ctx.references.ofSymbol(symbol, param.name.text)) {
    followUse(ctx, id, symbol, env, out, [...stack, fn]);
  }
}

function followUse(
  ctx: ExtractContext,
  id: ts.Identifier,
  symbol: ts.Symbol,
  env: Env | undefined,
  out: SendCollection,
  stack: readonly FunctionNode[],
): void {
  let node: ts.Expression = id;
  let status: SendStatus | undefined;
  const isResponse = (expr: ts.Expression) => {
    const target = unwrap(expr);
    return ts.isIdentifier(target) && ctx.checker.getSymbolAtLocation(target) === symbol;
  };
  for (;;) {
    while (
      ts.isParenthesizedExpression(node.parent) ||
      ts.isNonNullExpression(node.parent) ||
      ts.isAsExpression(node.parent)
    ) {
      node = node.parent;
    }
    const parent = node.parent;
    const access = memberAccess(parent);
    if (!access || access.target !== node) break;
    const call = parent.parent;
    if (!ts.isCallExpression(call) || call.expression !== parent) return; // reads such as res.locals
    const first = call.arguments[0];
    const record = (kind: Send['kind'], body?: ts.Expression) => {
      const effective = status ?? priorStatus(ctx, call, isResponse, env) ?? 'success';
      out.sends.push({
        kind,
        status: effective === 'computed' && isInCatch(call) ? 'error' : effective,
        node: call,
        ...(body ? { body } : {}),
        ...(env ? { env } : {}),
      });
    };
    if (access.name === 'status') {
      if (first) status = statusOf(ctx, first, env);
    } else if (BODY.has(access.name)) return record(first ? 'json' : 'empty', first);
    else if (access.name === 'sendStatus') {
      if (first) status = statusOf(ctx, first, env);
      return record('empty');
    } else if (access.name === 'end') return record(first ? 'other' : 'empty');
    else if (OTHER.has(access.name)) return record('other');
    else if (!PASS_THROUGH.has(access.name)) return;
    node = call;
  }
  followArgument(ctx, node, env, out, stack);
}

/** `sendUser(res, user)`: continue inside the helper, with its parameters bound to these arguments. */
function followArgument(
  ctx: ExtractContext,
  node: ts.Expression,
  env: Env | undefined,
  out: SendCollection,
  stack: readonly FunctionNode[],
): void {
  const call = node.parent;
  if (!ts.isCallExpression(call) || call.expression === node) {
    // `{ req, res }` contexts and assignments are not followed.
    if (!ts.isExpressionStatement(call) && !ts.isReturnStatement(call)) out.escaped = true;
    return;
  }
  const position = call.arguments.indexOf(node);
  const functions = ctx.values.functionsOf(call.expression, env);
  if (functions.length === 0) out.escaped = true;
  for (const { fn, env: closure } of functions) {
    const param = fn.parameters[position];
    if (!param || param.dotDotDotToken || stack.includes(fn)) continue;
    follow(ctx, fn, param, ctx.values.bind(fn, call.arguments, env, closure), out, stack);
  }
}
