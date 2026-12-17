import ts from 'typescript6';
import type { Shape, ShapeProperty, SourceLocation } from '@bifrost/shared';
import { memberAccess, propertyNameText, unwrap } from './ast';
import type { Mutation } from './mutations';
import {
  assignProperty,
  objectShape,
  spreadProperties,
  UNKNOWN,
  unionOf,
  unknownCount,
} from './shapeOps';

/** Object literals, and the small questions about syntax that reading a value raises. */

export interface LiteralReader {
  typeOf(node: ts.Expression): ts.Type;
  ofSymbol(symbol: ts.Symbol, onFile: (file: string) => void): Shape | undefined;
  /** Is the value, or something in it, changed after it was created? */
  isChanged(value: ts.Node): boolean;
  next(value: ts.Expression): Shape | undefined;
  locate(node: ts.Node): SourceLocation;
  onFile: ((file: string) => void) | undefined;
}

/** `{ ...user, role: 'admin', secret: undefined }` */
export function objectLiteralShape(node: ts.ObjectLiteralExpression, reader: LiteralReader): Shape {
  const { next, onFile } = reader;
  const properties = new Map<string, ShapeProperty>();
  const type = reader.typeOf(node);
  for (const property of node.properties) {
    if (ts.isSpreadAssignment(property)) {
      const spread = spreadProperties(next(property.expression));
      if (!spread) return UNKNOWN;
      for (const [name, value] of spread) assignProperty(properties, name, value);
      continue;
    }
    if (ts.isMethodDeclaration(property) || ts.isSetAccessor(property)) continue;
    const name = propertyNameText(property.name);
    if (name === undefined) return UNKNOWN; // computed key: the field list would be incomplete
    // The literal's own type widens `success: true` to boolean, as it does for any other reader.
    const symbol = type.getProperty(name);
    const files: string[] = [];
    let shape = symbol ? reader.ofSymbol(symbol, (f) => files.push(f)) : UNKNOWN;
    const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
    if (unknownCount(shape) === 0 && !reader.isChanged(value)) {
      if (onFile) files.forEach(onFile);
    } else if (ts.isPropertyAssignment(property)) shape = next(property.initializer);
    else if (ts.isShorthandPropertyAssignment(property)) shape = next(property.name);
    // `{ ...user, secret: undefined }` takes the field out of what was spread.
    if (!shape) properties.delete(name);
    else
      properties.set(name, {
        shape,
        optional: false,
        location: reader.locate(property),
      });
  }
  return objectShape(properties);
}

/** The object or list a variable was created with, unless a type was declared for it. */
export function literalOf(symbol: ts.Symbol | undefined): ts.Expression | undefined {
  const declaration = symbol?.valueDeclaration;
  if (!declaration || !ts.isVariableDeclaration(declaration) || declaration.type) return undefined;
  return declaration.initializer && unwrap(declaration.initializer);
}

export const addsEntry = (m: Mutation): boolean =>
  m.path.length === 0 && (m.kind === 'add' || (m.kind === 'set' && m.keys !== undefined));

/** There the compiler does not complain when a list gets an entry of another type. */
export const isJavaScript = (node: ts.Node): boolean =>
  /\.[cm]?jsx?$/.test(node.getSourceFile().fileName);

/** Union of alternatives; members without a JSON form (undefined) do not contribute. */
export const join = (shapes: ReadonlyArray<Shape | undefined>): Shape | undefined =>
  unionOf(shapes.filter((s): s is Shape => s !== undefined));

/** Parentheses, `!`, `satisfies` and `as const` do not change what is known about a value. */
export function stripNeutral(expr: ts.Expression): ts.Expression {
  let node = expr;
  for (;;) {
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node)
    ) {
      node = node.expression;
    } else if (
      ts.isAsExpression(node) &&
      ts.isTypeReferenceNode(node.type) &&
      node.type.getText() === 'const'
    ) {
      node = node.expression;
    } else return node;
  }
}

/** The argument of `Promise.all(...)`. */
export function promiseAllMembers(call: ts.CallExpression): ts.Expression | undefined {
  const access = memberAccess(unwrap(call.expression));
  if (access?.name !== 'all' || !ts.isIdentifier(access.target) || access.target.text !== 'Promise')
    return undefined;
  return call.arguments[0] ? unwrap(call.arguments[0]) : undefined;
}
