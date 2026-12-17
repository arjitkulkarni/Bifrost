import ts from 'typescript6';

/**
 * Syntax helpers shared by every extractor. Traversal is iterative on purpose: the sources are
 * untrusted and a deeply nested expression must not be able to exhaust the call stack.
 */

export type FunctionNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;

const FUNCTION_KINDS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
]);

/** Asked for every ancestor of every read, so it is one lookup. */
export const isFunctionNode = (node: ts.Node | undefined): node is FunctionNode =>
  node !== undefined && FUNCTION_KINDS.has(node.kind);

/** Visit `root` and all descendants in source order. Return `false` from `visit` to skip children. */
export function walk(root: ts.Node, visit: (node: ts.Node) => boolean | void): void {
  const stack: ts.Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (visit(node) === false) continue;
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  }
}

/**
 * Deepest nesting below `root`. Long `a + b + c` chains lean to the left and are handled
 * iteratively by the compiler, so they do not count as nesting. `a && b && c` does: the compiler
 * enters every operand with the conditions before it, which costs stack and, for each operand,
 * a walk through all of them. Such a chain counts double.
 */
export function nestingDepth(root: ts.Node, stopAt: number): number {
  let deepest = 0;
  const stack: Array<[ts.Node, number]> = [[root, 0]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop()!;
    if (depth > deepest) deepest = depth;
    if (deepest > stopAt) return deepest;
    ts.forEachChild(node, (child) => {
      const isChain =
        ts.isBinaryExpression(node) && child === node.left && ts.isBinaryExpression(child);
      const levels = !isChain ? 1 : isLogical(node.operatorToken.kind) ? 2 : 0;
      stack.push([child, depth + levels]);
    });
  }
  return deepest;
}

const isLogical = (operator: ts.SyntaxKind): boolean =>
  operator === ts.SyntaxKind.AmpersandAmpersandToken ||
  operator === ts.SyntaxKind.BarBarToken ||
  operator === ts.SyntaxKind.QuestionQuestionToken;

/** Remove syntax that does not change the runtime value: parentheses, casts, `!`, `satisfies`. */
export function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/** Like `unwrap`, and also looks through `await`. */
export function unwrapAwait(node: ts.Expression): ts.Expression {
  let current = unwrap(node);
  while (ts.isAwaitExpression(current)) current = unwrap(current.expression);
  return current;
}

/** The name of a property when it is statically known. */
export function propertyNameText(
  name: ts.PropertyName | ts.BindingName | undefined,
): string | undefined {
  if (!name) return undefined;
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name))
    return name.text;
  if (ts.isComputedPropertyName(name)) {
    const inner = unwrap(name.expression);
    return ts.isStringLiteralLike(inner) || ts.isNumericLiteral(inner) ? inner.text : undefined;
  }
  return undefined;
}

/** `a.b` and `a['b']` → { target: a, name: "b", nameNode }. */
export function memberAccess(
  node: ts.Node,
): { target: ts.Expression; name: string; nameNode: ts.Node } | undefined {
  if (ts.isPropertyAccessExpression(node)) {
    return { target: node.expression, name: node.name.text, nameNode: node.name };
  }
  if (ts.isElementAccessExpression(node)) {
    const argument = unwrap(node.argumentExpression);
    if (ts.isStringLiteralLike(argument)) {
      return { target: node.expression, name: argument.text, nameNode: argument };
    }
  }
  return undefined;
}

/** Text of the last identifier of a callee or expression, e.g. `this.config.apiUrl` → "apiUrl". */
export function lastName(node: ts.Expression): string | undefined {
  const inner = unwrap(node);
  if (ts.isIdentifier(inner)) return inner.text;
  return memberAccess(inner)?.name;
}

/** Nearest function that contains `node` (excluding `node` itself). */
export function enclosingFunction(node: ts.Node): FunctionNode | undefined {
  let current = node.parent as ts.Node | undefined;
  while (current) {
    if (isFunctionNode(current)) return current;
    current = current.parent as ts.Node | undefined;
  }
  return undefined;
}

