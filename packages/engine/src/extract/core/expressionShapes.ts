import ts from 'typescript6';
import type { Shape } from '@bifrost/shared';
import {
  callbackSource,
  isFunctionNode,
  memberAccess,
  propertyNameText,
  returnedExpressions,
  unwrap,
  unwrapAwait,
} from './ast';
import type { ExtractContext } from './context';
import {
  addsEntry,
  isJavaScript,
  join,
  literalOf,
  objectLiteralShape,
  promiseAllMembers,
  stripNeutral,
} from './literalShapes';
import { applyMutations, asAssigned } from './mutationShapes';
import { Mutations } from './mutations';
import { arrayOf, combine, EMPTY_LIST, isBetter, UNKNOWN, unionOf, unknownCount } from './shapeOps';
import { ShapeBuilder } from './shapes';
import type { Env } from './values';

/**
 * Shape of a value as it is produced at one place in the code.
 *
 * The checker's type is the first source. Where it ends in `any` (an external package, an untyped
 * parameter, a generic helper such as `ok(res, data)`), the expression itself is read: object
 * literals, spreads, mapped arrays and calls are evaluated structurally, using the arguments of
 * the specific call that led here. The more precise of the two answers wins.
 */

const MAX_DEPTH = 24;
const SAME_ELEMENTS = new Set([
  'filter',
  'slice',
  'sort',
  'toSorted',
  'reverse',
  'toReversed',
  'concat',
]);

export class ExpressionShapes {
  private readonly builder: ShapeBuilder;
  private readonly mutations: Mutations;
  private steps = 0;

  constructor(private readonly ctx: ExtractContext) {
    this.builder = new ShapeBuilder(ctx.program);
    this.mutations = new Mutations(ctx.checker, ctx.references, ctx.values);
  }

  evaluate(expr: ts.Expression, env?: Env, onFile?: (file: string) => void): Shape | undefined {
    this.steps = 0;
    return this.shapeOf(expr, env, onFile, 0);
  }

  /** Shape of a type annotation. */
  ofType(node: ts.TypeNode, onFile?: (file: string) => void): Shape | undefined {
    return this.builder.fromType(this.ctx.checker.getTypeFromTypeNode(node), onFile);
  }

  private shapeOf(
    expr: ts.Expression,
    env: Env | undefined,
    onFile: ((file: string) => void) | undefined,
    depth: number,
  ): Shape | undefined {
    if (depth > MAX_DEPTH || ++this.steps > 3000) return UNKNOWN;
    const node = stripNeutral(expr);
    const files: string[] = [];
    const typed = this.builder.fromType(this.typeOf(node), (f) => files.push(f));
    if (this.mutations.reaches(node, env)) {
      const changed = this.changed(node, typed, env, onFile, depth);
      if (changed !== 'unsupported') {
        if (onFile) files.forEach(onFile);
        return changed;
      }
    }
    if (unknownCount(typed) === 0 || ts.isAsExpression(node)) {
      const useful = typed?.kind !== 'unknown';
      if (useful || !ts.isAsExpression(node)) {
        if (onFile) files.forEach(onFile);
        return typed;
      }
      // `value as any` says nothing; the value underneath may say more.
      return this.shapeOf(node.expression, env, onFile, depth + 1);
    }
    const refined = this.fromSyntax(node, env, onFile, depth);
    if (refined === 'unsupported') {
      if (onFile) files.forEach(onFile);
      return typed;
    }
    const both = typed && refined ? combine(typed, refined) : typed ? refined : undefined;
    if (both !== refined && onFile) files.forEach(onFile);
    return both;
  }

  /** Shape of a value that contains objects whose fields were changed after their creation. */
  private changed(
    node: ts.Expression,
    typed: Shape | undefined,
    env: Env | undefined,
    onFile: ((file: string) => void) | undefined,
    depth: number,
  ): Shape | undefined | 'unsupported' {
    const value = unwrap(node);
    const refined = this.fromSyntax(value, env, onFile, depth);
    const isTypeBetter =
      refined === 'unsupported' || (typed?.kind !== 'unknown' && isBetter(typed, refined));
    if (!ts.isIdentifier(value)) return isTypeBetter ? 'unsupported' : refined;
    const mutations = this.mutations.before(value);
    // Another value was assigned: the type still describes the first one.
    const isReassigned = refined !== 'unsupported' && this.mutations.valuesOf(value) !== undefined;
    const created = isReassigned ? undefined : literalOf(this.ctx.references.valueSymbol(value));
    const isLiteral = !!created && ts.isObjectLiteralExpression(created);
    // The type of a list does not know every entry that is added to it later.
    const isList = !!created && ts.isArrayLiteralExpression(created);
    const isFilled = isList && created.elements.length === 0 && mutations.some(addsEntry);
    const start = isFilled ? EMPTY_LIST : isTypeBetter && !isReassigned ? typed : refined;
    for (const { origin } of mutations) {
      const file = this.ctx.program.fileOf(origin);
      if (file !== undefined) onFile?.(file);
    }
    const result = applyMutations(start, mutations, {
      isLiteral,
      isOpenList: isList && isJavaScript(value),
      shapeOf: (e) => this.shapeOf(e, env, onFile, depth + 1),
    });
    return isFilled && typed && result && unknownCount(result) > 0
      ? combine(typed, result)
      : result;
  }

