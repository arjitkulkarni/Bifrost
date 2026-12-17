import type { Shape, ShapeProperty } from '@bifrost/shared';
import { compareText, sourceRecord } from './order';

/** Pure operations on shapes: identity, unions and spreads. */

export const UNKNOWN: Shape = Object.freeze({ kind: 'unknown' }) as Shape;

/** `[]`: a list that says nothing about its entries. Anything that fills it elsewhere says more. */
export const EMPTY_LIST: Shape = Object.freeze({ kind: 'array' }) as Shape;

export const isEmptyList = (shape: Shape | undefined): boolean =>
  shape?.kind === 'array' && shape.element === undefined;

/** More options than this are summarised, so a generated enum cannot flood reports. */
const MAX_OPTIONS = 64;

/** Structural identity. Type names and locations describe a shape; they are not part of it. */
export function shapeKey(shape: Shape): string {
  switch (shape.kind) {
    case 'object':
      return `{${Object.keys(shape.properties ?? {})
        .sort(compareText)
        .map((k) => {
          const p = shape.properties![k]!;
          return `${JSON.stringify(k)}${p.optional ? '?' : ''}:${shapeKey(p.shape)}`;
        })
        .join(',')}}`;
    case 'array':
      return shape.element ? `[${shapeKey(shape.element)}]` : '[]';
    case 'union':
      return `(${(shape.options ?? []).map(shapeKey).sort(compareText).join('|')})`;
    case 'literal':
      return JSON.stringify(shape.literal);
    default:
      return shape.kind;
  }
}

/**
 * Union in a canonical order. The compiler orders unions by when it first saw each member, which
 * may differ between two versions of a repository; sorting keeps equal contracts equal.
 * One unknown member makes the whole value unknown: nothing about it can be relied on.
 */
export function unionOf(members: readonly Shape[]): Shape | undefined {
  const options = new Map<string, Shape>();
  const queue = [...members];
  for (const member of queue) {
    if (member.kind === 'unknown') return UNKNOWN;
    if (member.kind === 'union') queue.push(...(member.options ?? []));
    else {
      const key = shapeKey(member);
      const existing = options.get(key);
      if (!existing || (!existing.typeName && member.typeName)) options.set(key, member);
    }
  }
  if (options.has('true') && options.has('false')) {
    options.delete('true');
    options.delete('false');
    options.set('boolean', { kind: 'boolean' });
  }
  for (const [key, option] of options) {
    if (option.kind === 'literal' && options.has(typeof option.literal)) options.delete(key);
  }
  // `query ? await find(query) : []` is a list of what was found.
  if ([...options.values()].some((o) => o.kind === 'array' && o.element)) options.delete('[]');
  let list = [...options.entries()].sort(
    ([a, x], [b, y]) => Number(x.kind === 'null') - Number(y.kind === 'null') || compareText(a, b),
  );
  if (list.length > MAX_OPTIONS) {
    const kinds = new Set(list.map(([, o]) => (o.kind === 'literal' ? typeof o.literal : o.kind)));
    const only = [...kinds];
    if (!only.every((k) => k === 'string' || k === 'number' || k === 'boolean')) return UNKNOWN;
    list = only.sort(compareText).map((k) => [k, { kind: k as 'string' }]);
  }
  if (list.length === 0) return undefined;
  if (list.length === 1) return list[0]![1];
  return { kind: 'union', options: list.map(([, o]) => o) };
}

/** Wrap a shape in `depth` arrays. */
export function arrayOf(shape: Shape, depth: number): Shape {
  let out = shape;
  for (let i = 0; i < depth; i++) out = { kind: 'array', element: out };
  return out;
}

/** Number of unknown parts, used to prefer the more informative of two descriptions. */
export function unknownCount(shape: Shape | undefined): number {
  if (!shape) return 0;
  switch (shape.kind) {
    case 'unknown':
      return 1;
    case 'object':
      return Object.values(shape.properties ?? {}).reduce((n, p) => n + unknownCount(p.shape), 0);
    case 'array':
      return unknownCount(shape.element ?? UNKNOWN);
    case 'union':
      return (shape.options ?? []).reduce((n, o) => n + unknownCount(o), 0);
    default:
      return 0;
  }
}

/**
 * Does `a` say more than `b` about the same value? The gap nearest to the top decides: a list of
 * objects with unknown fields says more than an unknown value, although it has more gaps.
 */
export function isBetter(a: Shape | undefined, b: Shape | undefined): boolean {
  const [depthA, depthB] = [gapDepth(a), gapDepth(b)];
  return depthA === depthB ? unknownCount(a) < unknownCount(b) : depthA > depthB;
}

