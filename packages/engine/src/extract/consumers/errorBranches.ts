import ts from 'typescript6';
import { alwaysLeaves, isFunctionNode, memberAccess, unwrap } from '../core/ast';

/**
 * Tells reads of an error body apart from reads of the successful response.
 *
 * `if (!res.ok) throw new Error(body.message)` reads a field that only the error contract has.
 * Counting it as a requirement on the success response would produce a false failure.
 */

export interface Failure {
  /**
   * `request`: the HTTP status says that the request failed, so this is an error body.
   * `reported`: a flag says so (`body.success`, `job.error`). The flag may also describe the thing
   * that was asked for, so the read still counts when the successful response has the field.
   */
  kind: 'request' | 'reported';
  /** The response value the flag belongs to, and the name of the flag. */
  flag?: { target: ts.Node; name?: string };
}

interface Signal {
  failed: boolean;
  isHttp: boolean;
  flag?: Failure['flag'];
}

/** Is this expression (a part of) the response body? */
export type IsBody = (node: ts.Node) => boolean;

const SUCCESS = /^(?:ok|isOk|success|isSuccess|successful|succeeded)$/;
const FAILURE = /^(?:err|errors?|isError|hasErrors?|failed|failure|isFailure)$/;

/** Syntax that can limit the code inside it to failed requests. */
const DECIDES: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.ThrowStatement,
  ts.SyntaxKind.CatchClause,
  ts.SyntaxKind.NewExpression,
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.Block,
]);

/** How `node` is limited to failed requests; undefined when it also runs for successful ones. */
export function failureAt(node: ts.Node, isBody: IsBody): Failure | undefined {
  let found: Failure | undefined;
  let child = node;
  for (let parent = node.parent as ts.Node | undefined; parent; parent = child.parent) {
    const signal = DECIDES.has(parent.kind) ? signalAround(parent, child, node, isBody) : undefined;
    if (signal?.failed) {
      if (signal.isHttp) return { kind: 'request' };
      if (!found?.flag) {
        found = { kind: 'reported', ...(signal.flag ? { flag: signal.flag } : {}) };
      }
    }
    if (isFunctionNode(parent)) {
      // `.then((body) => { … })` still belongs to the surrounding control flow.
      const call = parent.parent;
      if (!ts.isCallExpression(call) || memberAccess(unwrap(call.expression))?.name !== 'then')
        break;
    }
    child = parent;
  }
  return found;
}

function signalAround(
  parent: ts.Node,
  child: ts.Node,
  node: ts.Node,
  isBody: IsBody,
): Signal | undefined {
  if (ts.isThrowStatement(parent) || ts.isCatchClause(parent))
    return { failed: true, isHttp: false };
  if (ts.isNewExpression(parent)) {
    const isError = child !== parent.expression && isErrorClass(parent.expression);
    return isError ? { failed: true, isHttp: false } : undefined;
  }
  if (ts.isIfStatement(parent)) {
    if (child === parent.expression) return probe(node, isBody);
    return signalOf(parent.expression, child === parent.thenStatement, isBody);
  }
  if (ts.isConditionalExpression(parent)) {
    if (child === parent.condition) return probe(node, isBody);
    return signalOf(parent.condition, child === parent.whenTrue, isBody);
  }
  if (!ts.isBlock(parent)) return undefined;
  // After `if (res.ok) return …;` only the failure case continues.
  for (const statement of parent.statements) {
    if (statement === child) break;
    if (!ts.isIfStatement(statement) || statement.elseStatement) continue;
    if (!alwaysLeaves(statement.thenStatement)) continue;
    const signal = signalOf(statement.expression, false, isBody);
    if (signal?.failed) return signal;
  }
  return undefined;
}

const isErrorClass = (expr: ts.Expression): boolean => {
  const callee = unwrap(expr);
  const name = ts.isIdentifier(callee) ? callee.text : memberAccess(callee)?.name;
  return name !== undefined && /(?:Error|Exception)$/.test(name);
};

/** `if (data.error)`: asks whether an error is present, which is fine when the field is absent. */
function probe(node: ts.Node, isBody: IsBody): Signal | undefined {
  const signal = ts.isExpression(node) ? flagSignal(node, isBody) : undefined;
  return signal?.failed ? signal : undefined;
}