  /** Type of an expression; an un-awaited promise is handled by callers through `await`. */
  private typeOf(node: ts.Expression): ts.Type {
    return this.ctx.checker.getTypeAtLocation(node);
  }

  private fromSyntax(
    node: ts.Expression,
    env: Env | undefined,
    onFile: ((file: string) => void) | undefined,
    depth: number,
  ): Shape | undefined | 'unsupported' {
    const next = (e: ts.Expression, scope = env) => this.shapeOf(e, scope, onFile, depth + 1);
    if (ts.isObjectLiteralExpression(node))
      return objectLiteralShape(node, {
        typeOf: (n) => this.typeOf(n),
        ofSymbol: (symbol, onEach) =>
          this.builder.fromType(this.ctx.checker.getTypeOfSymbol(symbol), onEach),
        isChanged: (value) => this.mutations.reaches(value, env),
        next,
        locate: (n) => this.ctx.program.locate(n),
        onFile,
      });
    if (ts.isArrayLiteralExpression(node)) {
      if (node.elements.length === 0) return EMPTY_LIST;
      const members = node.elements.map((e) => {
        if (!ts.isSpreadElement(e)) return next(e) ?? ({ kind: 'null' } as Shape);
        const spread = next(e.expression);
        return spread?.kind === 'array' ? (spread.element ?? UNKNOWN) : UNKNOWN;
      });
      return { kind: 'array', element: unionOf(members) ?? UNKNOWN };
    }
    if (ts.isConditionalExpression(node)) return join([next(node.whenTrue), next(node.whenFalse)]);
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
        const left = next(node.left);
        const present =
          left?.kind === 'union'
            ? unionOf((left.options ?? []).filter((o) => o.kind !== 'null'))
            : left;
        return join([present?.kind === 'null' ? undefined : present, next(node.right)]);
      }
      if (op === ts.SyntaxKind.AmpersandAmpersandToken)
        return join([{ kind: 'literal', literal: false }, next(node.right)]);
      return 'unsupported';
    }
    if (ts.isAwaitExpression(node)) return this.awaited(node.expression, env, onFile, depth);
    if (ts.isIdentifier(node)) return this.identifier(node, env, onFile, depth);
    if (ts.isCallExpression(node)) return this.call(node, env, onFile, depth);
    if (
      ts.isElementAccessExpression(node) &&
      ts.isNumericLiteral(unwrap(node.argumentExpression))
    ) {
      const list = next(node.expression);
      return list?.kind === 'array' && list.element ? list.element : 'unsupported';
    }
    const access = memberAccess(node);
    if (access) {
      const target = next(access.target);
      const property = target?.kind === 'object' ? target.properties?.[access.name] : undefined;
      if (property && !property.optional) return property.shape;
    }
    return 'unsupported';
  }

  /** The value a promise expression resolves to. */
  private awaited(
    expr: ts.Expression,
    env: Env | undefined,
    onFile: ((file: string) => void) | undefined,
    depth: number,
  ): Shape | undefined | 'unsupported' {
    const inner = unwrap(expr);
    if (ts.isCallExpression(inner)) {
      const all = promiseAllMembers(inner);
      if (all) return this.fromSyntax(all, env, onFile, depth + 1);
      const called = this.call(inner, env, onFile, depth);
      if (called !== 'unsupported') return called;
    }
    const type = this.ctx.checker.getAwaitedType(this.typeOf(inner));
    const typed = type ? this.builder.fromType(type, onFile) : UNKNOWN;
    return typed?.kind === 'unknown' ? this.shapeOf(inner, env, onFile, depth + 1) : typed;
  }

  private identifier(
    node: ts.Identifier,
    env: Env | undefined,
    onFile: ((file: string) => void) | undefined,
    depth: number,
  ): Shape | undefined | 'unsupported' {
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? this.ctx.checker.getShorthandAssignmentValueSymbol(node.parent)
      : this.ctx.checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    if (!declaration) return 'unsupported';
    const values = this.mutations.valuesOf(node);
    if (values)
      return join(
        values.map((v) => {
          const shape = this.shapeOf(v, env, onFile, depth + 1);
          return shape && asAssigned(v, shape);
        }),
      );
    if (ts.isParameter(declaration)) {
      const bound = env?.lookup(declaration);
      if (bound) return this.shapeOf(bound.expr, bound.env, onFile, depth + 1);
      const source = bound === undefined ? callbackSource(declaration) : undefined;
      if (source) {
        const given = source.isEntry
          ? this.shapeOf(source.target, env, onFile, depth + 1)
          : this.resolved(source.target, env, onFile, depth + 1);
        if (!source.isEntry) return given;
        return given?.kind === 'array' && given.element ? given.element : 'unsupported';
      }
      return bound === null && !declaration.initializer ? undefined : 'unsupported';
    }
    if (ts.isVariableDeclaration(declaration) && declaration.initializer && !declaration.type) {
      const isConst = (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0;
      return isConst
        ? this.shapeOf(declaration.initializer, env, onFile, depth + 1)
        : 'unsupported';
    }
    if (ts.isBindingElement(declaration))
      return this.bindingElement(declaration, env, onFile, depth);
    return 'unsupported';
  }

  /** `const [users, total] = await Promise.all([...])` and `const { items } = await list()` */
  private bindingElement(
    node: ts.BindingElement,
    env: Env | undefined,
    onFile: ((file: string) => void) | undefined,
    depth: number,
  ): Shape | undefined | 'unsupported' {
    const pattern = node.parent;
    const owner = pattern.parent;
    if (!ts.isVariableDeclaration(owner) || !owner.initializer || node.dotDotDotToken)
      return 'unsupported';
    if (ts.isArrayBindingPattern(pattern)) {
      const source = unwrapAwait(owner.initializer);
      const all = ts.isCallExpression(source) ? promiseAllMembers(source) : undefined;
      const member =
        all && ts.isArrayLiteralExpression(all)
          ? all.elements[pattern.elements.indexOf(node)]
          : undefined;
      return member ? this.awaited(member, env, onFile, depth + 1) : 'unsupported';
    }
    const name = propertyNameText(node.propertyName ?? node.name);
    const base = this.shapeOf(owner.initializer, env, onFile, depth + 1);
    const property =
      base?.kind === 'object' && name !== undefined ? base.properties?.[name] : undefined;
    return property && !property.optional ? property.shape : 'unsupported';
  }

  private call(
    node: ts.CallExpression,
    env: Env | undefined,
    onFile: ((file: string) => void) | undefined,
    depth: number,
  ): Shape | undefined | 'unsupported' {
    const { values, program } = this.ctx;
    const access = memberAccess(unwrap(node.expression));
    const callback = node.arguments[0];
    if (access && (access.name === 'map' || access.name === 'flatMap') && callback) {
      const targets = values.functionsOf(callback, env);
      if (targets.length === 0) return 'unsupported';
      const elements = targets.map(({ fn, env: closure }) =>
        this.returned(fn, closure, onFile, depth + 1),
      );
      const element = join(elements);
      if (access.name === 'map') return { kind: 'array', element: element ?? { kind: 'null' } };
      return element?.kind === 'array' ? element : { kind: 'array', element: element ?? UNKNOWN };
    }
    if (access?.name === 'then' && callback) {
      const targets = values.functionsOf(callback, env);
      if (targets.length === 0) return 'unsupported';
      return join(
        targets.map(({ fn, env: closure }) => this.returned(fn, closure, onFile, depth + 1)),
      );
    }
    if (access && SAME_ELEMENTS.has(access.name)) {
      const target = this.shapeOf(access.target, env, onFile, depth + 1);
      if (target?.kind !== 'array') return 'unsupported';
      if (access.name !== 'concat') return target;
      const added = node.arguments.map((a) => this.shapeOf(a, env, onFile, depth + 1));
      return join([
        target,
        ...added.map((s) => (s?.kind === 'array' ? s : arrayOf(s ?? UNKNOWN, 1))),
      ]);
    }
    const functions = values.functionsOf(node.expression, env);
    if (functions.length === 0) return 'unsupported';
    return join(
      functions.map(({ fn, env: closure }) => {
        const file = program.fileOf(fn);
        if (file !== undefined) onFile?.(file);
        return this.returned(fn, values.bind(fn, node.arguments, env, closure), onFile, depth + 1);
      }),
    );
  }

  /** What calling (and awaiting) `fn` yields. */
  private returned(
    fn: ts.Node,
    env: Env | undefined,
    onFile: ((file: string) => void) | undefined,
    depth: number,
  ): Shape | undefined {
    if (!isFunctionNode(fn) || fn.asteriskToken) return UNKNOWN;
    const signature = this.ctx.checker.getSignatureFromDeclaration(fn as ts.SignatureDeclaration);
    const type =
      signature &&
      this.ctx.checker.getAwaitedType(this.ctx.checker.getReturnTypeOfSignature(signature));
    const typed = type ? this.builder.fromType(type, onFile) : UNKNOWN;
    const results = returnedExpressions(fn);
    const isChanged = results.some((e) => this.mutations.reaches(e, env));
    if (unknownCount(typed) === 0 && !isChanged) return typed;
    const refined = join(results.map((e) => this.resolved(e, env, onFile, depth)));
    // The type of a changed object still has the fields that were removed.
    if (isChanged) return isBetter(typed, refined) ? typed : refined;
    return typed && refined ? combine(typed, refined) : typed && refined;
  }

  /** `return fetchUser()` and `return await fetchUser()` mean the same to the caller. */
  private resolved(
    expr: ts.Expression,
    env: Env | undefined,
    onFile: ((file: string) => void) | undefined,
    depth: number,
  ): Shape | undefined {
    const shape = this.shapeOf(expr, env, onFile, depth + 1);
    if (shape?.kind !== 'unknown') return shape;
    const awaited = this.awaited(expr, env, onFile, depth + 1);
    return awaited === 'unsupported' ? UNKNOWN : awaited;
  }
}
