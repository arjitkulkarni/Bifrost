import type { SourceLocation } from './graph';

/**
 * A structural description of a JSON value, produced by the engine from TypeScript types,
 * object literals or OpenAPI schemas. Shapes are what API contracts are compared on.
 */
export type ShapeKind =
  'object' | 'array' | 'string' | 'number' | 'boolean' | 'null' | 'literal' | 'union' | 'unknown';

export interface Shape {
  kind: ShapeKind;
  /** For objects. */
  properties?: Record<string, ShapeProperty>;
  /** For arrays. */
  element?: Shape;
  /** For unions. */
  options?: Shape[];
  /** For literals. */
  literal?: string | number | boolean;
  /** Name of the declared type when the shape came from a named interface/type alias. */
  typeName?: string;
}

export interface ShapeProperty {
  shape: Shape;
  optional: boolean;
  location?: SourceLocation;
}

/** A field read by a consumer, as a property path from the response root, e.g. ["user","name"]. */
export interface FieldRead {
  path: string[];
  location: SourceLocation;
}

/** Render a shape compactly for UI and prompts, e.g. `{ user: { name: string } }`. */
export function shapeToString(shape: Shape | undefined, depth = 0): string {
  if (!shape) return 'unknown';
  if (depth > 6) return '…';
  switch (shape.kind) {
    case 'object': {
      const entries = Object.entries(shape.properties ?? {});
      if (entries.length === 0) return '{}';
      return `{ ${entries
        .map(([k, p]) => `${k}${p.optional ? '?' : ''}: ${shapeToString(p.shape, depth + 1)}`)
        .join('; ')} }`;
    }
    case 'array':
      return `${shapeToString(shape.element, depth + 1)}[]`;
    case 'union':
      return (shape.options ?? []).map((o) => shapeToString(o, depth + 1)).join(' | ');
    case 'literal':
      return JSON.stringify(shape.literal);
    default:
      return shape.kind;
  }
}

/** Resolve a property path inside a shape. Arrays are traversed transparently. */
export function shapeAtPath(shape: Shape | undefined, path: string[]): Shape | undefined {
  let current = shape;
  for (const segment of path) {
    if (!current) return undefined;
    while (current && current.kind === 'array') current = current.element;
    if (!current) return undefined;
    if (current.kind === 'union') {
      const objectOption = (current.options ?? []).find(
        // Not `in`: every object inherits "constructor" and "toString".
        (o) => o.kind === 'object' && o.properties && Object.hasOwn(o.properties, segment),
      );
      current = objectOption;
      if (!current) return undefined;
    }
    if (current.kind !== 'object') return current.kind === 'unknown' ? current : undefined;
    current =
      current.properties && Object.hasOwn(current.properties, segment)
        ? current.properties[segment]?.shape
        : undefined;
  }
  return current;
}
