import ts from 'typescript6';
import type { ExtractContext } from './context';
import type { Env, Value } from './values';

/** Constant values of expressions, including enums, imported constants and bound arguments. */

export type Constant = string | number | boolean | null | undefined;

export interface ConstantSet {
  known: Constant[];
  /** False when the expression can also take values that are not statically visible. */
  complete: boolean;
}

export function constantsOf(ctx: ExtractContext, expr: ts.Expression, env?: Env): ConstantSet {
  return constantsFrom(ctx, ctx.values.resolve(expr, env));
}

export function constantsFrom(ctx: ExtractContext, values: readonly Value[]): ConstantSet {
  const known = new Set<Constant>();
  let complete = values.length > 0;
  for (const value of values) {
    const constant = value.external ? NOT_CONSTANT : constantOf(ctx, value);
    if (constant === NOT_CONSTANT) complete = false;
    else known.add(constant);
  }
  return { known: [...known], complete };
}

const NOT_CONSTANT = Symbol('not constant');

function constantOf(ctx: ExtractContext, { node, absent }: Value): Constant | typeof NOT_CONSTANT {
  if (absent) return undefined;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isIdentifier(node) && node.text === 'undefined') return undefined;
  if (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)) {
    const value = Number(node.operand.text);
    return node.operator === ts.SyntaxKind.MinusToken ? -value : NOT_CONSTANT;
  }
  if (ts.isEnumMember(node)) return ctx.checker.getConstantValue(node) ?? NOT_CONSTANT;
  if (ts.isExpression(node)) {
    const type = ctx.checker.getTypeAtLocation(node);
    if (type.isStringLiteral() || type.isNumberLiteral()) return type.value;
  }
  return NOT_CONSTANT;
}
