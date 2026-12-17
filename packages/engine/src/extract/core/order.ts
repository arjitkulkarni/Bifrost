import type { SourceLocation } from '@bifrost/shared';

/** Ordering helpers. Plain code-unit comparison: locale-aware sorting would differ per machine. */

export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function compareLocations(a?: SourceLocation, b?: SourceLocation): number {
  if (!a || !b) return a ? 1 : b ? -1 : 0;
  return (
    compareText(a.repoKey, b.repoKey) ||
    compareText(a.file, b.file) ||
    a.line - b.line ||
    (a.column ?? 0) - (b.column ?? 0)
  );
}

export const sortedUnique = (values: Iterable<string>): string[] =>
  [...new Set(values)].sort(compareText);

/**
 * A record whose keys come from analysed source. Without a prototype, names such as `__proto__`
 * or `constructor` are ordinary keys: they neither pollute anything nor appear to exist by
 * accident when somebody checks `name in record`.
 */
export const sourceRecord = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