/** Levels of fields and lists above the first unknown part. */
function gapDepth(shape: Shape | undefined): number {
  const below = (inner: Shape[]) => inner.reduce((n, s) => Math.min(n, gapDepth(s)), Infinity);
  switch (shape?.kind) {
    case 'unknown':
      return 0;
    case 'array':
      return 1 + gapDepth(shape.element ?? UNKNOWN);
    case 'object':
      return 1 + below(Object.values(shape.properties ?? {}).map((p) => p.shape));
    case 'union':
      return below(shape.options ?? []);
    default:
      return Infinity;
  }
}

/**
 * What two descriptions of the same value say together, the type and the syntax: each fills the
 * gaps of the other as long as they agree on the rest.
 */
export function combine(a: Shape, b: Shape): Shape {
  if (a.kind === 'unknown' || isEmptyList(a)) return b.kind === 'unknown' ? a : b;
  if (b.kind === 'unknown' || isEmptyList(b)) return a;
  if (a.kind === 'array' && b.kind === 'array')
    return { ...a, element: combine(a.element!, b.element!) };
  if (a.kind === 'object' && b.kind === 'object') {
    const [fieldsA, fieldsB] = [a.properties ?? {}, b.properties ?? {}];
    const names = Object.keys(fieldsA);
    const isSame =
      names.length === Object.keys(fieldsB).length && names.every((n) => Object.hasOwn(fieldsB, n));
    if (isSame) {
      const entries = names.map((n): [string, ShapeProperty] => [
        n,
        { ...fieldsA[n]!, shape: combine(fieldsA[n]!.shape, fieldsB[n]!.shape) },
      ]);
      return { ...a, ...objectShape(entries) };
    }
  }
  return isBetter(b, a) ? b : a;
}

/** Dot paths of the unknown parts, for messages. */
export function unknownPaths(shape: Shape | undefined, prefix = '', out: string[] = []): string[] {
  if (!shape || out.length >= 12) return out;
  if (shape.kind === 'unknown') out.push(prefix || '(body)');
  else if (shape.kind === 'array') unknownPaths(shape.element ?? UNKNOWN, prefix, out);
  else if (shape.kind === 'union')
    for (const o of shape.options ?? []) unknownPaths(o, prefix, out);
  else if (shape.kind === 'object') {
    for (const [key, p] of Object.entries(shape.properties ?? {})) {
      unknownPaths(p.shape, prefix ? `${prefix}.${key}` : key, out);
    }
  }
  return out;
}

export const objectShape = (entries: Iterable<[string, ShapeProperty]>): Shape => {
  const properties = sourceRecord<ShapeProperty>();
  for (const [key, property] of entries) properties[key] = property;
  return { kind: 'object', properties };
};

/**
 * The result of spreading `value` into an object: which properties it contributes. Returns
 * undefined when the contribution cannot be described (spreading something unknown).
 */
export function spreadProperties(value: Shape | undefined): Map<string, ShapeProperty> | undefined {
  if (!value) return new Map();
  const options = value.kind === 'union' ? (value.options ?? []) : [value];
  const objects = options.filter((o) => o.kind === 'object');
  // Spreading null, false, a number and so on contributes nothing.
  if (options.some((o) => o.kind === 'unknown' || o.kind === 'array' || o.kind === 'string'))
    return undefined;
  const out = new Map<string, ShapeProperty>();
  const names = new Set(objects.flatMap((o) => Object.keys(o.properties ?? {})));
  for (const name of names) {
    const present = objects.flatMap((o) =>
      o.properties && name in o.properties ? [o.properties[name]!] : [],
    );
    const shape = unionOf(present.map((p) => p.shape));
    if (!shape) continue;
    out.set(name, {
      shape,
      optional: present.length < options.length || present.some((p) => p.optional),
      ...(present[0]!.location ? { location: present[0]!.location } : {}),
    });
  }
  return out;
}

/** Apply one spread or property on top of what an object literal already contains. */
export function assignProperty(
  target: Map<string, ShapeProperty>,
  name: string,
  next: ShapeProperty,
): void {
  const previous = target.get(name);
  if (!next.optional || !previous) {
    target.set(name, next);
    return;
  }
  // An optional value may be absent, in which case the earlier value survives.
  const shape = unionOf([previous.shape, next.shape]) ?? UNKNOWN;
  target.set(name, { ...next, shape, optional: previous.optional });
}
