import { formatNumber } from '@/lib/format';
import type { Place } from './readings';

/** How a fact is worded, whatever it is about. */

export interface EvidenceFact {
  label: string;
  value: string;
  /** A path, a field or a command, shown in the monospaced face. */
  code?: boolean;
}

/** Null where the details have nothing to say, so that a list of facts reads like a list. */
export type Draft = EvidenceFact | null;

export const code = (label: string, value: string): Draft =>
  value ? { label, value, code: true } : null;

/** "a, b and 4 more": a fact names a few and counts the rest. */
export function some(items: readonly string[], max = 3): string {
  if (items.length > max)
    return `${items.slice(0, max - 1).join(', ')} and ${formatNumber(items.length - max + 1)} more`;
  return items.length < 2 ? items.join() : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

const shortName = (path: string) => path.split('/').pop() ?? path;

/** "UserCard.tsx:8,9 and UserList.tsx:16": every line of a file behind its name. */
export function placesText(places: readonly Place[]): string {
  const repositories = new Set(places.map((p) => p.repoKey));
  const lines = new Map<string, number[]>();
  for (const { repoKey, file, line } of places) {
    const prefix = repositories.size > 1 && repoKey ? `${shortName(repoKey)}/` : '';
    const name = `${prefix}${shortName(file)}`;
    lines.set(name, [...(lines.get(name) ?? []), ...(line ? [line] : [])]);
  }
  return some([...lines].map(([name, at]) => (at.length > 0 ? `${name}:${at.join(',')}` : name)));
}

/** The repository is part of the label, so that the value has room for the places. */
export function placesFact(verb: string, places: readonly Place[]): Draft {
  const [repository, ...others] = new Set(places.flatMap((p) => p.repoKey ?? []));
  const where = repository && others.length === 0 ? `in ${shortName(repository)}` : 'at';
  return code(`${verb} ${where}`, placesText(places));
}

export function oneLine(text: string, max = 160): string {
  const line = text.trim().split(/\r?\n/, 1)[0]!.trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}
