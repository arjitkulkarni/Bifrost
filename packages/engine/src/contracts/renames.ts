/**
 * Suggests which removed field became which added one. This is a hint for the reader, so a pair is
 * only suggested when the types are identical and either the names are related or there is no
 * other candidate.
 */
import type { Shape } from '@bifrost/shared';
import { compareText } from '../checks/common';
import { typeSignature } from './shapeView';

export interface Rename {
  from: string;
  to: string;
}

interface Field {
  name: string;
  shape: Shape;
}

/** Pairs are compared one by one; replacing hundreds of fields at once is not a rename. */
const MAX_FIELDS = 100;

export function findRenames(removed: readonly Field[], added: readonly Field[]): Rename[] {
  if (removed.length > MAX_FIELDS || added.length > MAX_FIELDS) return [];
  const sign = (f: Field) => ({ name: f.name, type: typeSignature(f.shape) });
  const before = removed.map(sign);
  const after = added.map(sign);

  const pairs = before.flatMap((from) =>
    after
      .filter((to) => from.type !== undefined && from.type === to.type)
      .map((to) => ({
        from: from.name,
        to: to.name,
        type: from.type,
        score: nameSimilarity(from.name, to.name),
      })),
  );
  const isOnlyChoice = (type: string | undefined) =>
    before.filter((f) => f.type === type).length === 1 &&
    after.filter((f) => f.type === type).length === 1;

  const used = new Set<string>();
  const renames: Rename[] = [];
  pairs.sort((a, b) => b.score - a.score || compareText(a.from, b.from) || compareText(a.to, b.to));
  for (const { from, to, type, score } of pairs) {
    if (score === 0 && !isOnlyChoice(type)) continue;
    if (used.has(`-${from}`) || used.has(`+${to}`)) continue;
    used.add(`-${from}`).add(`+${to}`);
    renames.push({ from, to });
  }
  return renames;
}

/** 3 = same name in another notation, 2 = one contains the other, 1 = a word in common, 0 = unrelated. */
function nameSimilarity(a: string, b: string): number {
  const wordsA = wordsOf(a);
  const wordsB = wordsOf(b);
  const [joinedA, joinedB] = [wordsA.join(''), wordsB.join('')];
  if (joinedA === joinedB) return 3;
  if (joinedA !== '' && joinedB !== '' && (joinedA.includes(joinedB) || joinedB.includes(joinedA)))
    return 2;
  return wordsA.some((w) => wordsB.includes(w)) ? 1 : 0;
}

const wordsOf = (name: string): string[] =>
  name
    .slice(0, 100)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
