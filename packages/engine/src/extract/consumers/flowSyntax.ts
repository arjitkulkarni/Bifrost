import ts from 'typescript6';
import {
  enclosingFunction,
  isWriteTarget,
  literalKeys,
  looksLikeIndex,
  memberAccess,
  propertyNameText,
  unwrap,
} from '../core/ast';
import type { ExtractContext } from '../core/context';
import { calleeNames } from './callNames';
import { failureAt } from './errorBranches';
import type { ResponseFlow } from './flow';
import { isTransparent, isUsedAsWhole, type FlowState } from './flowState';

const ASSIGNMENTS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);

/** Where a tracked value goes next, judged by the syntax around it. */
export class SyntaxFlow {
  constructor(
    private readonly ctx: ExtractContext,
    private readonly flow: ResponseFlow,
  ) {}

  process(node: ts.Expression, current: FlowState): void {
    const parent = node.parent;
    // What happens to an error body says nothing about the successful response.
    const isError = failureAt(node, this.flow.isBody)?.kind === 'request';
    const state: FlowState = isError ? { ...current, isError } : current;
    // The operands of `a ?? b` have been looked at. Asking for the type of every link of a long
    // chain makes the compiler check the whole chain again each time.
    if (!ts.isBinaryExpression(node))
      this.flow.noteType(this.ctx.checker.getTypeAtLocation(node), state);
    if (isTransparent(parent)) return this.flow.enqueue(parent, state);

    const access = memberAccess(parent);
    if (access && access.target === node) {
      return this.access(parent as ts.Expression, access.name, access.nameNode, state);
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === node)
      return this.index(parent, state);
    if (ts.isCallExpression(parent)) return this.flow.calls.argument(parent, node, state);
    if (ts.isNewExpression(parent)) return this.flow.calls.construct(parent, node, state);
    const isNamed =
      ts.isVariableDeclaration(parent) || ts.isBindingElement(parent) || ts.isParameter(parent);
    if (isNamed && parent.initializer === node) return this.flow.bindName(parent.name, state);
    if (ts.isBinaryExpression(parent)) return this.binary(parent, node, state);
    if (ts.isConditionalExpression(parent)) {
      if (parent.condition !== node) this.flow.enqueue(parent, state);
    } else if (ts.isReturnStatement(parent)) {
      const fn = enclosingFunction(parent);
      if (fn) this.flow.returnFrom(fn, state);
    } else if (ts.isArrowFunction(parent) && parent.body === node)
      this.flow.returnFrom(parent, state);
    else if (ts.isPropertyAssignment(parent) && parent.initializer === node) {
      const name = propertyNameText(parent.name);
      // `{ [user.id]: user }` is looked up by keys that are only known at run time.
      if (name === undefined) this.flow.escape(state);
      else this.flow.enqueue(parent.parent, { ...state, wrap: [name, ...state.wrap] });
    } else if (ts.isShorthandPropertyAssignment(parent)) {
      this.flow.enqueue(parent.parent, { ...state, wrap: [parent.name.text, ...state.wrap] });
    } else if (ts.isSpreadAssignment(parent)) this.spread(parent, state);
    else if (ts.isArrayLiteralExpression(parent)) {
      if (isDependencyList(parent)) return;
      this.flow.enqueue(parent, {
        ...state,
        wrap: [`#${parent.elements.indexOf(node)}`, ...state.wrap],
      });
    } else if (ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent)) {
      this.flow.enqueue(parent.parent, state);
    } else if (ts.isForOfStatement(parent) && parent.expression === node) {
      const list = ts.isVariableDeclarationList(parent.initializer)
        ? parent.initializer
        : undefined;
      const element = this.flow.elementOf(state);
      if (list?.declarations[0] && element) this.flow.bindName(list.declarations[0].name, element);
      else if (element) this.flow.escape(state);
    } else if (ts.isJsxExpression(parent) || ts.isJsxSpreadAttribute(parent))
      this.flow.calls.jsx(parent, state);
    else if (!isUsedAsWhole(parent, node)) this.flow.escape(state);
  }

  private access(node: ts.Expression, name: string, nameNode: ts.Node, state: FlowState): void {
    const call = node.parent;
    if (ts.isCallExpression(call) && call.expression === node) {
      // JSON holds no functions, so a called property is a method of the value, never a field.
      if (state.wrap[0] === name) this.flow.enqueue(node, { ...state, wrap: state.wrap.slice(1) });
      else this.flow.calls.method(call, name, state);
      return;
    }
    if (isWriteTarget(node)) return;
    const isLibrary = this.isLibraryMember(nameNode);
    const next = this.flow.member(state, name, nameNode, name === 'length' || isLibrary);
    if (next) this.flow.enqueue(node, next);
    // Without a type, `box.length` may be a field as well as the length of a list.
    else if (name === 'length' && !isLibrary && state.wrap.length === 0 && !state.omit?.has(name))
      this.flow.escape({ ...state, path: [...state.path, name] });
  }

  /** `users[0]`, `users[i]` and `user[field]`. Any field can be behind a computed name. */
  private index(parent: ts.ElementAccessExpression, state: FlowState): void {
    const key = parent.argumentExpression;
    const type = this.ctx.checker.getTypeAtLocation(key);
    const names = literalKeys(type);
    for (const name of names ?? []) {
      const next = this.flow.member(state, name, key, false);
      if (next) this.flow.enqueue(parent, next);
    }
    if (names) return;
    // `users[Symbol.iterator]()`: the entries are taken out by hand.
    if (type.flags & ts.TypeFlags.ESSymbolLike) return this.flow.escape(state);
    const isVague = (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
    const isName = (type.flags & ts.TypeFlags.StringLike) !== 0 || type.isUnion();
    const isList = state.wrap[0]?.startsWith('#') === true;
    if (!isList && (isName || (isVague && !looksLikeIndex(key)))) {
      this.flow.escape(state);
      if (isName) return;
    }
    const element = this.flow.elementOf(
      state,
      ts.isNumericLiteral(key) ? Number(key.text) : undefined,
    );
    if (element) this.flow.enqueue(parent, element);
  }

  /** `.length` of a string or `.size` of a Map belongs to the language, not to the response. */
  private isLibraryMember(nameNode: ts.Node): boolean {
    const declaration = this.ctx.checker.getSymbolAtLocation(nameNode)?.declarations?.[0];
    return declaration !== undefined && this.ctx.program.isLibNode(declaration);
  }

  private binary(parent: ts.BinaryExpression, node: ts.Expression, state: FlowState): void {
    const op = parent.operatorToken.kind;
    const isRight = parent.right === node;
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return this.flow.enqueue(parent, state);
    }
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.CommaToken) {
      if (isRight) this.flow.enqueue(parent, state);
      return;
    }
    if (!ASSIGNMENTS.has(op) || !isRight) return;
    const target = parent.left;
    if (ts.isIdentifier(target)) {
      const symbol = this.ctx.checker.getSymbolAtLocation(target);
      if (!symbol) return;
      this.flow.noteType(this.ctx.checker.getTypeOfSymbol(symbol), state);
      for (const use of this.ctx.references.ofName(target)) {
        if (use !== target) this.flow.enqueue(use, state);
      }
    } else {
      // `this.user = …`, `state.user = …`: later readers are found through the declared type.
      this.flow.noteType(this.ctx.checker.getTypeAtLocation(target), state);
      this.flow.escape(state);
    }
    this.flow.enqueue(parent, state);
  }

  private spread(parent: ts.SpreadAssignment, state: FlowState): void {
    const literal = parent.parent;
    if (state.wrap.length > 0) return this.flow.enqueue(literal, state);
    // With a second spread a field may come from either source; claiming a read would be a guess.
    if (literal.properties.filter(ts.isSpreadAssignment).length > 1) {
      this.flow.escape(state);
      return;
    }
    const names = literal.properties.flatMap((p) =>
      ts.isSpreadAssignment(p) ? [] : (propertyNameText(p.name) ?? []),
    );
    this.flow.enqueue(literal, { ...state, omit: new Set([...(state.omit ?? []), ...names]) });
  }
}

/** `useEffect(() => { … }, [user])` compares the value and needs none of its fields. */
function isDependencyList(list: ts.ArrayLiteralExpression): boolean {
  const call = list.parent;
  return (
    ts.isCallExpression(call) &&
    call.arguments.indexOf(list) > 0 &&
    /^use[A-Z]/.test(calleeNames(call).name) &&
    ts.isFunctionLike(unwrap(call.arguments[0]!))
  );
}
