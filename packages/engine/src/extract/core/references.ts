import ts from 'typescript6';
import {
  enclosingFunction,
  hasModifier,
  isFunctionNode,
  memberAccess,
  propertyNameText,
  unwrap,
  type FunctionNode,
} from './ast';
import type { AnalysisProgram } from './program';
import { defaultExportKey, type SyntaxIndex } from './syntaxIndex';
import type { ValueResolver } from './values';

/**
 * Finds where a function or variable is used. Candidates come from the name index and are then
 * confirmed through symbols, so a same-named function elsewhere is never mistaken for a use.
 */

/** Calls that return (a version of) the function they are given, so its callers go through them. */
const TRANSPARENT_WRAPPERS =
  /^(?:useCallback|useEvent|useEffectEvent|cache|unstable_cache|memo|memoize|once|debounce|throttle|forwardRef|observer|bind)$/;
const MAX_REFERENCES = 2000;

/** There may be more uses than these: whoever follows them has to say that something is missing. */
export const isCutShort = (uses: readonly ts.Expression[]): boolean =>
  uses.length >= MAX_REFERENCES;

/** Is a function found again through the result of a call with this name? */
export const returnsItsFunction = (callee: string): boolean => TRANSPARENT_WRAPPERS.test(callee);

export class References {
  private readonly functionCache = new Map<FunctionNode, ts.Expression[]>();
  private readonly symbolCache = new Map<ts.Symbol, ts.Identifier[]>();

  constructor(
    private readonly program: AnalysisProgram,
    private readonly index: SyntaxIndex,
    private readonly values: ValueResolver,
  ) {}

  /** Expressions that evaluate to `fn`, as callee or as a value, in stable source order. */
  ofFunction(fn: FunctionNode): ts.Expression[] {
    const cached = this.functionCache.get(fn);
    if (cached) return cached;
    const out: ts.Expression[] = [];
    this.functionCache.set(fn, out);
    const file = this.program.fileOf(fn) ?? '';
    const { names, identities } = namesOf(fn, file);
    for (const expr of this.index.directRequires.get(file) ?? []) {
      if (this.values.resolve(expr).some((v) => identities.has(v.node))) out.push(expr);
    }
    for (const name of this.index.aliasesOf(names)) {
      for (const id of this.index.identifiersNamed(name)) {
        const expr = referenceExpression(id);
        if (!expr || out.length >= MAX_REFERENCES) continue;
        if (this.values.resolve(expr).some((v) => identities.has(v.node))) out.push(expr);
      }
    }
    return out;
  }

  /** Reads of a local variable, parameter or binding element, across files when it is exported. */
  ofSymbol(symbol: ts.Symbol, name: string): ts.Identifier[] {
    const cached = this.symbolCache.get(symbol);
    if (cached) return cached;
    const declaration = symbol.declarations?.[0];
    const source = declaration?.getSourceFile();
    const found: ts.Identifier[] = [];
    for (const id of this.index.identifiersNamed(name)) {
      if (id.getSourceFile() !== source || found.length >= MAX_REFERENCES) continue;
      if (isDeclarationName(id)) continue;
      if (this.valueSymbol(id) === symbol) found.push(id);
    }
    this.symbolCache.set(symbol, found);
    return found;
  }

  /**
   * Every use of the variable that this name declares or denotes. An exported module-level
   * variable is also found where other files import it.
   */
  ofName(name: ts.Identifier): ts.Expression[] {
    const symbol = this.valueSymbol(name);
    if (!symbol) return [];
    const own = this.ofSymbol(symbol, name.text);
    const declaration = symbol.declarations?.[0];
    if (!declaration || !this.isExported(symbol, declaration)) return own;
    const source = declaration.getSourceFile();
    const out: ts.Expression[] = [...own];
    for (const alias of this.index.aliasesOf([name.text])) {
      for (const id of this.index.identifiersNamed(alias)) {
        if (id.getSourceFile() === source || out.length >= MAX_REFERENCES) continue;
        const expr = referenceExpression(id);
        if (expr && this.target(id) === symbol) out.push(expr);
      }
    }
    return out;
  }

  /** Can other files, also of other repositories, import the variable? */
  isOffered(name: ts.Identifier): boolean {
    const symbol = this.valueSymbol(name);
    const declaration = symbol?.declarations?.[0];
    return !!symbol && !!declaration && this.isExported(symbol, declaration);
  }

