/**
 * A uniform way to look at a shape. Unions are flattened, so "what can stand at this position" has
 * one answer whether the producer wrote one return type or five branches.
 *
 * Shapes come from untrusted source: property names are looked up as own keys only, and every walk
 * is bounded, so shared or cyclic sub-shapes cannot make it run forever.
 */
import {
  shapeToString,
  type Shape,
  type ShapeProperty,
  type SourceLocation,
} from '@bifrost/shared';
import { compareText } from '../checks/common';

export type Primitive = 'string' | 'number' | 'boolean';
export type ValueKind = Primitive | 'object' | 'array';

export interface ShapeView {
  /** Nothing reliable is known: at least one possibility could not be determined. */
  unknown: boolean;
  nullable: boolean;
  /** Kinds of non-null values that can occur here. */
  kinds: Set<ValueKind>;
  /** Values of each primitive kind that only occurs as literals, as JSON text. */
  literals: Map<Primitive, Set<string>>;
  objects: Shape[];
  elements: Shape[];
}

export interface FieldView {
  view: ShapeView;
  /** Missing from some variants or declared optional. */
  optional: boolean;
  /** Declared optional, so that every reader had to expect its absence. */
  isDeclaredOptional: boolean;
  shape: Shape;
  location?: SourceLocation;
}

const MAX_OPTIONS = 2_000;
const UNKNOWN: Shape = { kind: 'unknown' };

export function viewOf(shapes: ReadonlyArray<Shape | undefined>): ShapeView {
  const view: ShapeView = {
    unknown: false,
    nullable: false,
    kinds: new Set(),
    literals: new Map(),
    objects: [],
    elements: [],
  };
  const wide = new Set<Primitive>();
  const pending = [...shapes].reverse();
  const seenUnions = new Set<Shape>();
  let budget = MAX_OPTIONS;

  while (pending.length > 0) {
    const shape = pending.pop() ?? UNKNOWN;
    budget -= 1;
    if (budget < 0) {
      view.unknown = true;
      break;
    }
    switch (shape.kind) {
      case 'union':
        if (!seenUnions.has(shape)) {
          seenUnions.add(shape);
          const options = shape.options ?? [];
          if (options.length === 0) view.unknown = true;
          // Spreading a huge union into push() could overflow the stack.
          for (let i = Math.min(options.length, MAX_OPTIONS + 1) - 1; i >= 0; i -= 1)
            pending.push(options[i]);
        }
        break;
      case 'object':
        view.kinds.add('object');
        view.objects.push(shape);
        break;
      case 'array':
        view.kinds.add('array');
        if (shape.element) view.elements.push(shape.element);
        break;
      case 'null':
        view.nullable = true;
        break;
      case 'string':
      case 'number':
      case 'boolean':
        view.kinds.add(shape.kind);
        wide.add(shape.kind);
        break;
      case 'literal':
        addLiteral(view, shape.literal);
        break;
      default:
        view.unknown = true;
    }
  }

  // Only empty lists: nothing is known about their entries.
  if (view.kinds.has('array') && view.elements.length === 0) view.elements.push(UNKNOWN);
  if (view.literals.get('boolean')?.size === 2) wide.add('boolean');
  for (const kind of wide) view.literals.delete(kind);
  if (view.kinds.size === 0 && !view.nullable) view.unknown = true;
  return view;
}

function addLiteral(view: ShapeView, literal: unknown): void {
  const kind = typeof literal;
  if (kind !== 'string' && kind !== 'number' && kind !== 'boolean') {
    view.unknown = true;
    return;
  }
  view.kinds.add(kind);
  const values = view.literals.get(kind) ?? new Set<string>();
  values.add(JSON.stringify(literal));
  view.literals.set(kind, values);
}

/** Own property only: `constructor` and `__proto__` are ordinary field names in JSON. */
function propertyOf(shape: Shape, name: string): ShapeProperty | undefined {
  const { properties } = shape;
  return properties && Object.hasOwn(properties, name) ? properties[name] : undefined;
}

