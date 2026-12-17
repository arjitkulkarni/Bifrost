import ts from 'typescript6';
import {
  importedName,
  isFunctionNode,
  memberAccess,
  propertyNameText,
  returnedExpressions,
  unwrapAwait,
  type FunctionNode,
} from './ast';
import { classMember, enclosingClass, fromClassProperty, type ValueWalker } from './classValues';
import type { ModuleResolver } from './modules';
import type { AnalysisProgram } from './program';
import type { SyntaxIndex } from './syntaxIndex';
import { Env, isDefinite, isNothing, type Binding, type External, type Value } from './valueTypes';

export {
  Env,
  externalMember,
  type Bindable,
  type Binding,
  type External,
  type Value,
} from './valueTypes';

/**
 * Answers "which expression does this value come from?" across variables, imports, object members,
 * classes and factory functions, without executing anything. Routers, handlers, HTTP clients,
 * Mongoose schemas and URL constants are all found through it.
 *
 * The result is a set of origins. An origin that cannot be followed further is returned as is, so
 * callers can tell "this is an unknown call" apart from "this does not exist".
 */
const MAX_DEPTH = 28;
const MAX_STEPS = 4000;
const MAX_RESULTS = 24;

export class ValueResolver {
  private readonly cache = new Map<ts.Node, Value[]>();
  private readonly active = new Set<ts.Node>();
  private steps = 0;
  private readonly walker: ValueWalker = {
    follow: (expr, env, depth) => this.follow(expr, env, depth),
    fromDeclaration: (node, env, depth) => this.fromDeclaration(node, env, depth),
    bind: (fn, args, callerEnv, closure) => this.bind(fn, args, callerEnv, closure),
  };

  constructor(
    private readonly program: AnalysisProgram,
    private readonly modules: ModuleResolver,
    private readonly index: SyntaxIndex,
  ) {}

  /** Origins of an expression. `env` supplies arguments when following a specific call. */
  resolve(expr: ts.Expression, env?: Env): Value[] {
    if (this.active.size > 0) return this.follow(expr, env, 1);
    const cached = env ? undefined : this.cache.get(expr);
    if (cached) return cached;
    this.steps = 0;
    const result = this.follow(expr, env, 0);
    this.active.clear();
    if (!env) this.cache.set(expr, result);
    return result;
  }

  /** The external package member an expression refers to, if any. */
  externalOf(expr: ts.Expression, env?: Env): External | undefined {
    return this.resolve(expr, env).find((v) => v.external)?.external;
  }

  /** Functions an expression may refer to, with the environment they close over. */
  functionsOf(expr: ts.Expression, env?: Env): Array<{ fn: FunctionNode; env?: Env }> {
    return this.resolve(expr, env)
      .filter((v): v is Value & { node: FunctionNode } => isFunctionNode(v.node) && !!v.node.body)
      .map((v) => ({ fn: v.node, ...(v.env ? { env: v.env } : {}) }));
  }

  /** Environment for the body of `fn` when called with `args`. */
  bind(fn: FunctionNode, args: readonly ts.Expression[], callerEnv?: Env, closure?: Env): Env {
    const params = new Map<ts.ParameterDeclaration, Binding | null>();
    const spread = args.findIndex((a) => ts.isSpreadElement(a));
    fn.parameters.forEach((param, i) => {
      if (param.dotDotDotToken || (spread >= 0 && i >= spread)) return;
      const arg = args[i];
      if (arg) params.set(param, { expr: arg, ...(callerEnv ? { env: callerEnv } : {}) });
      else params.set(param, null);
    });
    return new Env(params, closure);
  }

  /** A named member of an already resolved value. */
  member(value: Value, name: string): Value[] {
    this.steps = 0;
    return this.memberOf(value, name, 1);
  }

