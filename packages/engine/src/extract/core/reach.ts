import ts from 'typescript6';
import { alwaysLeaves, isFunctionNode, unwrap } from './ast';

/** Which statements have run when control reaches a certain place in a function. */

/** Is `node` inside `outer`? Without `outer`, the module itself is meant. */
export const contains = (outer: ts.Node | undefined, node: ts.Node): boolean =>
  outer === undefined || ts.findAncestor(node, (n) => n === outer) !== undefined;

/**
 * Has `node` run when control reaches `use`, or the end of `body`? `never` when it only runs on a
 * way that does not lead there, such as `if (guest) { delete user.email; return res.json(user); }`.
 */
export function reachOf(
  node: ts.Node,
  until: { use: ts.Node } | { body: ts.Node; name: string },
): 'always' | 'maybe' | 'never' {
  const isEnd = (n: ts.Node) => ('use' in until ? contains(n, until.use) : n === until.body);
  let isCertain = true;
  let child = node;
  for (let parent = node.parent; parent && !isEnd(child); parent = parent.parent) {
    if (isFunctionNode(parent) || ts.isIterationStatement(parent, false)) isCertain = false;
    else if (ts.isIfStatement(parent) && child !== parent.expression) {
      // The use is in the other branch, or not reached from this one.
      if ('use' in until && (isEnd(parent) || alwaysLeaves(child))) return 'never';
      isCertain = false;
    } else if (
      ts.isConditionalExpression(parent) ||
      ts.isCaseOrDefaultClause(parent) ||
      ts.isCatchClause(parent)
    )
      isCertain = false;
    else if (ts.isBinaryExpression(parent) && child === parent.right) {
      const op = parent.operatorToken.kind;
      if (
        op === ts.SyntaxKind.AmpersandAmpersandToken ||
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.QuestionQuestionToken
      )
        isCertain = false;
    } else if (ts.isBlock(parent) && 'body' in until) {
      // `if (user.isAdmin) continue; delete user.email;`
      const before = parent.statements.slice(0, parent.statements.indexOf(child as ts.Statement));
      const isSkippable = before.some(
        (s) =>
          ts.isIfStatement(s) &&
          alwaysLeaves(s.thenStatement) &&
          !isAbsenceTest(s.expression, until.name),
      );
      if (isSkippable) isCertain = false;
    }
    child = parent;
  }
  return isCertain ? 'always' : 'maybe';
}

/** `if (!user) return;` leaves only when there is no object that could be changed. */
function isAbsenceTest(condition: ts.Expression, name: string): boolean {
  const node = unwrap(condition);
  const isVariable = (e: ts.Expression) => {
    const inner = unwrap(e);
    return ts.isIdentifier(inner) && inner.text === name;
  };
  if (ts.isPrefixUnaryExpression(node))
    return node.operator === ts.SyntaxKind.ExclamationToken && isVariable(node.operand);
  return (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken ||
      node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) &&
    isVariable(node.left) &&
    /^(?:null|undefined)$/.test(unwrap(node.right).getText())
  );
}
