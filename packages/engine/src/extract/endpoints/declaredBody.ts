import ts from 'typescript6';
import type { FunctionNode } from '../core/ast';
import type { ExtractContext } from '../core/context';

/**
 * The response body type a handler is annotated with. Express puts it in different type
 * arguments depending on where the annotation is: `Response<Body>`, `Request<Params, Body>` or
 * `RequestHandler<Params, Body>`.
 */

const POSITIONS = new Map([
  ['Response', 0],
  ['Request', 1],
  ['RequestHandler', 1],
]);

export function declaredBody(ctx: ExtractContext, fn: FunctionNode): ts.TypeNode | undefined {
  const owner = fn.parent as ts.Node | undefined;
  const annotations = [
    fn.parameters[1]?.type,
    fn.parameters[0]?.type,
    owner && (ts.isVariableDeclaration(owner) || ts.isPropertyDeclaration(owner))
      ? owner.type
      : undefined,
  ];
  for (const annotation of annotations) {
    if (!annotation || !ts.isTypeReferenceNode(annotation)) continue;
    const name = annotation.typeName;
    const last = ts.isIdentifier(name) ? name : name.right;
    const position = POSITIONS.get(importedName(ctx, last));
    const body = position === undefined ? undefined : annotation.typeArguments?.[position];
    if (
      body &&
      body.kind !== ts.SyntaxKind.AnyKeyword &&
      body.kind !== ts.SyntaxKind.UnknownKeyword
    )
      return body;
  }
  return undefined;
}

/** A type of the same name declared in the repository has its own meaning, so it does not count. */
function importedName(ctx: ExtractContext, name: ts.Identifier): string {
  const symbol = ctx.checker.getSymbolAtLocation(name);
  const declaration = symbol?.declarations?.[0];
  if (!declaration) return name.text;
  if (!ts.isImportSpecifier(declaration)) return '';
  const target = ctx.checker.getAliasedSymbol(symbol!);
  if (target.declarations?.length) return '';
  return (declaration.propertyName ?? declaration.name).text;
}