  private follow(expr: ts.Expression, env: Env | undefined, depth: number): Value[] {
    const node = unwrapAwait(expr);
    const opaque: Value[] = [{ node, ...(env ? { env } : {}) }];
    if (depth > MAX_DEPTH || ++this.steps > MAX_STEPS) return opaque;
    if (this.active.has(node) && !env) return [];
    this.active.add(node);
    try {
      const found = this.step(node, env, depth, opaque);
      // Some of the alternatives would look like all of them.
      return found.length > MAX_RESULTS ? opaque : found;
    } finally {
      this.active.delete(node);
    }
  }

  private step(node: ts.Expression, env: Env | undefined, depth: number, opaque: Value[]): Value[] {
    if (ts.isIdentifier(node)) {
      const symbol = this.program.checker.getSymbolAtLocation(node);
      const found = symbol ? this.fromSymbol(symbol, env, depth + 1) : [];
      return found.length > 0 ? found : opaque;
    }
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      const self = env?.thisValue;
      if (self) return [self];
      const owner = enclosingClass(node);
      return owner ? [{ node: owner }] : opaque;
    }
    const access = memberAccess(node);
    if (access) {
      const found = this.follow(access.target, env, depth + 1).flatMap((v) =>
        this.memberOf(v, access.name, depth + 1),
      );
      if (found.length > 0) return found;
      const symbol = this.program.checker.getSymbolAtLocation(access.nameNode);
      const viaType = symbol ? this.fromSymbol(symbol, env, depth + 1) : [];
      return viaType.length > 0 ? viaType : opaque;
    }
    if (ts.isConditionalExpression(node)) {
      return [
        ...this.follow(node.whenTrue, env, depth + 1),
        ...this.follow(node.whenFalse, env, depth + 1),
      ];
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
        const left = this.follow(node.left, env, depth + 1).filter((v) => !isNothing(v));
        if (left.length > 0 && left.every(isDefinite)) return left;
        return [...left, ...this.follow(node.right, env, depth + 1)];
      }
      if (
        op === ts.SyntaxKind.AmpersandAmpersandToken ||
        op === ts.SyntaxKind.CommaToken ||
        op === ts.SyntaxKind.EqualsToken
      ) {
        return this.follow(node.right, env, depth + 1);
      }
      return opaque;
    }
    if (ts.isCallExpression(node)) return this.fromCall(node, env, depth, opaque);
    return opaque;
  }

  private fromCall(
    call: ts.CallExpression,
    env: Env | undefined,
    depth: number,
    opaque: Value[],
  ): Value[] {
    const first = call.arguments[0];
    if (first && ts.isStringLiteralLike(first)) {
      const isImport = call.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(call.expression) && call.expression.text === 'require';
      if (isImport || isRequire) return this.fromModule(first.text, call, isRequire, depth);
    }
    const callee = unwrapAwait(call.expression);
    const access = memberAccess(callee);
    // `controller.list.bind(controller)` and `Object.freeze(x)` are still the same value.
    if (access?.name === 'bind') return this.follow(access.target, env, depth + 1);
    if (access?.name === 'freeze' && first) return this.follow(first, env, depth + 1);

    const results: Value[] = [];
    for (const value of this.follow(callee, env, depth + 1)) {
      if (!isFunctionNode(value.node) || !value.node.body || value.node.asteriskToken)
        return opaque;
      const inner = this.bind(value.node, call.arguments, env, value.env);
      for (const returned of returnedExpressions(value.node)) {
        results.push(...this.follow(returned, inner, depth + 1));
        if (results.length > MAX_RESULTS) return results;
      }
    }
    return results.length > 0 ? results : opaque;
  }

  private fromModule(specifier: string, from: ts.Node, commonJs: boolean, depth: number): Value[] {
    const file = this.program.fileOf(from);
    const target = file === undefined ? undefined : this.modules.resolve(specifier, file).file;
    if (target === undefined) return [{ node: from, external: { module: specifier, path: [] } }];
    const source = this.program.sourceFor(target);
    if (!source) return [];
    const value: Value = { node: source };
    if (!commonJs) return [value];
    const assigned = this.memberOf(value, 'export=', depth + 1);
    return assigned.length > 0 ? assigned : [value];
  }

  private fromSymbol(symbol: ts.Symbol, env: Env | undefined, depth: number): Value[] {
    let current = symbol;
    for (let hop = 0; hop < 20; hop++) {
      const declaration = current.declarations?.[0];
      if (declaration) {
        const external = this.externalImport(declaration);
        if (external) return [{ node: declaration, external }];
        if (ts.isExportAssignment(declaration))
          return this.follow(declaration.expression, env, depth + 1);
      }
      if (!(current.flags & ts.SymbolFlags.Alias)) break;
      const next = this.program.checker.getImmediateAliasedSymbol(current);
      if (!next || next === current) break;
      current = next;
    }
    const results: Value[] = [];
    for (const declaration of current.declarations ?? []) {
      results.push(...this.fromDeclaration(declaration, env, depth + 1));
    }
    return results;
  }

  /** The package an import declaration refers to, when it does not resolve inside the snapshot. */
  private externalImport(declaration: ts.Declaration): External | undefined {
    const imported = importedName(declaration);
    if (!imported) return undefined;
    const file = this.program.fileOf(declaration);
    if (file === undefined || this.modules.resolve(imported.module, file).file !== undefined)
      return undefined;
    return imported;
  }

  private fromDeclaration(node: ts.Declaration, env: Env | undefined, depth: number): Value[] {
    if (this.program.isLibNode(node)) return [{ node }];
    if (ts.isVariableDeclaration(node)) {
      const bound = env?.lookup(node);
      if (bound) return this.follow(bound.expr, bound.env, depth);
      if (node.initializer) return this.follow(node.initializer, env, depth);
      return this.assignedValues(node, env, depth);
    }
    if (ts.isBindingElement(node)) return this.fromBindingElement(node, env, depth);
    if (ts.isParameter(node)) {
      const bound = env?.lookup(node);
      if (bound) return this.follow(bound.expr, bound.env, depth);
      if (node.initializer) return this.follow(node.initializer, env, depth);
      return [bound === null ? { node, absent: true } : { node }];
    }
    if (isFunctionNode(node)) return node.body ? [{ node, ...(env ? { env } : {}) }] : [];
    if (ts.isClassLike(node) || ts.isSourceFile(node) || ts.isEnumDeclaration(node))
      return [{ node }];
    if (ts.isPropertyAssignment(node)) return this.follow(node.initializer, env, depth);
    if (ts.isShorthandPropertyAssignment(node)) {
      const symbol = this.program.checker.getShorthandAssignmentValueSymbol(node);
      return symbol ? this.fromSymbol(symbol, env, depth + 1) : [];
    }
    if (ts.isPropertyDeclaration(node)) return fromClassProperty(this.walker, node, env, depth);
    if (ts.isEnumMember(node)) return [{ node }];
    // CommonJS: `module.exports = x`, `exports.name = x`.
    const candidate: ts.Node = ts.isBinaryExpression(node) ? node : node.parent;
    const assignment =
      ts.isBinaryExpression(candidate) &&
      (candidate === node || (candidate.left as ts.Node) === node)
        ? candidate
        : undefined;
    return assignment ? this.follow(assignment.right, env, depth) : [];
  }

  /** `let app; … app = express()` */
  private assignedValues(
    node: ts.VariableDeclaration,
    env: Env | undefined,
    depth: number,
  ): Value[] {
    if (!ts.isIdentifier(node.name)) return [];
    const symbol = this.program.checker.getSymbolAtLocation(node.name);
    const source = node.getSourceFile();
    const results: Value[] = [];
    for (const id of this.index.identifiersNamed(node.name.text)) {
      const parent = id.parent;
      if (!ts.isBinaryExpression(parent) || parent.left !== id || id.getSourceFile() !== source)
        continue;
      if (parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
      if (this.program.checker.getSymbolAtLocation(id) !== symbol) continue;
      results.push(...this.follow(parent.right, env, depth + 1));
      if (results.length >= 8) break;
    }
    return results;
  }

  private fromBindingElement(
    node: ts.BindingElement,
    env: Env | undefined,
    depth: number,
  ): Value[] {
    const pattern = node.parent;
    const owner = pattern.parent;
    let bases: Value[] = [];
    if (ts.isBindingElement(owner)) bases = this.fromBindingElement(owner, env, depth + 1);
    else if (ts.isParameter(owner) || env?.lookup(owner))
      bases = this.fromDeclaration(owner, env, depth + 1);
    else if (owner.initializer) bases = this.follow(owner.initializer, env, depth + 1);
    const name = ts.isArrayBindingPattern(pattern)
      ? String(pattern.elements.indexOf(node))
      : propertyNameText(node.propertyName ?? node.name);
    if (name === undefined || node.dotDotDotToken) return [];
    const found = bases.flatMap((v) => this.memberOf(v, name, depth + 1));
    if (found.every((v) => v.absent) && node.initializer)
      return this.follow(node.initializer, env, depth + 1);
    return found;
  }

  private memberOf(value: Value, name: string, depth: number): Value[] {
    if (value.external) {
      return [
        {
          node: value.node,
          external: { module: value.external.module, path: [...value.external.path, name] },
        },
      ];
    }
    if (depth > MAX_DEPTH || ++this.steps > MAX_STEPS) return [];
    if (value.absent) return [value];
    const { node, env } = value;
    if (ts.isObjectLiteralExpression(node)) return this.objectMember(node, name, env, depth);
    if (ts.isArrayLiteralExpression(node)) {
      const element = /^\d{1,4}$/.test(name) ? node.elements[Number(name)] : undefined;
      return element && !ts.isSpreadElement(element) ? this.follow(element, env, depth + 1) : [];
    }
    if (ts.isSourceFile(node)) return this.exportedMember(node, name, depth);
    if (ts.isNewExpression(node)) {
      return this.follow(node.expression, env, depth + 1).flatMap((c) =>
        ts.isClassLike(c.node) ? classMember(this.walker, c.node, name, value, depth + 1) : [],
      );
    }
    if (ts.isClassLike(node)) return classMember(this.walker, node, name, undefined, depth + 1);
    return [];
  }

  /** Last definition wins, as in JavaScript; a spread we cannot read makes the answer unknown. */
  private objectMember(
    node: ts.ObjectLiteralExpression,
    name: string,
    env: Env | undefined,
    depth: number,
  ): Value[] {
    for (let i = node.properties.length - 1; i >= 0; i--) {
      const property = node.properties[i]!;
      if (ts.isSpreadAssignment(property)) {
        const found = this.follow(property.expression, env, depth + 1).flatMap((v) =>
          this.memberOf(v, name, depth + 1),
        );
        if (found.length === 0) return [];
        if (!found.every((v) => v.absent)) return found.filter((v) => !v.absent);
        continue;
      }
      const key = propertyNameText(property.name);
      if (key === undefined) return [];
      if (key === name) return this.fromDeclaration(property, env, depth + 1);
    }
    return [{ node, absent: true }];
  }

  private exportedMember(source: ts.SourceFile, name: string, depth: number): Value[] {
    const module = this.program.moduleOf(source);
    if (!module) return [];
    const exports = module.exports;
    const own = exports?.get(ts.escapeLeadingUnderscores(name));
    if (own) return this.fromSymbol(own, undefined, depth + 1);
    const assigned = exports?.get(ts.InternalSymbolName.ExportEquals);
    if (assigned && name !== 'export=') {
      const values = this.fromSymbol(assigned, undefined, depth + 1);
      return name === 'default' ? values : values.flatMap((v) => this.memberOf(v, name, depth + 1));
    }
    const reExported = this.program.checker.getExportsOfModule(module).find((s) => s.name === name);
    return reExported ? this.fromSymbol(reExported, undefined, depth + 1) : [];
  }
}
