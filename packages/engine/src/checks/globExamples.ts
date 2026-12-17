import picomatch from 'picomatch';

/**
 * Paths of files that glob patterns match. They stand for the files of a repository where only the
 * patterns are known. Callers ask the real matcher about every path, so a path that is wrong for an
 * unusual pattern leads to no wrong statement.
 */

/** A pattern without alternatives, cut at its slashes. */
export type Glob = readonly string[];

const MAX_GLOBS = 1000;
/** `{a,b}`, `@(a|b)`, `(a|b)`. What `!(a|b)` excludes is no alternative. */
const GROUP = /(?<!\\)\{([^{}]*)\}|(?<![\\!])([@+?*]?)\(([^()\\]*)\)/;

/** "src/*.{ts,tsx}" → src/*.ts and src/*.tsx. Null when a pattern has too many alternatives. */
export function globsOf(pattern: string): Glob[] | null {
  let open = [pattern.replace(/^\.\//, '')];
  // Nested groups are resolved from the inside.
  while (open.some((p) => GROUP.test(p))) {
    open = open.flatMap((p) => {
      const match = GROUP.exec(p);
      if (!match) return [p];
      const before = p.slice(0, match.index);
      const after = p.slice(match.index + match[0].length);
      return choicesOf(match).map((choice) => before + choice + after);
    });
    if (open.length > MAX_GLOBS) return null;
  }
  return (
    open
      // `/src/**` and `src/` match no file, because a path starts and ends with a name.
      .filter((p) => !/^\/|\/$|^$/.test(p))
      .map((p) => (/(?:^|\/)\*\*$/.test(p) ? `${p}/*` : p).split('/'))
  );
}

function choicesOf([, inBraces, kind, inBrackets]: RegExpExecArray): string[] {
  if (inBraces === undefined) {
    const choices = inBrackets!.split('|');
    return kind === '?' || kind === '*' ? ['', ...choices] : choices;
  }
  // The two ends stand for a range such as {1..9}.
  return /^\w+\.\.\w+$/.test(inBraces) ? inBraces.split('..') : inBraces.split(',');
}

/** "apps/api/**" → "apps/api/": the folder that everything a pattern matches is in. */
export function folderOf(pattern: string): string {
  const fixed = /^[^*?[{(\\]*/.exec(pattern.replace(/^\.\//, ''))![0];
  return fixed.slice(0, fixed.lastIndexOf('/') + 1);
}

/** What `**` stands for in the examples. */
const FOLDERS = [[], ['x'], ['x', 'y']];

/** Files with names that only this pattern is made for. */
export const examplesOf = (globs: readonly Glob[]): string[] => [
  ...new Set(
    globs.flatMap((parts) =>
      FOLDERS.map((folders) =>
        parts.flatMap((part, i) => (part === '**' ? folders : nameFor(part, parts, i))).join('/'),
      ),
    ),
  ),
];

/** A path that both patterns match, or null when there is none. */
export function commonPath(a: Glob, b: Glob): string | null {
  if (startDifferently(a, b)) return null;
  const deadEnds = new Set<number>();
  /** The rest of the path from part `i` of one pattern and part `j` of the other. */
  const walk = (i: number, j: number): string[] | null => {
    if (i === a.length && j === b.length) return [];
    const place = i * (b.length + 1) + j;
    if (deadEnds.has(place)) return null;
    const found = step(i, j);
    if (!found) deadEnds.add(place);
    return found;
  };
  const step = (i: number, j: number): string[] | null => {
    // `**` takes nothing, or the next part of the other pattern.
    if (a[i] === '**') return walk(i + 1, j) ?? taking(b, j, () => walk(i, j + 1));
    if (b[j] === '**') return walk(i, j + 1) ?? taking(a, i, () => walk(i + 1, j));
    if (i === a.length || j === b.length) return null;
    const name = commonName(a[i]!, b[j]!);
    const rest = name === null ? null : walk(i + 1, j + 1);
    return rest && [name!, ...rest];
  };
  return walk(0, 0)?.join('/') ?? null;
}

/** Most patterns are for different folders, and this finds it out quickly. */
function startDifferently(a: Glob, b: Glob): boolean {
  for (let i = 0; a[i] !== '**' && b[i] !== '**'; i += 1) {
    const [one, other] = [a[i], b[i]];
    if (one === undefined || other === undefined) return one !== other;
    if (one !== other && IS_PLAIN.test(one) && IS_PLAIN.test(other)) return true;
  }
  return false;
}

function taking(parts: Glob, i: number, next: () => string[] | null): string[] | null {
  const part = parts[i];
  const rest = part === undefined ? null : next();
  return rest && (part === '**' ? rest : [nameFor(part!, parts, i), ...rest]);
}

/** A name for one part of a path. A file that only `*` stands for gets an unusual ending. */
const nameFor = (part: string, parts: Glob, i: number): string =>
  part === '*' && i === parts.length - 1 ? 'x.y' : plainName(part);

/** "*.test.ts" → "x.test.ts", "[id].ts" → "i.ts", "!(web)" → "x", "\(auth\)" → "(auth)". */
const plainName = (part: string): string =>
  part
    // Excluded names: anything else will do.
    .replace(/(?<!\\)(?:!\([^()\\]*\)|\[[!^][^\]\\]*\])/g, 'x')
    // `[]]` is the class that holds only the closing bracket.
    .replace(/(?<!\\)\[(\]|[^\]\\])[^\]\\]*\]/g, '$1')
    .replace(/(?<!\\)(?:\*+|\?)/g, 'x')
    .replace(/\\(.)/g, '$1');

const IS_PLAIN = /^[\w.-]+$/;

function commonName(a: string, b: string): string | null {
  if (a === b) return plainName(a);
  if (IS_PLAIN.test(a) && IS_PLAIN.test(b)) return null;
  if (a === '*') return plainName(b);
  if (b === '*') return plainName(a);
  const [beforeA = '', afterA = ''] = [/^[^*?[(!@+]*/.exec(a)?.[0], /[^*?\])]*$/.exec(a)?.[0]];
  const [beforeB = '', afterB = ''] = [/^[^*?[(!@+]*/.exec(b)?.[0], /[^*?\])]*$/.exec(b)?.[0]];
  // "api*" and "*.ts" have "apix.ts" in common.
  const names = [plainName(a), plainName(b), `${beforeA}x${afterB}`, `${beforeB}x${afterA}`];
  const isMatch = [a, b].map((part) => picomatch(part, { dot: true }));
  return names.find((name) => isMatch.every((matches) => matches(name))) ?? null;
}