  /**
   * The expressions that stand for a field read at this name: the access itself, or every use of
   * the variable it is bound to by destructuring.
   */
  usesOfRead(at: ts.Node): ts.Node[] {
    const parent = at.parent;
    if (!ts.isBindingElement(parent)) return [parent];
    return ts.isIdentifier(parent.name) ? this.ofName(parent.name) : [parent];
  }

  private isExported(symbol: ts.Symbol, declaration: ts.Declaration): boolean {
    if (enclosingFunction(declaration)) return false;
    const module = this.program.moduleOf(declaration.getSourceFile());
    if (!module) return false;
    return this.program.checker
      .getExportsOfModule(module)
      .some((e) => e === symbol || this.aliased(e) === symbol);
  }

  private target(id: ts.Identifier): ts.Symbol | undefined {
    const symbol = this.valueSymbol(id);
    return symbol && this.aliased(symbol);
  }

  private aliased(symbol: ts.Symbol): ts.Symbol {
    return symbol.flags & ts.SymbolFlags.Alias
      ? this.program.checker.getAliasedSymbol(symbol)
      : symbol;
  }

  /** The variable an identifier denotes; `{ user }` denotes the variable, not the new property. */
  valueSymbol(id: ts.Identifier): ts.Symbol | undefined {
    return ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id
      ? this.program.checker.getShorthandAssignmentValueSymbol(id.parent)
      : this.program.checker.getSymbolAtLocation(id);
  }
}

/** Names a function can be referred to by, and the nodes that stand for it. */
function namesOf(fn: FunctionNode, file: string): { names: string[]; identities: Set<ts.Node> } {
  const names: string[] = [];
  const identities = new Set<ts.Node>([fn]);
  const own = fn.name ? propertyNameText(fn.name as ts.PropertyName) : undefined;
  if (own) names.push(own);
  let node: ts.Node = fn;
  let parent = fn.parent as ts.Node | undefined;
  while (parent) {
    if (
      ts.isCallExpression(parent) &&
      parent.arguments.some((a) => unwrap(a) === unwrap(node as ts.Expression))
    ) {
      const callee = unwrap(parent.expression);
      const name = ts.isIdentifier(callee) ? callee.text : memberAccess(callee)?.name;
      if (!name || !TRANSPARENT_WRAPPERS.test(name)) break;
      identities.add(parent);
    } else if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
      names.push(parent.name.text);
      break;
    } else if (ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) {
      const name = propertyNameText(parent.name);
      if (name !== undefined) names.push(name);
      break;
    } else if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const name = memberAccess(parent.left)?.name;
      if (name !== undefined) names.push(name === 'exports' ? defaultExportKey(file) : name);
      break;
    } else if (ts.isExportAssignment(parent)) {
      names.push(defaultExportKey(file));
      break;
    } else if (
      // `options.fetch ?? ((...args) => fetch(...args))`: the variable may hold the function.
      !ts.isBinaryExpression(parent) &&
      !ts.isConditionalExpression(parent) &&
      !ts.isParenthesizedExpression(parent) &&
      !ts.isAsExpression(parent) &&
      !ts.isSatisfiesExpression(parent)
    ) {
      break;
    }
    node = parent;
    parent = parent.parent as ts.Node | undefined;
  }
  if (hasModifier(fn, ts.SyntaxKind.DefaultKeyword)) names.push(defaultExportKey(file));
  return { names, identities };
}

/** The expression an identifier occurrence stands for, or undefined for declarations and types. */
function referenceExpression(id: ts.Identifier): ts.Expression | undefined {
  const parent = id.parent;
  if (isDeclarationName(id)) return undefined;
  if (ts.isPropertyAccessExpression(parent) && parent.name === id) return parent;
  if (ts.isTypeNode(parent) || ts.isQualifiedName(parent)) return undefined;
  if (ts.isJsxClosingElement(parent) || ts.isJsxAttribute(parent)) return undefined;
  return id;
}

function isDeclarationName(id: ts.Identifier): boolean {
  const parent = id.parent as ts.Node & { name?: ts.Node; propertyName?: ts.Node };
  if (ts.isShorthandPropertyAssignment(parent)) return false;
  if (ts.isPropertyAccessExpression(parent)) return false;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent))
    return true;
  if (ts.isNamespaceImport(parent)) return true;
  if (ts.isBindingElement(parent)) return parent.name === id || parent.propertyName === id;
  return (
    parent.name === id &&
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      isFunctionNode(parent) ||
      ts.isClassLike(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isTypeElement(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isTypeParameterDeclaration(parent) ||
      ts.isImportEqualsDeclaration(parent) ||
      ts.isModuleDeclaration(parent))
  );
}
