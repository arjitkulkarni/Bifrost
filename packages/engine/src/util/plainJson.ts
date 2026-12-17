/**
 * Copies a result into plain JSON, the way it will be stored.
 *
 * Results go into MongoDB and come back, and the stored copy must equal the computed one. MongoDB
 * turns `undefined` into `null`, and a key that starts with `$` can be refused or read as an
 * operator. Copying also cuts every reference to the input models, so a caller may change the
 * result without changing a model that it keeps for the next analysis.
 */

/** Deeper values cannot be stored (MongoDB allows 100 levels) and would risk a stack overflow. */
const MAX_DEPTH = 60;

export function toPlainJson<T>(value: T): T {
  return copy(value, 0) as T;
}

function copy(value: unknown, depth: number): unknown {
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      // -0 comes back as 0 from JSON; NaN and infinities are no JSON numbers.
      return Number.isFinite(value) ? value + 0 : null;
    case 'object':
      break;
    default:
      return null;
  }
  if (value === null) return null;
  if (depth >= MAX_DEPTH) return '…';
  if (Array.isArray(value)) return value.map((item) => copy(item, depth + 1));
  if (value instanceof Map || value instanceof Set)
    throw new TypeError('Analysis results must be plain JSON, but one contains a Map or a Set');

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    const name = key.startsWith('$') ? `_${key}` : key;
    // Defined rather than assigned, because assigning to `__proto__` would set the prototype.
    Object.defineProperty(out, name, {
      value: copy(item, depth + 1),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return out;
}
