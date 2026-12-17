/**
 * Evidence helpers for the scoring core: a canonical order (results must not depend on the order
 * in which checks happened to finish), points per item, and consistent wording.
 */
import type { EvidenceForRisk, EvidenceStatus } from '@bifrost/shared';
import {
  CATEGORY_LABELS,
  COMPOUNDING_SHARE,
  REQUIRED_FAILURE_FLOOR,
  roundTo,
  SEVERITY_POINTS,
  STATUS_MULTIPLIER,
} from './model';

export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const uniqueSorted = (values: Iterable<string>): string[] =>
  [...new Set(values)].sort(compareText);

/** Orders E-999 before E-1000. Compares with < and > so absurdly long numbers stay well-defined. */
export function compareEvidenceIds(a: string, b: string): number {
  const [prefixA, numberA] = splitId(a);
  const [prefixB, numberB] = splitId(b);
  const byPrefix = compareText(prefixA, prefixB);
  if (byPrefix !== 0) return byPrefix;
  if (numberA < numberB) return -1;
  if (numberA > numberB) return 1;
  return compareText(a, b);
}

function splitId(id: string): [string, number] {
  let start = id.length;
  while (start > 0 && id[start - 1]! >= '0' && id[start - 1]! <= '9') start -= 1;
  return [id.slice(0, start), start === id.length ? -1 : Number(id.slice(start))];
}

/**
 * Copies and orders evidence by id. The remaining fields break ties, so that even a caller that
 * hands in duplicate ids gets the same answer for every ordering.
 */
export function orderEvidence(evidence: readonly EvidenceForRisk[]): EvidenceForRisk[] {
  const signature = (e: EvidenceForRisk) =>
    JSON.stringify([
      e.key,
      e.category,
      e.status,
      e.severity,
      e.required,
      e.executor,
      [...e.relatedNodeIds].sort(compareText),
    ]);
  return evidence
    .map((item) => ({ item, signature: signature(item) }))
    .sort(
      (a, b) =>
        compareEvidenceIds(a.item.evidenceId, b.item.evidenceId) ||
        compareText(a.signature, b.signature),
    )
    .map(({ item }) => item);
}

export const isMissing = (e: EvidenceForRisk) => e.status === 'not_run' || e.status === 'unknown';

/**
 * True when a check ran and its outcome says something about the change. Impact analysis is
 * excluded: it finds what is affected but does not show that any of it works. So is a result that
 * a person typed in: it counts towards the score, but nothing ran to show that it is true.
 */
export const isProof = (e: EvidenceForRisk) =>
  e.category !== 'impact' &&
  e.executor !== 'manual' &&
  (e.status === 'passed' || e.status === 'failed' || e.status === 'warning');

export function itemPoints(e: EvidenceForRisk): number {
  const multiplier = STATUS_MULTIPLIER[e.status];
  const points =
    SEVERITY_POINTS[e.severity] * (e.required ? multiplier.required : multiplier.optional);
  return e.required && e.status === 'failed' ? Math.max(REQUIRED_FAILURE_FLOOR, points) : points;
}

/** Worst item plus a tenth of every other one, capped at 100. Adding an item can only raise it. */
export function combinePoints(points: readonly number[]): number {
  // Summing in a fixed order keeps floating point results identical for every evidence order.
  const [worst = 0, ...rest] = [...points].sort((a, b) => b - a);
  const others = rest.reduce((sum, p) => sum + p, 0);
  // Three decimals represent every reachable value exactly; rounding only removes binary noise.
  return Math.min(100, roundTo(worst + others * COMPOUNDING_SHARE, 3));
}

export const uniqueIds = (items: readonly EvidenceForRisk[]): string[] => [
  ...new Set(items.map((e) => e.evidenceId)),
];

const STATUS_PHRASE: Record<EvidenceStatus, string> = {
  passed: 'passed',
  failed: 'failed',
  warning: 'reported a warning',
  not_run: 'was not run',
  unknown: 'could not be determined',
  skipped: 'was skipped',
};

/** "E-003 failed (API contract: contract:GET /api/users/:param:…)" */
export const describeItem = (e: EvidenceForRisk) =>
  `${e.evidenceId} ${STATUS_PHRASE[e.status]} (${CATEGORY_LABELS[e.category]}: ${e.key})`;

const MAX_LISTED = 5;

/** Lists the first few entries and counts the rest: a sentence has to stay readable with 300 items. */
export function listSome(entries: readonly string[], separator = ', '): string {
  const shown = entries.slice(0, MAX_LISTED).join(separator);
  const hidden = entries.length - MAX_LISTED;
  return hidden > 0 ? `${shown} and ${hidden} more` : shown;
}

export const describeItems = (items: readonly EvidenceForRisk[]) =>
  listSome(items.map(describeItem), '; ');

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;
