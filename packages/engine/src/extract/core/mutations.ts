import ts from 'typescript6';
import { accessPath, EVERY, isFullLoop, isInBody, isUndefined, outside } from './accessPaths';
import {
  callbackSource,
  enclosingFunction,
  literalKeys,
  memberAccess,
  propertyNameText,
  returnedExpressions,
  unwrap,
  unwrapAwait,
  walk,
} from './ast';
import { contains, reachOf } from './reach';
import type { References } from './references';
import type { Env, ValueResolver } from './values';

/**
 * Changes made to an object after it was created.
 *
 * `delete user.email; res.json(user)` sends no `email`, while the type of `user` still has one. The
 * compiler does not track that, so a contract taken from types alone would miss the removal.
 */

export interface Mutation {
  /** `remove`: the field is gone. `set`: assigned. `merge`: Object.assign. `add`: a list entry.
   * `opaque`: something is done to it that is not described here. */
  kind: 'remove' | 'set' | 'merge' | 'add' | 'opaque';
  /** The changed field; for a computed name, the object that has it. */
  path: readonly string[];
  /** Names a computed key can have; empty when it can be anything. */
  keys?: readonly string[];
  value?: ts.Expression;
  /** Does not happen every time. */
  isConditional: boolean;
  /** Where the change happens in the function that uses the object. */
  node: ts.Node;
  /** The statement that changes it, which may be in a helper in another file. */
  origin: ts.Node;
}

const MAX_DEPTH = 5;
const MAX_VISITED = 4000;
const ITERATORS = /^(?:forEach|map)$/;
const ADDS_ENTRIES = /^(?:push|unshift)$/;
const CHANGES_ARGUMENT =
  /^(?:Object\.(?:defineProperty|defineProperties|setPrototypeOf)|Reflect\.(?:set|deleteProperty|defineProperty))$/;
const ASSIGNMENTS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
]);

