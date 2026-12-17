/**
 * Canonical JSON: object keys sorted recursively, undefined dropped, Dates as ISO strings.
 * Two structurally equal values always serialise identically, so a hash of the canonical form
 * is a stable fingerprint (risk input hashes, AI response caching, audit hash chain).
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === 'object') {
    // Without a prototype, a key called "__proto__" is an ordinary key. On a normal object it would
    // set the prototype and vanish from the output, so two different values would hash the same.
    const out = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortDeep(v);
    }
    return out;
  }
  return value;
}
