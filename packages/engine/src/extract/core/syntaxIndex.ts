import ts from 'typescript6';
import { hasModifier, memberAccess, unwrap, walk } from './ast';
import type { ModuleResolver } from './modules';
import type { SourceUnit } from './program';

/** Default exports have no shared name, so they are indexed by the file that declares them. */
export const defaultExportKey = (file: string): string => `default:${file}`;

/**
 * One pass over the product code that buckets the nodes every extractor needs. Later steps look
 * things up by name instead of walking all files again, which keeps large repositories fast.
 */
export class SyntaxIndex {
  readonly calls: ts.CallExpression[] = [];
  readonly news: ts.NewExpression[] = [];
  /** `process.env` / `import.meta.env` style member chains start here. */
  readonly metaProperties: ts.MetaProperty[] = [];
  /** `require('./routes')(app)`: uses of a default export that never get a name. */
  readonly directRequires = new Map<string, ts.Expression[]>();
  private readonly identifiers = new Map<string, ts.Identifier[]>();
  /** String keys in `value['key']`. */
  private readonly elementKeys = new Map<string, ts.StringLiteralLike[]>();
  /** Exported name → names it is imported (or re-exported) under elsewhere. */
  private readonly renames = new Map<string, Set<string>>();

  constructor(
    units: readonly SourceUnit[],
    private readonly modules: ModuleResolver,
  ) {
    for (const unit of units) walk(unit.source, (node) => this.visit(node, unit.file));
  }

  identifiersNamed(name: string): readonly ts.Identifier[] {
    return this.identifiers.get(name) ?? [];
  }

  elementKeysNamed(name: string): readonly ts.StringLiteralLike[] {
    return this.elementKeys.get(name) ?? [];
  }

  /** Every name under which something exported as `name` may appear, including `name` itself. */
  aliasesOf(names: Iterable<string>): string[] {
    const all = new Set(names);
    for (const name of all) for (const alias of this.renames.get(name) ?? []) all.add(alias);
    return [...all];
  }

  private visit(node: ts.Node, file: string): void {
    if (ts.isIdentifier(node)) push(this.identifiers, node.text, node);
    else if (ts.isCallExpression(node)) {
      this.calls.push(node);
      const callee = unwrap(node.expression);
      if (
        ts.isCallExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === 'require'
      ) {
        const target = this.target(callee.arguments[0], file);
        if (target) push(this.directRequires, target, callee);
      }
    } else if (ts.isNewExpression(node)) this.news.push(node);
    else if (ts.isMetaProperty(node)) this.metaProperties.push(node);
    else if (ts.isElementAccessExpression(node)) {
      const key = unwrap(node.argumentExpression);
      if (ts.isStringLiteralLike(key)) push(this.elementKeys, key.text, key);
    } else this.visitNames(node, file);
  }

  private visitNames(node: ts.Node, file: string): void {
    if (ts.isImportSpecifier(node)) {
      this.renameFrom(node.parent.parent.parent.moduleSpecifier, node, file);
    } else if (ts.isExportSpecifier(node)) {
      this.renameFrom(node.parent.parent.moduleSpecifier, node, file);
    } else if (ts.isImportClause(node)) {
      const target = this.target(node.parent.moduleSpecifier, file);
      if (node.name && target) this.rename(defaultExportKey(target), node.name.text);
    } else if (ts.isExportAssignment(node)) {
      const value = unwrap(node.expression);
      if (ts.isIdentifier(value)) this.rename(value.text, defaultExportKey(file));
    } else if (ts.isBinaryExpression(node)) {
      // `module.exports = service`
      const left = memberAccess(node.left);
      const value = unwrap(node.right);
      if (left?.name === 'exports' && ts.isIdentifier(value))
        this.rename(value.text, defaultExportKey(file));
    } else if (ts.isFunctionDeclaration(node)) {
      if (node.name && hasModifier(node, ts.SyntaxKind.DefaultKeyword)) {
        this.rename(node.name.text, defaultExportKey(file));
      }
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const init = node.initializer && unwrap(node.initializer);
      if (init && ts.isCallExpression(init) && ts.isIdentifier(init.expression)) {
        const target =
          init.expression.text === 'require' ? this.target(init.arguments[0], file) : undefined;
        if (target) this.rename(defaultExportKey(target), node.name.text);
      }
    } else if (ts.isBindingElement(node) && node.propertyName && ts.isIdentifier(node.name)) {
      if (ts.isIdentifier(node.propertyName)) this.rename(node.propertyName.text, node.name.text);
    }
  }

  private renameFrom(
    specifier: ts.Expression | undefined,
    node: ts.ImportSpecifier | ts.ExportSpecifier,
    file: string,
  ): void {
    const from = (node.propertyName ?? node.name).text;
    const target = specifier ? this.target(specifier, file) : undefined;
    const source = from === 'default' ? (target ? defaultExportKey(target) : undefined) : from;
    const exported = ts.isExportSpecifier(node) && node.name.text === 'default';
    if (source) this.rename(source, exported ? defaultExportKey(file) : node.name.text);
  }

  private target(specifier: ts.Expression | undefined, file: string): string | undefined {
    if (!specifier || !ts.isStringLiteralLike(specifier)) return undefined;
    return this.modules.resolve(specifier.text, file).file;
  }

  private rename(from: string, to: string): void {
    if (from === to) return;
    const set = this.renames.get(from);
    if (set) set.add(to);
    else this.renames.set(from, new Set([to]));
  }
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
