/**
 * Compares two response shapes, from the compact type text that the contract check stores, and
 * gives the difference as lines: one per field, nested fields below the field that holds them.
 */

export interface Shape {
  /** The type as text. Where the fields are known it is what surrounds them: "[]" or " | null". */
  type: string;
  /** Null for everything that is not an object, or a list of them. */
  fields: Field[] | null;
}

export interface Field extends Shape {
  name: string;
  optional: boolean;
}

/** `missing`: a caller relies on it, and the response has it on neither side. */
export type LineChange = 'same' | 'removed' | 'added' | 'missing';

export interface ShapeLine {
  /** Dot path from the top of the response, as the check names its fields: "items.name". */
  path: string;
  name: string;
  optional: boolean;
  /** Type text of a plain value, or the kind of container when `isParent`. */
  type: string;
  isParent: boolean;
  depth: number;
  change: LineChange;
}

/**
 * Splits at a separator, but not inside of brackets or quoted text. Null when the brackets do not
 * close: the API cuts very long shapes off, and half a shape would look like removed fields.
 */
function split(text: string, separator: string): string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === '"' || char === "'") {
      i++;
      while (i < text.length && text[i] !== char) i += text[i] === '\\' ? 2 : 1;
      if (i >= text.length) return null;
    } else if (char === '{' || char === '(') depth++;
    else if (char === '}' || char === ')') {
      depth--;
      if (depth < 0) return null;
    } else if (depth === 0 && text.startsWith(separator, i)) {
      parts.push(text.slice(start, i));
      i += separator.length - 1;
      start = i + 1;
    }
  }
  if (depth !== 0) return null;
  parts.push(text.slice(start));
  return parts.map((part) => part.trim());
}

const OBJECT = /^\{([\s\S]*)\}((?:\[\])*)$/;

/** `{ id: string; tags: { a: number }[] }` becomes a tree. Null when the text is not complete. */
export function parseShape(text: string): Shape | null {
  const options = split(text, ' | ');
  if (!options) return null;
  const objects = options.filter((option) => OBJECT.test(option));
  // Two different objects in one union have no single list of fields.
  if (objects.length !== 1) return { type: text.trim(), fields: null };
  const [, inner, brackets] = OBJECT.exec(objects[0]!)!;
  const parts = split(inner!, ';');
  if (!parts) return null;
  const fields: Field[] = [];
  for (const part of parts.filter(Boolean)) {
    const [, name, mark, rest] = /^([^:?]+)(\??)\s*(?::([\s\S]*))?$/.exec(part) ?? [];
    const value = parseShape(rest?.trim() ?? '');
    if (!name || !value) return null;
    fields.push({ ...value, name: name.trim(), optional: mark === '?' });
  }
  const others = options.filter((option) => option !== objects[0]);
  return { type: [brackets, ...others].join(' | '), fields };
}

interface Step {
  prefix: string;
  depth: number;
}

const line = (field: Field, { prefix, depth }: Step, change: LineChange): ShapeLine => ({
  path: prefix + field.name,
  name: field.name,
  optional: field.optional,
  type: field.type,
  isParent: field.fields !== null,
  depth,
  change,
});

/** A field with everything below it, all of it new, gone or unchanged. */
function whole(field: Field, at: Step, change: LineChange): ShapeLine[] {
  const below = { prefix: `${at.prefix}${field.name}.`, depth: at.depth + 1 };
  return [
    line(field, at, change),
    ...(field.fields ?? []).flatMap((inner) => whole(inner, below, change)),
  ];
}

function compare(
  before: readonly Field[],
  after: readonly Field[],
  renames: ReadonlyMap<string, string>,
  at: Step,
): ShapeLine[] {
  const left = new Map(after.map((field) => [field.name, field]));
  const lines = before.flatMap((old) => {
    const now = left.get(old.name);
    if (now) {
      left.delete(old.name);
      const isSameType = old.type === now.type && old.optional === now.optional;
      if (old.fields && now.fields) {
        const below = { prefix: `${at.prefix}${old.name}.`, depth: at.depth + 1 };
        return [
          ...(isSameType
            ? [line(now, at, 'same')]
            : [line(old, at, 'removed'), line(now, at, 'added')]),
          ...compare(old.fields, now.fields, renames, below),
        ];
      }
      return isSameType && !old.fields && !now.fields
        ? [line(now, at, 'same')]
        : [...whole(old, at, 'removed'), ...whole(now, at, 'added')];
    }
    // The new name belongs right below the old one, which is where a reader looks for it.
    const renamed = renames.get(at.prefix + old.name);
    const next = renamed?.startsWith(at.prefix)
      ? left.get(renamed.slice(at.prefix.length))
      : undefined;
    if (next) left.delete(next.name);
    return [...whole(old, at, 'removed'), ...(next ? whole(next, at, 'added') : [])];
  });
  return [...lines, ...[...left.values()].flatMap((field) => whole(field, at, 'added'))];
}

/** Null when one side has no fields to compare; the two texts are then all there is to show. */
export function compareShapes(
  before: string,
  after: string,
  renames: ReadonlyArray<{ from: string; to: string }> = [],
): ShapeLine[] | null {
  const [old, now] = [parseShape(before), parseShape(after)];
  if (!old?.fields || !now?.fields || old.type !== now.type) return null;
  const names = new Map(renames.map(({ from, to }) => [from, to]));
  return compare(old.fields, now.fields, names, { prefix: '', depth: 0 });
}

const parentOf = (path: string) => path.split('.').slice(0, -1).join('.');

/**
 * Adds the fields that callers expect and that no version of the response has, each below the
 * object it was looked for in. Without them the comparison of an unchanged response looks fine.
 */
export function withMissing(lines: readonly ShapeLine[], paths: readonly string[]): ShapeLine[] {
  const result = [...lines];
  const known = new Set(lines.map((l) => l.path));
  for (const path of new Set(paths)) {
    if (known.has(path)) continue;
    const parent = parentOf(path);
    const holder = result.find((l) => l.path === parent && l.isParent);
    const last = result.findLastIndex((l) => l.path.startsWith(`${parent}.`));
    const isNested = holder !== undefined && last >= 0;
    result.splice(isNested ? last + 1 : result.length, 0, {
      path,
      name: isNested ? path.slice(parent.length + 1) : path,
      optional: false,
      type: '',
      isParent: false,
      depth: isNested ? holder.depth + 1 : 0,
      change: 'missing',
    });
  }
  return result;
}

export interface LineGroup {
  /** Lines that only say that nothing happened to them, hidden until somebody asks. */
  folded: boolean;
  lines: ShapeLine[];
}

/** Folds long runs of unchanged lines. What holds a change stays, so that the change has a place. */
export function foldLines(lines: readonly ShapeLine[], limit = 4): LineGroup[] {
  const holders = new Set<string>();
  for (const { path, change } of lines)
    if (change !== 'same') for (let p = parentOf(path); p; p = parentOf(p)) holders.add(p);
  const groups: LineGroup[] = [];
  for (const item of lines) {
    const folded = item.change === 'same' && !holders.has(item.path);
    const current = groups.at(-1);
    if (current?.folded === folded) current.lines.push(item);
    else groups.push({ folded, lines: [item] });
  }
  return groups.reduce<LineGroup[]>((kept, group) => {
    const visible = { ...group, folded: group.folded && group.lines.length > limit };
    const current = kept.at(-1);
    if (current && !current.folded && !visible.folded) current.lines.push(...visible.lines);
    else kept.push(visible);
    return kept;
  }, []);
}
