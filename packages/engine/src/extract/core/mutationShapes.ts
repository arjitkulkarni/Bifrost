import ts from 'typescript6';
import type { Shape, ShapeProperty } from '@bifrost/shared';
import { EVERY } from './accessPaths';
import { unwrap } from './ast';
import type { Mutation } from './mutations';
import {
  assignProperty,
  isEmptyList,
  objectShape,
  spreadProperties,
  UNKNOWN,
  unionOf,
} from './shapeOps';

/** Applies changes made to an object to the shape it had when it was created. */

export interface MutationContext {
  /** The variable was created as an object literal without a type, so its fields are still open. */
  isLiteral: boolean;
  /** Entries of another kind can be added to the list that the variable was created with. */
  isOpenList: boolean;
  shapeOf: (expr: ts.Expression) => Shape | undefined;
}

export function applyMutations(
  shape: Shape | undefined,
  mutations: readonly Mutation[],
  ctx: MutationContext,
): Shape | undefined {
  const filled = new WeakSet<Shape>();
  return mutations.reduce((current, m) => apply(current, m.path, m, { ...ctx, filled }), shape);
}

interface Scope extends MutationContext {
  /** Lists that were empty before, so that further entries add to what is known of them. */
  filled: WeakSet<Shape>;
}

function apply(
  shape: Shape | undefined,
  path: readonly string[],
  mutation: Mutation,
  ctx: Scope,
): Shape | undefined {
  if (!shape) return undefined;
  if (mutation.kind === 'opaque' && path.length === 0) return UNKNOWN;
  if (shape.kind === 'union') {
    const options = (shape.options ?? []).flatMap((o) => apply(o, path, mutation, ctx) ?? []);
    return unionOf(options);
  }
  const [step, ...rest] = path;
  if (step === EVERY) {
    if (shape.kind !== 'array' || !shape.element) return shape;
    return { ...shape, element: apply(shape.element, rest, mutation, ctx) ?? UNKNOWN };
  }
  if (shape.kind === 'array' && step === undefined) {
    const isOpen = ctx.isOpenList && mutation.path.length === 0;
    return withEntry(shape, mutation, isOpen ? { ...ctx, filled: new WeakSet([shape]) } : ctx);
  }
  if (shape.kind !== 'object') return shape;
  if (step === undefined) return ofObject(shape, mutation, ctx);

  const properties = new Map(Object.entries(shape.properties ?? {}));
  const isOwn = mutation.kind === 'remove' || mutation.kind === 'set';
  if (rest.length === 0 && !mutation.keys && isOwn) {
    if (mutation.kind === 'remove') remove(properties, step, mutation.isConditional);
    else set(properties, step, mutation, ctx);
  } else {
    const property = properties.get(step);
    const inner = property && apply(property.shape, rest, mutation, ctx);
    if (property && inner) properties.set(step, { ...property, shape: inner });
  }
  return { ...shape, ...objectShape(properties) };
}

/**
 * `const out = []; rows.forEach((row) => out.push({ id: row.id }));`
 * The compiler gives up on such a list as soon as a callback or a helper fills it.
 */
function withEntry(list: Shape, mutation: Mutation, ctx: Scope): Shape {
  const isEntry = mutation.kind === 'add' || (mutation.kind === 'set' && mutation.keys);
  if (!isEntry || !mutation.value || !(isEmptyList(list) || ctx.filled.has(list))) return list;
  let entry: Shape | undefined;
  if (ts.isSpreadElement(mutation.value)) {
    const added = ctx.shapeOf(mutation.value.expression);
    entry = added?.kind === 'array' ? added.element : undefined;
  } else entry = ctx.shapeOf(mutation.value);
  const element = unionOf([...(list.element ? [list.element] : []), entry ?? UNKNOWN]);
  const next: Shape = { kind: 'array', element: element ?? UNKNOWN };
  ctx.filled.add(next);
  return next;
}

/** `Object.assign(body, more)`, `delete body[key]`, `body[key] = value` */
function ofObject(shape: Shape, mutation: Mutation, ctx: MutationContext): Shape {
  const properties = new Map(Object.entries(shape.properties ?? {}));
  if (mutation.kind === 'merge') {
    const added = spreadProperties(mutation.value && ctx.shapeOf(mutation.value));
    // A declared type still holds when something unknown is merged in; a bare literal says nothing.
    if (!added) return ctx.isLiteral ? UNKNOWN : shape;
    for (const [name, next] of added)
      assignProperty(properties, name, {
        ...next,
        optional: next.optional || mutation.isConditional,
      });
    return { ...shape, ...objectShape(properties) };
  }
  if (!mutation.keys || mutation.keys.length === 0)
    return mutation.kind === 'remove' || ctx.isLiteral ? UNKNOWN : shape;
  for (const name of mutation.keys) {
    if (mutation.kind === 'remove') remove(properties, name, mutation.isConditional);
    else set(properties, name, { ...mutation, isConditional: true }, ctx);
  }
  return { ...shape, ...objectShape(properties) };
}

function remove(properties: Map<string, ShapeProperty>, name: string, isConditional: boolean) {
  const property = properties.get(name);
  if (!property) return;
  if (isConditional) properties.set(name, { ...property, optional: true });
  else properties.delete(name);
}

function set(
  properties: Map<string, ShapeProperty>,
  name: string,
  mutation: Mutation,
  ctx: MutationContext,
) {
  // An assignment to a declared field keeps its type; only new fields change the contract.
  if (properties.has(name) && !ctx.isLiteral) return;
  const written = mutation.value && ctx.shapeOf(mutation.value);
  if (!mutation.value || !written) return;
  const shape = asAssigned(mutation.value, written);
  assignProperty(properties, name, { shape, optional: mutation.isConditional });
}

/** `body.state = 'new'` promises a text, as `{ state: 'new' }` does; a constant type says more. */
export const asAssigned = (value: ts.Expression, shape: Shape): Shape =>
  isLiteralText(value) ? widened(shape) : shape;

function isLiteralText(value: ts.Expression): boolean {
  const node = unwrap(value);
  if (ts.isConditionalExpression(node))
    return isLiteralText(node.whenTrue) && isLiteralText(node.whenFalse);
  return (
    ts.isLiteralExpression(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword
  );
}

function widened(shape: Shape): Shape {
  if (shape.kind === 'union') return unionOf((shape.options ?? []).map(widened)) ?? shape;
  if (shape.kind !== 'literal') return shape;
  const kind = typeof shape.literal;
  return kind === 'string' || kind === 'number' || kind === 'boolean' ? { kind } : shape;
}
