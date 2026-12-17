import ts from 'typescript6';
import { memberAccess, propertyNameText, unwrap } from '../core/ast';
import type { ValueResolver } from '../core/values';

/**
 * Fields that a zod schema insists on. `UserSchema.parse(body)` throws when one of them is missing,
 * so the schema needs the field even if no other code reads it.
 */

export interface SchemaField {
  path: string[];
  nameNode: ts.Node;
}

const OBJECT = /^(?:object|strictObject|looseObject)$/;
/** With one of these the value may be absent. */
const OPTIONAL = /^(?:optional|exactOptional|nullish|default|prefault|catch)$/;
/** The rest of the chain no longer describes the object that is parsed. */
const OPAQUE =
  /^(?:partial|deepPartial|union|discriminatedUnion|or|intersection|record|map|lazy|preprocess|pipe|codec|custom|any|unknown|literal|keyof)$/;
const MAX_DEPTH = 12;
const MAX_FIELDS = 500;

export function requiredFields(values: ValueResolver, schema: ts.Expression): SchemaField[] {
  const out: SchemaField[] = [];
  collect(values, schema, [], out, 0);
  return out.slice(0, MAX_FIELDS);
}

function collect(
  values: ValueResolver,
  expr: ts.Expression,
  path: readonly string[],
  out: SchemaField[],
  depth: number,
): void {
  if (depth > MAX_DEPTH || out.length > MAX_FIELDS) return;
  const visit = (e: ts.Expression, at = path) => collect(values, e, at, out, depth + 1);
  const node = unwrap(expr);
  if (!ts.isCallExpression(node)) {
    for (const { node: origin } of values.resolve(node))
      if (origin !== node && ts.isCallExpression(origin)) visit(origin);
    return;
  }
  const access = memberAccess(unwrap(node.expression));
  if (!access || OPAQUE.test(access.name)) return;
  const [argument] = node.arguments;
  const isBuilder = isZod(values, access.target);
  if (isBuilder) {
    if (OBJECT.test(access.name) && argument) literalFields(values, argument, visit, path, out);
    else if (access.name === 'array' && argument) visit(argument);
    return;
  }
  // `Base.extend({ … })`, `Base.omit({ … })`, `z.string().email()`: continue with what they refine.
  const from = out.length;
  visit(access.target);
  if ((access.name === 'extend' || access.name === 'safeExtend') && argument)
    literalFields(values, argument, visit, path, out);
  else if (access.name === 'merge' && argument) visit(argument);
  else if (access.name === 'pick' || access.name === 'omit') {
    const names = argument ? keysOf(argument) : undefined;
    const isKept = (field: SchemaField) =>
      names !== undefined && names.includes(field.path[path.length]!) === (access.name === 'pick');
    out.splice(from, out.length, ...out.slice(from).filter(isKept));
  }
}

function literalFields(
  values: ValueResolver,
  argument: ts.Expression,
  visit: (e: ts.Expression, at: readonly string[]) => void,
  path: readonly string[],
  out: SchemaField[],
): void {
  for (const { node } of values.resolve(argument)) {
    if (!ts.isObjectLiteralExpression(node)) continue;
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property))
        continue;
      const name = propertyNameText(property.name);
      const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
      if (name === undefined || isOptional(values, value, 0)) continue;
      out.push({ path: [...path, name], nameNode: property.name });
      visit(value, [...path, name]);
    }
  }
}

/** Also true when the field schema comes from somewhere that cannot be read. */
function isOptional(values: ValueResolver, expr: ts.Expression, depth: number): boolean {
  if (depth > MAX_DEPTH) return true;
  const node = unwrap(expr);
  if (!ts.isCallExpression(node)) {
    const origins = values.resolve(node).filter((v) => v.node !== node);
    return origins.every(
      (v) => !ts.isCallExpression(v.node) || isOptional(values, v.node, depth + 1),
    );
  }
  const access = memberAccess(unwrap(node.expression));
  if (!access || OPTIONAL.test(access.name)) return true;
  if (isZod(values, access.target))
    return /^(?:any|unknown|undefined|void|lazy|union|preprocess)$/.test(access.name);
  return isOptional(values, access.target, depth + 1);
}

const isZod = (values: ValueResolver, expr: ts.Expression): boolean =>
  /^zod(?:\/|$)/.test(values.externalOf(expr)?.module ?? '');

const keysOf = (argument: ts.Expression): string[] | undefined => {
  const node = unwrap(argument);
  return ts.isObjectLiteralExpression(node)
    ? node.properties.flatMap((p) => (p.name && propertyNameText(p.name)) ?? [])
    : undefined;
};
