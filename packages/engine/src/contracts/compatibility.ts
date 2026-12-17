/**
 * Can code that was written for one type handle another one? Only a type that shares no possible
 * value kind with the old one is proof of a break. Everything that merely adds a possibility
 * (null, another kind, another enum value) may or may not be handled and is reported separately.
 */
import { viewOf, type ShapeView } from './shapeView';

export type Compatibility =
  | 'compatible'
  /** No value of the new type is one the reader was written for. */
  | 'incompatible'
  /** `null` is possible now and was not before. */
  | 'nullable'
  /** Nothing but `null` is possible now, which the reader already had to handle. */
  | 'always_null'
  /** Values of a further kind are possible now. */
  | 'widened'
  /** A closed set of values has values it did not have before. */
  | 'new_values'
  /** One side is not known. */
  | 'unknown';

const MAX_DEPTH = 20;

/** Compares one position; fields inside objects are compared separately, by path. */
export function compareTypes(expected: ShapeView, actual: ShapeView, depth = 0): Compatibility {
  if (expected.unknown || actual.unknown || depth > MAX_DEPTH) return 'unknown';
  const shared = [...actual.kinds].filter((k) => expected.kinds.has(k));
  if (expected.kinds.size > 0 && actual.kinds.size === 0 && expected.nullable) return 'always_null';
  if (expected.kinds.size > 0 && shared.length === 0) return 'incompatible';
  // "Always null" says nothing about the values that may be sent one day.
  if (expected.kinds.size === 0 && actual.kinds.size > 0) return 'widened';

  if (shared.includes('array')) {
    const elements = compareTypes(viewOf(expected.elements), viewOf(actual.elements), depth + 1);
    // Both can be empty arrays, but every item that is sent has a type that nobody expects.
    if (elements !== 'compatible') return elements;
  }
  if (actual.nullable && !expected.nullable) return 'nullable';
  if (shared.length < actual.kinds.size) return 'widened';
  return hasNewValues(expected, actual) ? 'new_values' : 'compatible';
}

function hasNewValues(expected: ShapeView, actual: ShapeView): boolean {
  for (const [kind, known] of expected.literals) {
    if (!actual.kinds.has(kind)) continue;
    const possible = actual.literals.get(kind);
    if (!possible || [...possible].some((value) => !known.has(value))) return true;
  }
  return false;
}

/** True when both positions allow exactly the same values, ignoring the fields inside objects. */
export function isSameType(a: ShapeView, b: ShapeView): boolean {
  if (a.unknown || b.unknown) return a.unknown === b.unknown;
  if (a.nullable !== b.nullable || a.kinds.size !== b.kinds.size) return false;
  return ![...a.kinds].some((k) => !b.kinds.has(k)) && !hasNewValues(a, b) && !hasNewValues(b, a);
}
