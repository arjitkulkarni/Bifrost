import ts from 'typescript6';
import { isFunctionNode, memberAccess, unwrap } from '../core/ast';
import { constantsFrom } from '../core/constants';
import type { ExtractContext } from '../core/context';
import type { Env } from '../core/values';

/** Decides whether a response belongs to the successful contract or is an error answer. */

export type SendStatus = 'success' | 'error' | 'computed';

const SUCCESS_NAMES =
  /^(?:OK|CREATED|ACCEPTED|NO_CONTENT|PARTIAL_CONTENT|RESET_CONTENT|HTTP_STATUS_(?:OK|CREATED|ACCEPTED|NO_CONTENT))$/i;

export function statusOf(ctx: ExtractContext, expr: ts.Expression, env?: Env): SendStatus {
  const values = ctx.values.resolve(expr, env);
  // `StatusCodes.NOT_FOUND` from a package has no visible value, but its name says what it is.
  const named = values.find((v) => v.external && /status|http2|constants/i.test(v.external.module));
  if (named) return SUCCESS_NAMES.test(named.external!.path.at(-1) ?? '') ? 'success' : 'error';
  const { known, complete } = constantsFrom(ctx, values);
  const codes = known.filter((v): v is number => typeof v === 'number');
  if (codes.some((c) => c < 400)) return 'success';
  // `err.status || 500`: every value we can see is an error, and so is the intent.
  if (codes.length > 0) return 'error';
  return complete && known.includes(undefined) ? 'success' : 'computed';
}

/**
 * `res.status(404); res.json(...)` and `res.statusCode = 404; res.end(...)`: the status was set by
 * an earlier statement of the same block.
 */
export function priorStatus(
  ctx: ExtractContext,
  send: ts.Node,
  isResponse: (expr: ts.Expression) => boolean,
  env?: Env,
): SendStatus | undefined {
  let statement: ts.Node = send;
  while (statement.parent && !ts.isBlock(statement.parent)) {
    if (isFunctionNode(statement.parent)) return undefined;
    statement = statement.parent;
  }
  const block = statement.parent as ts.Block | undefined;
  if (!block) return undefined;
  const index = block.statements.indexOf(statement as ts.Statement);
  for (let i = index - 1; i >= 0; i--) {
    const previous = block.statements[i]!;
    if (!ts.isExpressionStatement(previous)) continue;
    const expr = unwrap(previous.expression);
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const target = memberAccess(expr.left);
      if (target?.name === 'statusCode' && isResponse(target.target))
        return statusOf(ctx, expr.right, env);
    }
    if (ts.isCallExpression(expr) && expr.arguments[0]) {
      const target = memberAccess(unwrap(expr.expression));
      if (target?.name === 'status' && isResponse(target.target))
        return statusOf(ctx, expr.arguments[0], env);
    }
  }
  return undefined;
}

export function isInCatch(node: ts.Node): boolean {
  for (
    let current = node.parent as ts.Node | undefined;
    current;
    current = current.parent as ts.Node | undefined
  ) {
    if (ts.isCatchClause(current)) return true;
    if (isFunctionNode(current)) {
      const call = current.parent;
      const method = ts.isCallExpression(call)
        ? memberAccess(unwrap(call.expression))?.name
        : undefined;
      if (method === 'catch') return true;
      if (method !== 'then' && method !== 'finally') return false;
    }
  }
  return false;
}
