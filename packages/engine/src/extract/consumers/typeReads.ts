import ts from 'typescript6';
import { isWriteTarget } from '../core/ast';
import type { ExtractContext } from '../core/context';
import type { TracedRead, TypeRoot } from './flowState';

/**
 * Finds reads by type identity.
 *
 * When a request is declared to return `User`, every `user.name` in the repository whose `name`
 * resolves to that interface's property is a read of the response, however the value travelled
 * there (a store, a context, a prop drilled through packages). The compiler resolves each access,
 * so a different interface that also has a `name` never matches.
 */

const MAX_DEPTH = 8;
const MAX_PROPERTIES = 1500;

export class TypeReadIndex {
  /** Property declaration → places that read it. Shared by all consumers of a repository. */
  private readonly byDeclaration = new Map<
    ts.Declaration,
    Array<{ node: ts.Node; file: string }>
  >();
  private readonly indexedNames = new Set<string>();

  constructor(private readonly ctx: ExtractContext) {}

  readsOf(roots: readonly TypeRoot[], isIncluded: (file: string) => boolean): TracedRead[] {
    const declarations = new Map<ts.Declaration, string[][]>();
    for (const root of roots) this.collect(root.type, root.path, [], declarations);
    const out: TracedRead[] = [];
    for (const [declaration, paths] of declarations) {
      const name = nameOf(declaration);
      if (name === undefined) continue;
      this.indexName(name);
      for (const { node, file } of this.byDeclaration.get(declaration) ?? []) {
        if (!isIncluded(file)) continue;
        const location = this.ctx.program.locate(node);
        for (const path of paths) out.push({ path, location, at: node });
      }
    }
    return out;
  }

  /** Every property below a type, with its path from the response root. */
  private collect(
    type: ts.Type,
    path: readonly string[],
    ancestors: readonly ts.Type[],
    out: Map<ts.Declaration, string[][]>,
  ): void {
    if (ancestors.length > MAX_DEPTH || ancestors.includes(type) || out.size > MAX_PROPERTIES)
      return;
    const { checker, program } = this.ctx;
    const trail = [...ancestors, type];
    if (type.isUnion()) {
      for (const member of type.types) this.collect(member, path, trail, out);
      return;
    }
    if (checker.isArrayType(type) || checker.isTupleType(type)) {
      for (const member of checker.getTypeArguments(type as ts.TypeReference))
        this.collect(member, path, trail, out);
      return;
    }
    if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return;
    for (const property of checker.getPropertiesOfType(type)) {
      const declared = (property.declarations ?? []).filter(
        (d) => program.fileOf(d) !== undefined && isField(d),
      );
      if (declared.length === 0) continue;
      const next = [...path, property.name];
      for (const declaration of declared) {
        const paths = out.get(declaration);
        if (!paths) out.set(declaration, [next]);
        else if (!paths.some((p) => p.join('\u0000') === next.join('\u0000'))) paths.push(next);
      }
      this.collect(checker.getTypeOfSymbol(property), next, trail, out);
    }
  }

  /** Resolve all accesses of one property name, once per repository. */
  private indexName(name: string): void {
    if (this.indexedNames.has(name)) return;
    this.indexedNames.add(name);
    const { index, checker } = this.ctx;
    for (const id of index.identifiersNamed(name)) {
      const parent = id.parent;
      if (ts.isPropertyAccessExpression(parent) && parent.name === id) {
        if (!isWriteTarget(parent)) this.add(checker.getSymbolAtLocation(id), id);
      } else if (ts.isBindingElement(parent)) {
        const isKey = parent.propertyName ? parent.propertyName === id : parent.name === id;
        if (isKey && !parent.dotDotDotToken && ts.isObjectBindingPattern(parent.parent)) {
          this.add(checker.getTypeAtLocation(parent.parent).getProperty(name), id);
        }
      }
    }
    for (const key of index.elementKeysNamed(name)) {
      const access = key.parent;
      if (ts.isElementAccessExpression(access) && !isWriteTarget(access))
        this.add(checker.getSymbolAtLocation(key), key);
    }
  }

  private add(symbol: ts.Symbol | undefined, node: ts.Node): void {
    const file = this.ctx.program.fileOf(node);
    if (!symbol || file === undefined) return;
    for (const declaration of symbol.declarations ?? []) {
      const list = this.byDeclaration.get(declaration);
      if (list) list.push({ node, file });
      else this.byDeclaration.set(declaration, [{ node, file }]);
    }
  }
}

/** Fields of declared types. Object literals are values the repository built, not the response. */
const isField = (node: ts.Declaration): boolean =>
  ts.isPropertySignature(node) || ts.isPropertyDeclaration(node) || ts.isParameter(node);

const nameOf = (node: ts.Declaration): string | undefined => {
  const { name } = node as ts.NamedDeclaration;
  return name &&
    (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name))
    ? name.text
    : undefined;
};