export class Mutations {
  private readonly all = new Map<ts.Symbol, Mutation[]>();
  private readonly reached = new Map<ts.Node, boolean>();

  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly references: References,
    private readonly values: ValueResolver,
  ) {}

  /** Does the value of `expr` contain an object that is changed after it was created? */
  reaches(expr: ts.Node, env?: Env): boolean {
    if (env && ts.isIdentifier(expr)) {
      const declaration = this.symbolOf(expr)?.valueDeclaration;
      const bound = declaration && ts.isParameter(declaration) ? env.lookup(declaration) : null;
      if (bound && this.reaches(bound.expr, bound.env)) return true;
    }
    return this.search(expr, { left: MAX_VISITED });
  }

  private search(root: ts.Node, budget: { left: number }): boolean {
    const cached = this.reached.get(root);
    if (cached !== undefined) return cached;
    this.reached.set(root, false); // also ends cycles
    const next: ts.Node[] = [];
    let found = false;
    walk(root, (node) => {
      if (found || --budget.left < 0 || ts.isTypeNode(node)) return false;
      if (ts.isIdentifier(node)) {
        const symbol = this.symbolOf(node);
        const declaration = symbol?.valueDeclaration;
        if (!symbol || !declaration) return true;
        if (this.before(node).length > 0 || this.valuesOf(node)) found = true;
        else if (ts.isVariableDeclaration(declaration) && declaration.initializer)
          next.push(declaration.initializer);
        else if (ts.isParameter(declaration)) {
          const source = callbackSource(declaration);
          if (source) next.push(source.target);
        } else if (ts.isBindingElement(declaration)) {
          const owner = ts.findAncestor(declaration, ts.isVariableDeclaration);
          if (owner?.initializer) next.push(owner.initializer);
        }
      } else if (ts.isCallExpression(node)) {
        // `users.map((u) => { delete u.secret; return u; })`
        const called = [node.expression, ...node.arguments].flatMap((e) =>
          ts.isSpreadElement(e) ? [] : this.values.functionsOf(e),
        );
        for (const { fn } of called) next.push(...returnedExpressions(fn));
      }
      return true;
    });
    if (!found) found = next.some((node) => this.search(node, budget));
    this.reached.set(root, found);
    return found;
  }

  /**
   * Values that the variable can have at `use`, if it got another one than the first. The compiler
   * keeps the type of the first value, which is wrong in JavaScript: `let u = …; u = toDto(u)`.
   */
  valuesOf(use: ts.Identifier): ts.Expression[] | undefined {
    return this.assignedTo(use)?.values;
  }

  /** `since`: the last assignment that always happens; what was changed before it is gone. */
  private assignedTo(use: ts.Identifier): { values: ts.Expression[]; since?: ts.Node } | undefined {
    const symbol = this.symbolOf(use);
    const declaration = symbol?.valueDeclaration;
    if (!symbol || !declaration || !ts.isVariableDeclaration(declaration)) return undefined;
    if (declaration.type || !ts.isIdentifier(declaration.name)) return undefined;
    if (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) return undefined;
    let values = declaration.initializer ? [declaration.initializer] : [];
    let since: ts.Node | undefined;
    let isChanged = false;
    const user = enclosingFunction(use);
    for (const id of this.references.ofSymbol(symbol, declaration.name.text)) {
      const { parent } = outside(id);
      const isAssignment =
        ts.isBinaryExpression(parent) &&
        unwrap(parent.left) === id &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
      if (!isAssignment || contains(parent, use)) continue;
      const isSameFlow = contains(user, parent);
      if (isSameFlow && parent.pos > use.pos) continue;
      const reach = isSameFlow ? reachOf(parent, { use }) : 'maybe';
      if (reach === 'never') continue;
      isChanged = true;
      if (reach === 'always') since = parent;
      values = reach === 'always' ? [parent.right] : [...values, parent.right];
    }
    return isChanged ? { values, ...(since ? { since } : {}) } : undefined;
  }

  /** Changes to the variable that have happened when it is used at `use`. */
  before(use: ts.Identifier): Mutation[] {
    const symbol = this.symbolOf(use);
    if (!symbol) return [];
    const all = this.of(symbol);
    if (all.length === 0) return all;
    const user = enclosingFunction(use);
    const since = this.assignedTo(use)?.since;
    return all.flatMap((mutation) => {
      const { node } = mutation;
      // `row.label = row.name` reads the object as it was before the change.
      if (contains(node, use))
        return isInBody(node, use) ? [{ ...mutation, isConditional: true }] : [];
      const changer = enclosingFunction(node);
      const isEarlier = node.pos < use.pos;
      const isSameFlow = contains(user, node) || (contains(changer, use) && isEarlier);
      // Other code changes the variable at some time.
      if (!isSameFlow) return [{ ...mutation, isConditional: true }];
      if (!isEarlier || (since && node.pos < since.pos)) return [];
      const reach = reachOf(node, { use });
      if (reach === 'never') return [];
      return [reach === 'maybe' ? { ...mutation, isConditional: true } : mutation];
    });
  }

  private of(symbol: ts.Symbol, depth = 0): Mutation[] {
    const cached = this.all.get(symbol);
    if (cached) return cached;
    const declaration = symbol.valueDeclaration;
    const isVariable =
      declaration &&
      (ts.isVariableDeclaration(declaration) ||
        ts.isParameter(declaration) ||
        ts.isBindingElement(declaration));
    if (!isVariable || depth > MAX_DEPTH || !ts.isIdentifier(declaration.name)) return [];
    const out: Mutation[] = [];
    this.all.set(symbol, out);
    for (const use of this.references.ofSymbol(symbol, declaration.name.text))
      out.push(...this.at(use, depth));
    return out;
  }

  private at(use: ts.Identifier, depth: number): Mutation[] {
    const { target, path, key } = accessPath(use);
    const parent = outside(target).parent;
    const keys = key && (literalKeys(this.checker.getTypeAtLocation(key)) ?? []);
    const change = (kind: Mutation['kind'], value?: ts.Expression): Mutation[] => [
      {
        kind,
        path,
        isConditional: path.includes(EVERY) && !isFullLoop(parent, use),
        node: (path.includes(EVERY) && isFullLoop(parent, use)) || parent,
        origin: parent,
        ...(keys ? { keys } : {}),
        ...(value ? { value } : {}),
      },
    ];
    if (ts.isDeleteExpression(parent)) return path.length > 0 || keys ? change('remove') : [];
    if (
      ts.isBinaryExpression(parent) &&
      unwrap(parent.left) === target &&
      ASSIGNMENTS.has(parent.operatorToken.kind)
    ) {
      if (path.length === 0 && !keys) return []; // the variable itself gets another value
      return isUndefined(parent.right) ? change('remove') : change('set', parent.right);
    }
    if (keys) return [];
    if (ts.isVariableDeclaration(parent) && parent.initializer)
      return this.ofAliases(parent.name, path, depth);
    if (ts.isForOfStatement(parent) && unwrapAwait(parent.expression) === target) {
      const [variable] = ts.isVariableDeclarationList(parent.initializer)
        ? parent.initializer.declarations
        : [];
      return variable ? this.ofEntry(variable.name, parent.statement, parent, path, depth) : [];
    }
    if (ts.isCallExpression(parent)) return this.inCall(parent, target, path, depth);
    const access = memberAccess(parent);
    const call = parent.parent;
    if (access?.target !== target || !ts.isCallExpression(call) || call.expression !== parent)
      return [];
    if (ADDS_ENTRIES.test(access.name)) {
      return call.arguments.map((value) => ({
        kind: 'add' as const,
        path,
        value,
        isConditional: false,
        node: call,
        origin: call,
      }));
    }
    const [callback] = call.arguments;
    if (!ITERATORS.test(access.name) || !callback) return [];
    return this.values.functionsOf(callback).flatMap(({ fn }) => {
      const [entry] = fn.parameters;
      return entry && fn.body ? this.ofEntry(entry.name, fn.body, call, path, depth) : [];
    });
  }

  /** `const { owner } = user; delete owner.secret;` changes the user as well. */
  private ofAliases(name: ts.BindingName, path: readonly string[], depth: number): Mutation[] {
    if (ts.isIdentifier(name)) {
      const symbol = this.checker.getSymbolAtLocation(name);
      return (symbol ? this.of(symbol, depth + 1) : []).map((mutation) => ({
        ...mutation,
        path: [...path, ...mutation.path],
      }));
    }
    if (!ts.isObjectBindingPattern(name)) return [];
    return name.elements.flatMap((element) => {
      const key = propertyNameText(element.propertyName ?? element.name);
      // `...rest` is a new object.
      if (key === undefined || element.dotDotDotToken) return [];
      return this.ofAliases(element.name, [...path, key], depth);
    });
  }

  /** Changes to the variable that stands for each entry of a list. */
  private ofEntry(
    name: ts.BindingName,
    body: ts.Node,
    loop: ts.Node,
    path: readonly string[],
    depth: number,
  ): Mutation[] {
    if (!ts.isIdentifier(name)) return [];
    const symbol = this.checker.getSymbolAtLocation(name);
    return (symbol ? this.of(symbol, depth + 1) : []).map((mutation) => ({
      ...mutation,
      path: [...path, EVERY, ...mutation.path],
      isConditional:
        mutation.isConditional || reachOf(mutation.node, { body, name: name.text }) !== 'always',
      node: loop,
    }));
  }

  /** `Object.assign(body, more)`, `stripSecrets(user)` */
  private inCall(
    call: ts.CallExpression,
    target: ts.Expression,
    path: readonly string[],
    depth: number,
  ): Mutation[] {
    const position = call.arguments.findIndex((a) => unwrap(a) === target);
    if (position < 0) return [];
    const access = memberAccess(unwrap(call.expression));
    const owner = access && ts.isIdentifier(access.target) ? access.target.text : '';
    if (position === 0 && access && CHANGES_ARGUMENT.test(`${owner}.${access.name}`))
      return [{ kind: 'opaque', path, isConditional: false, node: call, origin: call }];
    if (
      access?.name === 'assign' &&
      ts.isIdentifier(access.target) &&
      access.target.text === 'Object'
    ) {
      if (position > 0) return [];
      return call.arguments.slice(1).map((value) => ({
        kind: 'merge' as const,
        path,
        value: ts.isSpreadElement(value) ? value.expression : value,
        isConditional: false,
        node: call,
        origin: call,
      }));
    }
    return this.values.functionsOf(call.expression).flatMap(({ fn }) => {
      const param = fn.parameters[position];
      if (!param || !fn.body || !ts.isIdentifier(param.name)) return [];
      const symbol = this.checker.getSymbolAtLocation(param.name);
      const until = { body: fn.body as ts.Node, name: param.name.text };
      return (symbol ? this.of(symbol, depth + 1) : []).map((mutation) => ({
        ...mutation,
        path: [...path, ...mutation.path],
        isConditional: mutation.isConditional || reachOf(mutation.node, until) !== 'always',
        node: call,
      }));
    });
  }

  private symbolOf(node: ts.Identifier): ts.Symbol | undefined {
    return this.references.valueSymbol(node);
  }
}
