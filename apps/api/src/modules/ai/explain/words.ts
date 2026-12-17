import type { EvidenceFact } from '../facts';
import { clip, quotable } from '../safeText';

/**
 * Small words and lists for the built-in explanation.
 *
 * Names from a repository are written in backticks. The web app and GitHub show them as code, so a
 * reader can tell them from our own words, and nothing in them is taken for a sentence of ours.
 */

const LIST = new Intl.ListFormat('en-GB');

export interface Place {
  repoKey: string;
  file: string;
  line?: number | undefined;
}

/** "a, b and c". */
export const list = (items: readonly string[]): string => LIST.format(items);

/** A list that stays readable: the first ones, then how many there are besides. */
export function shortList(items: readonly string[], max: number, others = 'more'): string {
  const distinct = [...new Set(items)];
  const rest = distinct.length - max;
  return rest > 0 ? list([...distinct.slice(0, max), `${rest} ${others}`]) : list(distinct);
}

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

export const code = (value: string, max = 120): string =>
  `\`${quotable(value, max) || '(no name)'}\``;

/** Starts a sentence. Names keep their spelling: "acme/web could not be read". */
export const capital = (text: string): string =>
  /^[a-z]+(?:[ ,:;]|$)/.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text;

/** The same text for places that show no formatting. */
export const plain = (text: string): string => text.replace(/`/g, '');

/** Cuts a text with names in backticks, and leaves no name open at its end. */
export function clipped(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = clip(text, max);
  const isOpen = (cut.split('`').length - 1) % 2 === 1;
  return isOpen ? `${cut.slice(0, cut.lastIndexOf('`')).trimEnd()} …` : cut;
}

export const sentence = (text: string): string => {
  const trimmed = text.trim();
  return !trimmed || /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
};

export const joined = (sentences: readonly string[]): string =>
  sentences.map(sentence).filter(Boolean).join(' ');

/** "(E-001, E-002)". Every statement names the evidence it rests on. */
export const cite = (evidence: readonly Pick<EvidenceFact, 'evidenceId'>[], max = 8): string => {
  const ids = [...new Set(evidence.map((e) => e.evidenceId))];
  const rest = ids.length - max;
  return `(${ids.slice(0, max).join(', ')}${rest > 0 ? ` and ${rest} more` : ''})`;
};

const spot = ({ file, line }: Place): string =>
  code(line === undefined ? file : `${file}:${line}`, 200);

const spotKey = ({ repoKey, file, line }: Place): string => JSON.stringify([repoKey, file, line]);

/** Two reads in one line are one place to look at. */
export const distinctPlaces = (places: readonly Place[]): Place[] => [
  ...new Map(places.map((place) => [spotKey(place), place])).values(),
];

/** The places as `file:line`. Names the repository only where they are in different ones. */
export function spots(places: readonly Place[], max = 4): string {
  const distinct = distinctPlaces(places);
  const isOneRepository = new Set(distinct.map((p) => p.repoKey)).size <= 1;
  return shortList(
    distinct.map((p) => (isOneRepository ? spot(p) : `${quotable(p.repoKey)} ${spot(p)}`)),
    max,
    distinct.length - max === 1 ? 'more place' : 'more places',
  );
}

/** "acme/customer-api (`src/services/userService.ts:15`)". */
export const spotIn = (place: Place): string => `${quotable(place.repoKey)} (${spot(place)})`;

/** Where the evidence itself points to, when it names a file. */
export const placeOf = ({ source }: EvidenceFact): Place[] =>
  source?.file && source.repoKey
    ? [{ repoKey: source.repoKey, file: source.file, line: source.line }]
    : [];