/** The field as it appears over all object variants, or undefined when no variant has it. */
export function fieldOf(view: ShapeView, name: string): FieldView | undefined {
  const found = view.objects.flatMap((o) => propertyOf(o, name) ?? []);
  if (found.length === 0) return undefined;
  const shapes = found.map((p) => p.shape ?? UNKNOWN);
  const location = found.find((p) => p.location)?.location;
  return {
    view: viewOf(shapes),
    optional: found.length < view.objects.length || found.some((p) => p.optional),
    isDeclaredOptional: found.some((p) => p.optional),
    shape: shapes.length === 1 ? shapes[0]! : { kind: 'union', options: shapes },
    ...(location ? { location } : {}),
  };
}

export function fieldNames(view: ShapeView): string[] {
  const names = new Set<string>();
  for (const o of view.objects) for (const name of Object.keys(o.properties ?? {})) names.add(name);
  return [...names].sort(compareText);
}

/** Looks through arrays: field reads do not mention them. */
export function unwrapArrays(view: ShapeView): ShapeView {
  let current = view;
  for (let depth = 0; current.elements.length > 0; depth += 1) {
    if (depth > 20) return viewOf([UNKNOWN]);
    const inner = viewOf(current.elements);
    current = {
      ...inner,
      unknown: inner.unknown || current.unknown,
      objects: [...inner.objects, ...current.objects],
      kinds: new Set([...inner.kinds, ...[...current.kinds].filter((k) => k !== 'array')]),
    };
  }
  return current;
}

/** True when the shape has at most `limit` parts; shared and cyclic parts count every time. */
function isSmall(shape: Shape | undefined, limit: number): boolean {
  const pending: Array<Shape | undefined> = [shape];
  let left = limit;
  while (pending.length > 0) {
    left -= 1;
    if (left < 0) return false;
    const s = pending.pop();
    if (s?.element) pending.push(s.element);
    for (const option of s?.options?.slice(0, limit) ?? []) pending.push(option);
    for (const name of Object.keys(s?.properties ?? {}).slice(0, limit))
      pending.push(s?.properties?.[name]?.shape);
  }
  return true;
}

const MAX_PARTS = 400;
const MAX_TEXT = 4_000;

/** Shape as compact type text. Large shapes are reduced to the names of their top-level fields. */
export function describeShape(shape: Shape | undefined): string {
  if (isSmall(shape, MAX_PARTS)) return clip(shapeToString(shape));
  const view = unwrapArrays(viewOf([shape]));
  const names = fieldNames(view);
  const shown = names.slice(0, 50).join('; ');
  return clip(
    `{ ${shown}${names.length > 50 ? `; … ${names.length - 50} more` : ''} } (shortened)`,
  );
}

const clip = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text);

/**
 * Text that is equal exactly when two types are equal, ignoring type names, locations and order.
 * Returns undefined for shapes that are too large to compare this way or are not fully known.
 */
export function typeSignature(shape: Shape): string | undefined {
  if (!isSmall(shape, MAX_PARTS)) return undefined;
  let isKnown = true;
  const sign = (view: ShapeView): string => {
    if (view.unknown) isKnown = false;
    const parts = [...view.kinds].sort(compareText).map((kind) => {
      if (kind === 'array') return `[${sign(viewOf(view.elements))}]`;
      if (kind === 'object') {
        const fields = fieldNames(view).map((name) => {
          const field = fieldOf(view, name)!;
          return `${JSON.stringify(name)}${field.optional ? '?' : ''}:${sign(field.view)}`;
        });
        return `{${fields.join()}}`;
      }
      const values = view.literals.get(kind);
      return values ? [...values].sort(compareText).join('|') : kind;
    });
    return [...parts, ...(view.nullable ? ['null'] : [])].join('|');
  };
  const signature = sign(viewOf([shape]));
  return isKnown ? signature : undefined;
}
