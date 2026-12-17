import ts from 'typescript6';
import { memberAccess, unwrap } from '../core/ast';

/**
 * What a condition says about the presence of response fields: after `if (user.fullName)` the field
 * is there, in the other branch it is not.
 */

type Path = readonly string[];
/** Response paths an expression stands for; several when one line serves several requests. */
export type PathsOf = (node: ts.Node) => readonly Path[];

export interface Fact {
  path: Path;
  present: boolean;
  /**
   * The condition asks whether the field exists, not whether its value is truthy. `user.isActive`
   * being false says nothing about an API that stopped sending it.
   */
  isExistence: boolean;
}

/** Facts that hold when `condition` evaluates to `outcome`. */
export function factsOf(condition: ts.Expression, outcome: boolean, pathsOf: PathsOf): Fact[] {
  const node = unwrap(condition);
  const own = pathsOf(node);
  if (own.length > 0) return all(own, outcome, false);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
    return factsOf(node.operand, !outcome, pathsOf);
  if (ts.isCallExpression(node)) return fromCall(node, outcome, pathsOf);
  if (!ts.isBinaryExpression(node)) return [];

  const op = node.operatorToken.kind;
  if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
    const left = factsOf(node.left, outcome, pathsOf);
    const right = factsOf(node.right, outcome, pathsOf);
    // `a && b` is true only when both are, and false when either is; `a || b` the other way round.
    const isBoth = (op === ts.SyntaxKind.AmpersandAmpersandToken) === outcome;
    return isBoth ? [...left, ...right] : left.filter((l) => right.some((r) => isSame(l, r)));
  }
  if (op === ts.SyntaxKind.InKeyword) {
    const key = unwrap(node.left);
    return ts.isStringLiteralLike(key) ? all(below(node.right, key.text, pathsOf), outcome) : [];
  }
  return fromComparison(node, op, outcome, pathsOf);
}

const all = (paths: readonly Path[], present: boolean, isExistence = true): Fact[] =>
  paths.map((path) => ({ path, present, isExistence }));

const isSame = (a: Fact, b: Fact): boolean =>
  a.present === b.present && a.path.join('\u0000') === b.path.join('\u0000');

const below = (target: ts.Expression, key: string, pathsOf: PathsOf): Path[] =>
  pathsOf(unwrap(target)).map((path) => [...path, key]);

/** `Boolean(x)`, `Array.isArray(x)`, `Object.hasOwn(user, 'x')`, `user.hasOwnProperty('x')` */
function fromCall(call: ts.CallExpression, outcome: boolean, pathsOf: PathsOf): Fact[] {
  const callee = unwrap(call.expression);
  const access = memberAccess(callee);
  const name = access?.name ?? (ts.isIdentifier(callee) ? callee.text : '');
  const [first, second] = call.arguments;
  if (!first) return [];
  if (name === 'Boolean' || name === 'isArray')
    return all(pathsOf(unwrap(first)), outcome, name === 'isArray');
  if (name === 'hasOwn' && second && ts.isStringLiteralLike(second))
    return all(below(first, second.text, pathsOf), outcome);
  if (name === 'hasOwnProperty' && access && ts.isStringLiteralLike(first))
    return all(below(access.target, first.text, pathsOf), outcome);
  return [];
}

function fromComparison(
  node: ts.BinaryExpression,
  op: ts.SyntaxKind,
  outcome: boolean,
  pathsOf: PathsOf,
): Fact[] {
  const isStrict =
    op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  const isLoose =
    op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken;
  if (!isStrict && !isLoose) return [];
  const isNegated =
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsToken;
  const isEqual = outcome !== isNegated;
  const left = unwrap(node.left);
  const right = unwrap(node.right);

  if (ts.isTypeOfExpression(left) && ts.isStringLiteralLike(right)) {
    const paths = pathsOf(unwrap(left.expression));
    return all(paths, right.text === 'undefined' ? !isEqual : isEqual);
  }
  const paths = pathsOf(left);
  if (paths.length === 0) return [];
  if (ts.isIdentifier(right) && right.text === 'undefined') return all(paths, !isEqual);
  // A field that is missing is `undefined`, so `x !== null` is true without the field.
  if (right.kind === ts.SyntaxKind.NullKeyword) return isLoose ? all(paths, !isEqual) : [];
  const isLiteral =
    ts.isLiteralExpression(right) ||
    right.kind === ts.SyntaxKind.TrueKeyword ||
    right.kind === ts.SyntaxKind.FalseKeyword;
  return isLiteral && isEqual ? all(paths, true, false) : [];
}
