import ts from 'typescript6';
import { isFunctionNode, returnedExpressions, unwrap, walk, type FunctionNode } from './ast';
import type { ExtractContext } from './context';
import type { Env } from './values';

/**
 * Which repository files contribute to a value? Follows the data from the expression through
 * variables, calls and type declarations. A function with a declared return type is a boundary:
 * its contract is the annotation, so what it received as arguments does not contribute.
 */

const MAX_NODES = 6000;

export class DependencyCollector {
  private readonly visited = new Set<ts.Node>();
  private budget = MAX_NODES;

  constructor(
    private readonly ctx: ExtractContext,
    readonly files: Set<string>,
  ) {}

  addNode(node: ts.Node): void {
    const file = this.ctx.program.fileOf(node);
    if (file !== undefined) this.files.add(file);
  }

  addExpression(expr: ts.Expression, env?: Env, depth = 0): void {
    if (this.visited.has(expr) || depth > 24) return;
    this.visited.add(expr);
    this.addNode(expr);
    walk(expr, (node) => {
      if (--this.budget < 0) return false;
      if (ts.isAsExpression(node) && node.type.getText() !== 'const') {
        this.addType(node.type);
        return (
          node.type.kind === ts.SyntaxKind.AnyKeyword ||
          node.type.kind === ts.SyntaxKind.UnknownKeyword
        );
      }
      if (ts.isTypeNode(node)) return false;
      if (ts.isCallExpression(node)) {
        const functions = this.ctx.values.functionsOf(node.expression, env);
        for (const { fn, env: closure } of functions) {
          this.addFunction(fn, this.ctx.values.bind(fn, node.arguments, env, closure), depth);
        }
        // Arguments matter only when the result is inferred from them.
        return functions.length === 0 || functions.some(({ fn }) => !hasDeclaredResult(fn));
      }
      if (ts.isIdentifier(node)) this.addIdentifier(node, env, depth);
      return true;
    });
  }

  addFunction(fn: FunctionNode, env: Env | undefined, depth: number): void {
    this.addNode(fn);
    if (hasDeclaredResult(fn)) this.addType(fn.type!);
    else
      for (const returned of returnedExpressions(fn)) this.addExpression(returned, env, depth + 1);
  }

  addType(type: ts.Node): void {
    const pending: ts.Node[] = [type];
    while (pending.length > 0 && this.budget > 0) {
      const root = pending.pop()!;
      if (this.visited.has(root)) continue;
      this.visited.add(root);
      walk(root, (node) => {
        this.budget--;
        if (!ts.isIdentifier(node)) return this.budget > 0;
        for (const declaration of this.declarationsOf(node)) {
          if (this.ctx.program.fileOf(declaration) === undefined) continue;
          if (!ts.isInterfaceDeclaration(declaration) && !ts.isTypeAliasDeclaration(declaration)) {
            if (!ts.isClassLike(declaration) && !ts.isEnumDeclaration(declaration)) continue;
          }
          this.addNode(declaration);
          if (!ts.isClassLike(declaration)) pending.push(declaration);
        }
        return true;
      });
    }
  }

  private addIdentifier(node: ts.Identifier, env: Env | undefined, depth: number): void {
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) return;
    if (ts.isPropertyAssignment(node.parent) && node.parent.name === node) return;
    for (const declaration of this.declarationsOf(node)) {
      if (this.ctx.program.fileOf(declaration) === undefined) continue;
      const root = rootOf(declaration);
      if (ts.isVariableDeclaration(root)) {
        this.addNode(root);
        if (root.type) this.addType(root.type);
        else if (root.initializer) this.addExpression(root.initializer, env, depth + 1);
      } else if (ts.isParameter(root)) {
        const bound = env?.lookup(root);
        if (bound) this.addExpression(bound.expr, bound.env, depth + 1);
        else if (root.type) this.addType(root.type);
      } else if (isFunctionNode(root)) this.addFunction(root, env, depth);
    }
  }

  private declarationsOf(node: ts.Identifier): readonly ts.Declaration[] {
    const { checker } = this.ctx;
    let symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol?.declarations ?? [];
  }
}

/** A return annotation that does not depend on the function's own type parameters. */
function hasDeclaredResult(fn: FunctionNode): boolean {
  if (!fn.type) return false;
  if (!fn.typeParameters?.length) return true;
  const own = new Set(fn.typeParameters.map((p) => p.name.text));
  let generic = false;
  walk(fn.type, (node) => {
    if (ts.isIdentifier(node) && own.has(node.text)) generic = true;
  });
  return !generic;
}

function rootOf(declaration: ts.Declaration): ts.Node {
  let node: ts.Node = declaration;
  while (ts.isBindingElement(node)) node = node.parent.parent;
  if (ts.isVariableDeclaration(node) && node.initializer) {
    const value = unwrap(node.initializer);
    if (isFunctionNode(value)) return value;
  }
  return node;
}