/** What does `condition` evaluating to `outcome` say about the request? */
function signalOf(condition: ts.Expression, outcome: boolean, isBody: IsBody): Signal | undefined {
  const node = unwrap(condition);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
    return signalOf(node.operand, !outcome, isBody);
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
      const left = signalOf(node.left, outcome, isBody);
      const right = signalOf(node.right, outcome, isBody);
      // `a && b` is true only when both are, and false when either is; `a || b` the other way round.
      const isBoth = (op === ts.SyntaxKind.AmpersandAmpersandToken) === outcome;
      if (isBoth) return left ?? right;
      const failure = [left, right].find((s) => s?.failed && s.flag) ?? left ?? right;
      if (!failure?.failed) return undefined;
      return { ...failure, isHttp: left?.isHttp === true && right?.isHttp === true };
    }
    return comparisonSignal(node, op, outcome, isBody);
  }
  const signal = flagSignal(node, isBody);
  return signal && { ...signal, failed: signal.failed === outcome };
}

/** A flag on its own: `res.ok`, `body.success`, `isError`. Describes the case that it is true. */
function flagSignal(expr: ts.Expression, isBody: IsBody): Signal | undefined {
  const node = unwrap(expr);
  const access = memberAccess(node);
  const name = access?.name ?? (ts.isIdentifier(node) ? node.text : '');
  const isSuccess = SUCCESS.test(name);
  if (!isSuccess && !FAILURE.test(name)) return undefined;
  const flag = flagOf(node, isBody);
  return { failed: !isSuccess, isHttp: !flag && name === 'ok', ...(flag ? { flag } : {}) };
}

function flagOf(node: ts.Expression, isBody: IsBody): Failure['flag'] {
  if (isBody(node)) return { target: node };
  const access = memberAccess(node);
  return access && isBody(access.target) ? { target: access.target, name: access.name } : undefined;
}

function comparisonSignal(
  node: ts.BinaryExpression,
  op: ts.SyntaxKind,
  outcome: boolean,
  isBody: IsBody,
): Signal | undefined {
  const left = unwrap(node.left);
  const right = unwrap(node.right);
  if (op === ts.SyntaxKind.InKeyword) {
    if (!ts.isStringLiteralLike(left) || !FAILURE.test(left.text)) return undefined;
    const flag = isBody(right) ? { flag: { target: right, name: left.text } } : {};
    return { failed: outcome, isHttp: false, ...flag };
  }
  const flag = flagOf(left, isBody);
  if (ts.isNumericLiteral(right)) {
    const name = memberAccess(left)?.name ?? (ts.isIdentifier(left) ? left.text : '');
    if (name !== 'status' && name !== 'statusCode') return undefined;
    const failed = statusFailure(Number(right.text), op, outcome);
    if (failed === undefined) return undefined;
    return { failed, isHttp: !flag, ...(flag ? { flag } : {}) };
  }
  const isEqual =
    op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken;
  const isDifferent =
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsToken;
  if (!isEqual && !isDifferent) return undefined;
  const holds = isEqual === outcome;
  if (right.kind === ts.SyntaxKind.TrueKeyword) return signalOf(left, holds, isBody);
  if (right.kind === ts.SyntaxKind.FalseKeyword) return signalOf(left, !holds, isBody);
  if (!ts.isStringLiteralLike(right)) return undefined;
  // `body.status === 'error'`
  const isFailure = /^(?:error|fail|failed|failure)$/i.test(right.text);
  if (!isFailure && !/^(?:ok|success|succeeded)$/i.test(right.text)) return undefined;
  return { failed: isFailure === holds, isHttp: false, ...(flag ? { flag } : {}) };
}

/** `res.status === 200`, `res.status !== 200`, `res.status >= 400` */
function statusFailure(code: number, op: ts.SyntaxKind, outcome: boolean): boolean | undefined {
  // "No content" is one of several successes: `if (res.status === 204) return;` excludes nothing else.
  if (code === 204 || code === 205 || code === 304) return undefined;
  switch (op) {
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
    case ts.SyntaxKind.EqualsEqualsToken:
      return code >= 400 === outcome;
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsToken:
      return code < 400 === outcome;
    case ts.SyntaxKind.GreaterThanToken:
    case ts.SyntaxKind.GreaterThanEqualsToken:
      return code >= 299 ? outcome : undefined;
    case ts.SyntaxKind.LessThanToken:
      return code <= 400 && code > 200 ? !outcome : undefined;
    default:
      return undefined;
  }
}
