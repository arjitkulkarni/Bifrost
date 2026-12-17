import { SEVERITY_RANK, type Severity } from '@bifrost/shared';
import type { EvidenceFact, ExplanationFacts } from '../facts';
import { quotable } from '../safeText';
import { cite, joined, placeOf, type Place } from './words';

/**
 * One thing the reader has to know, put together from one or more pieces of evidence. Names in the
 * texts are in backticks; they are taken out where the reader sees plain text.
 */
export interface Point {
  /** Never empty. The most serious piece comes first. */
  evidence: readonly EvidenceFact[];
  /** Completes a headline: "acme/customer-web still reads name". */
  brief: string;
  title: string;
  /** What is wrong and what people would notice, for somebody who reads nothing else. */
  lead: string;
  /** Further sentences, shown with the finding only. */
  more: readonly string[];
  /** Different ways to fix it, the safest first. */
  fixes: readonly string[];
  /** What has to happen before the merge, in order, and what may follow afterwards. */
  plan: readonly string[];
  later?: readonly string[];
  /** How to see the problem, or that it is gone. */
  proof: readonly string[];
  /** What only a person can answer. */
  questions: readonly string[];
  /** Lines worth opening, the most telling first. */
  places: readonly Place[];
}

/** Turns all problems of one category into points. */
export type PointBuilder = (evidence: readonly EvidenceFact[], facts: ExplanationFacts) => Point[];

export const severityOf = (point: Point): Severity =>
  point.evidence.reduce<Severity>(
    (worst, e) => (SEVERITY_RANK[e.severity] > SEVERITY_RANK[worst] ? e.severity : worst),
    'info',
  );

export const isFailed = (point: Point): boolean =>
  point.evidence.some((e) => e.status === 'failed');
export const isRequired = (point: Point): boolean => point.evidence.some((e) => e.required);

/** A failure that counts for a gate first, then other failures, then warnings. */
const urgency = (point: Point): number =>
  (isFailed(point) ? 20 : 0) + (isRequired(point) ? 10 : 0) + SEVERITY_RANK[severityOf(point)];

/** Points of equal weight keep the order of their evidence, so the text is the same every time. */
export const byUrgency = (a: Point, b: Point): number =>
  urgency(b) - urgency(a) ||
  a.evidence[0]!.evidenceId.localeCompare(b.evidence[0]!.evidenceId, 'en', { numeric: true });

/** What the check itself says about how to repeat it. */
export function proofOf(evidence: EvidenceFact): string[] {
  const { reproduce, source } = evidence;
  if (!reproduce) return [];
  const description = quotable(reproduce.description, 320);
  if (!reproduce.command) return [joined([description])];
  const where = source?.repoKey ? ` in ${quotable(source.repoKey)}` : '';
  return [joined([`Run \`${quotable(reproduce.command, 160)}\`${where}`, description])];
}

/**
 * Restates the evidence in its own words. For evidence with a structure this version does not know,
 * because a plain repetition is better than a wrong sentence.
 */
export function plainPoint(
  evidence: EvidenceFact,
  more: Partial<Pick<Point, 'fixes' | 'questions' | 'plan'>> = {},
): Point {
  const title = quotable(evidence.title, 180);
  const fixes = more.fixes ?? [
    `Look at what ${quotable(evidence.checkName, 80)} reports, correct it in this pull request, and let the check run again.`,
  ];
  return {
    evidence: [evidence],
    brief: title,
    title,
    lead: joined([`${title} ${cite([evidence])}`, quotable(evidence.summary, 900)]),
    more: [],
    fixes,
    plan: more.plan ?? fixes.slice(0, 1),
    proof: proofOf(evidence),
    questions: more.questions ?? [],
    places: placeOf(evidence),
  };
}
