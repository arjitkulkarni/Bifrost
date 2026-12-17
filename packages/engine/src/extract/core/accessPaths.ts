import ts from 'typescript6';
import { enclosingFunction, looksLikeIndex, memberAccess, unwrap } from './ast';
import { contains, reachOf } from './reach';

/** Where a variable is used, and which part of its value is meant there. */

/** Name of a path step that means "every entry of the list". */
export const EVERY = '[]';

/** `user.address.street` around `user`, up to the outermost access or the first computed one. */
export function accessPath(use: ts.Identifier): {
  target: ts.Expression;
  path: string[];
  key?: ts.Expression;
} {
  let target: ts.Expression = use;
  const path: string[] = [];
  for (;;) {
    const parent = outside(target).parent;
    const access = memberAccess(parent);
    const isCalled = ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
    if (access && unwrap(access.target) === target && !isCalled) {
      target = parent as ts.Expression;
      path.push(access.name);
      continue;
    }
    if (ts.isElementAccessExpression(parent) && unwrap(parent.expression) === target) {
      const index = unwrap(parent.argumentExpression);
      const next = outside(parent).parent;
      // `users[i].name = …`: one entry, and which one is not tracked.
      if (ts.isNumericLiteral(index) || (looksLikeIndex(index) && memberAccess(next))) {
        target = parent;
        path.push(EVERY);
        continue;
      }
      return { target: parent, path, key: parent.argumentExpression };
    }
    return { target, path };
  }
}

/** The outermost expression that only wraps `node` in parentheses, casts or `!`. */
export function outside(node: ts.Expression): ts.Expression {
  let current = node;
  while (current.parent && unwrap(current.parent as ts.Expression) === unwrap(node))
    current = current.parent as ts.Expression;
  return current;
}

/** Is `use` in the body of the loop, or in the callback, that `node` runs several times? */
export const isInBody = (node: ts.Node, use: ts.Node): boolean =>
  ts.isIterationStatement(node, false)
    ? contains(node.statement, use)
    : contains(node, enclosingFunction(use) ?? node.getSourceFile());

/** `for (let i = 0; i < users.length; i++) delete users[i].secret;` reaches every entry. */
export function isFullLoop(node: ts.Node, use: ts.Identifier): ts.Node | undefined {
  const loop = ts.findAncestor(node, ts.isForStatement);
  const isFull =
    loop?.condition?.getText().includes(`${use.text}.length`) &&
    reachOf(node, { body: loop.statement, name: use.text }) === 'always';
  return isFull ? loop : undefined;
}

export const isUndefined = (expr: ts.Expression): boolean => {
  const value = unwrap(expr);
  return (ts.isIdentifier(value) && value.text === 'undefined') || ts.isVoidExpression(value);
};