/** Expressions a function can return. Nested functions are not entered. */
export function returnedExpressions(fn: FunctionNode): ts.Expression[] {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const out: ts.Expression[] = [];
  walk(fn.body, (node) => {
    if (isFunctionNode(node) || ts.isClassLike(node)) return false;
    if (ts.isReturnStatement(node) && node.expression) out.push(node.expression);
    return true;
  });
  return out;
}

/**
 * What the first parameter of a callback stands for: the awaited value in `load().then((u) => …)`,
 * one entry in `users.map((u) => …)`.
 */
export function callbackSource(
  param: ts.ParameterDeclaration,
): { target: ts.Expression; isEntry: boolean } | undefined {
  const fn = param.parent;
  if (fn.parameters[0] !== param || !ts.isExpression(fn)) return undefined;
  const call = fn.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== fn) return undefined;
  const access = memberAccess(unwrap(call.expression));
  if (access?.name === 'then') return { target: access.target, isEntry: false };
  const isEntry = access !== undefined && /^(?:map|flatMap|forEach|filter|find)$/.test(access.name);
  return isEntry ? { target: access.target, isEntry } : undefined;
}

/** In untyped code only the name tells a list position from a field name. */
export const looksLikeIndex = (key: ts.Expression): boolean =>
  ts.isIdentifier(key) && /^(?:[ijkn]|idx|pos(?:ition)?|\w*[iI]ndex)$/.test(key.text);

export const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === kind) ?? false);

/** Is this access the target of a write (`x.y = …`, `delete x.y`, `x.y++`) rather than a read? */
export function isWriteTarget(node: ts.Node): boolean {
  let current = node;
  let parent = node.parent as ts.Node | undefined;
  while (parent && (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent))) {
    current = parent;
    parent = parent.parent as ts.Node | undefined;
  }
  if (!parent) return false;
  if (ts.isDeleteExpression(parent)) return true;
  return (
    ts.isBinaryExpression(parent) &&
    parent.left === current &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  );
}

/** Do the statements after this one run only when it was skipped? */
export function alwaysLeaves(statement: ts.Node): boolean {
  if (
    ts.isReturnStatement(statement) ||
    ts.isThrowStatement(statement) ||
    ts.isContinueStatement(statement) ||
    ts.isBreakStatement(statement)
  )
    return true;
  const last = ts.isBlock(statement) ? statement.statements.at(-1) : undefined;
  return last !== undefined && alwaysLeaves(last);
}

const MAX_KEYS = 20;

/** `user[key]` where the type of `key` lists every name it can have. */
export function literalKeys(type: ts.Type): string[] | undefined {
  const members = type.isUnion() ? type.types : [type];
  if (members.length > MAX_KEYS) return undefined;
  const names = members.flatMap((m) => (m.isStringLiteral() ? [m.value] : []));
  return names.length === members.length ? names : undefined;
}

/** Source text of a node on one line, shortened for messages. */
export function snippet(node: ts.Node, max = 120): string {
  const text = node.getText().replace(/\s+/g, ' ');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The module and export an import or re-export names: `import { Router } from 'express'`. */
export function importedName(
  declaration: ts.Declaration,
): { module: string; path: string[] } | undefined {
  let specifier: ts.Expression | undefined;
  let path: string[] = [];
  if (ts.isImportSpecifier(declaration)) {
    specifier = declaration.parent.parent.parent.moduleSpecifier;
    path = [(declaration.propertyName ?? declaration.name).text];
  } else if (ts.isImportClause(declaration)) {
    specifier = declaration.parent.moduleSpecifier;
    path = ['default'];
  } else if (ts.isNamespaceImport(declaration)) {
    specifier = declaration.parent.parent.moduleSpecifier;
  } else if (ts.isExportSpecifier(declaration)) {
    specifier = declaration.parent.parent.moduleSpecifier;
    path = [(declaration.propertyName ?? declaration.name).text];
  } else if (ts.isImportEqualsDeclaration(declaration)) {
    const reference = declaration.moduleReference;
    if (ts.isExternalModuleReference(reference)) specifier = reference.expression;
  }
  return specifier && ts.isStringLiteralLike(specifier)
    ? { module: specifier.text, path }
    : undefined;
}
