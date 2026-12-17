import ts from 'typescript6';
import type { EnvRef } from '../types';
import { isWriteTarget, memberAccess, propertyNameText, unwrap } from './core/ast';
import type { ExtractContext } from './core/context';
import { compareLocations, compareText } from './core/order';
import { envMember, envObject } from './core/templates';

/**
 * Environment variables that product code reads: `process.env.X`, `process.env['X']`,
 * destructuring, aliases of the env object, and schemas that parse it (`z.object({ X: … })
 * .parse(process.env)`). Only names are recorded; values never appear anywhere.
 */

const KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** `schema.parse(process.env)`, `cleanEnv(process.env, { … })`, `createEnv({ runtimeEnv: process.env })` */
const PARSERS = /^(?:parse|safeParse|parseAsync|validateSync|validate|cleanEnv|attempt)$/;

type EnvKind = EnvRef['kind'];

export function extractEnvRefs(ctx: ExtractContext): EnvRef[] {
  const out = new Map<string, EnvRef>();
  const add = (key: string, kind: EnvKind, node: ts.Node): void => {
    const file = ctx.program.fileOf(node);
    if (file === undefined || !KEY.test(key)) return;
    const location = ctx.program.locate(node);
    const componentKey = ctx.componentOf(file);
    out.set(`${kind}|${key}|${file}|${location.line}|${location.column}`, {
      key,
      repoKey: ctx.repoKey,
      ...(componentKey ? { componentKey } : {}),
      file,
      location,
      kind,
    });
  };

  const objects: ts.Expression[] = [];
  for (const id of ctx.index.identifiersNamed('env'))
    if (ts.isPropertyAccessExpression(id.parent)) objects.push(id.parent);
  for (const key of ctx.index.elementKeysNamed('env')) {
    if (ts.isElementAccessExpression(key.parent)) objects.push(key.parent);
  }
  for (const object of objects) {
    const kind = envObject(object);
    if (kind) collectUses(ctx, object, kind, add, 0);
  }
  return [...out.values()].sort(
    (a, b) =>
      compareLocations(a.location, b.location) ||
      compareText(a.key, b.key) ||
      compareText(a.kind, b.kind),
  );
}

/** Everything read from an expression that is the environment object. */
function collectUses(
  ctx: ExtractContext,
  object: ts.Expression,
  kind: EnvKind,
  add: (key: string, kind: EnvKind, node: ts.Node) => void,
  depth: number,
): void {
  let node: ts.Expression = object;
  while (unwrap(node.parent as ts.Expression) !== node.parent) node = node.parent as ts.Expression;
  const parent = node.parent;
  const access = memberAccess(parent);
  if (access && access.target === node) {
    if (!isWriteTarget(parent))
      add(access.name, kind, envMember(parent) ? parent : access.nameNode);
    return;
  }
  if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
    if (ts.isObjectBindingPattern(parent.name)) {
      for (const element of parent.name.elements) {
        const name = element.dotDotDotToken
          ? undefined
          : propertyNameText(element.propertyName ?? element.name);
        if (name) add(name, kind, element);
      }
      return;
    }
    const symbol = ts.isIdentifier(parent.name)
      ? ctx.checker.getSymbolAtLocation(parent.name)
      : undefined;
    if (!symbol || depth > 2) return;
    for (const use of ctx.references.ofSymbol(symbol, (parent.name as ts.Identifier).text)) {
      collectUses(ctx, use, kind, add, depth + 1);
    }
    return;
  }
  if (ts.isCallExpression(parent) && parent.arguments.includes(node))
    collectSchemaKeys(ctx, parent, kind, add);
}

function collectSchemaKeys(
  ctx: ExtractContext,
  call: ts.CallExpression,
  kind: EnvKind,
  add: (key: string, kind: EnvKind, node: ts.Node) => void,
): void {
  const callee = unwrap(call.expression);
  const access = memberAccess(callee);
  const name = access?.name ?? (ts.isIdentifier(callee) ? callee.text : '');
  if (!PARSERS.test(name)) return;
  const schemas = name === 'cleanEnv' ? call.arguments.slice(1) : access ? [access.target] : [];
  for (const schema of schemas) {
    for (const value of ctx.values.resolve(schema)) {
      const literal = schemaObject(value.node, 0);
      for (const property of literal?.properties ?? []) {
        const key = ts.isSpreadAssignment(property) ? undefined : propertyNameText(property.name);
        if (key !== undefined) add(key, kind, property);
      }
    }
  }
}

/** The `{ … }` inside `z.object({ … }).strict().refine(…)`. */
function schemaObject(node: ts.Node, depth: number): ts.ObjectLiteralExpression | undefined {
  if (ts.isObjectLiteralExpression(node)) return node;
  if (!ts.isCallExpression(node) || depth > 12) return undefined;
  const access = memberAccess(unwrap(node.expression));
  if (!access) return undefined;
  const first = node.arguments[0] && unwrap(node.arguments[0]);
  if (
    /^(?:object|strictObject|looseObject)$/.test(access.name) &&
    first &&
    ts.isObjectLiteralExpression(first)
  )
    return first;
  return schemaObject(unwrap(access.target), depth + 1);
}
