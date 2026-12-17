import type { ExplanationFacts } from '../facts';
import { quotable } from '../safeText';
import type { Gap } from './gaps';
import { isFailed, type Point } from './point';
import { capital, cite, joined, list, plain, plural } from './words';

/**
 * Headline and summary for each of the four decisions. They describe the stored decision and never
 * work one out: even where the evidence looks odd next to it, the decision is what is explained.
 */

const MAX_LEADS = 3;

export function headlineOf(
  facts: ExplanationFacts,
  points: readonly Point[],
  gaps: readonly Gap[],
): string {
  switch (facts.assessment.decision) {
    case 'BLOCKED':
      return `Do not merge yet: ${mainObstacle(facts, points, gaps)}`;
    case 'INCOMPLETE': {
      const missing = gaps.filter((gap) => gap.evidence.required);
      if (missing.length === 0) return 'Not enough evidence yet: no check gave a result';
      return missing.length === 1
        ? `Not enough evidence yet: ${missing[0]!.brief}`
        : `Not enough evidence yet: ${missing.length} required checks have no result`;
    }
    case 'READY_WITH_WARNINGS':
      if (points.length === 0) return 'Ready to merge, although the risk score is raised';
      return points.length === 1
        ? `Ready to merge, with one point to read first: ${points[0]!.brief}`
        : `Ready to merge, with ${points.length} points to read first`;
    case 'READY':
      return 'Ready to merge: no check found a problem';
  }
}

/** Evidence that a failed gate names. It can also be missing evidence, if the policy says so. */
const blockingIds = ({ assessment }: ExplanationFacts): Set<string> =>
  new Set(assessment.gates.filter((g) => !g.passed).flatMap((g) => g.evidenceIds));

function mainObstacle(
  facts: ExplanationFacts,
  points: readonly Point[],
  gaps: readonly Gap[],
): string {
  const ids = blockingIds(facts);
  const blocking = points.filter((p) => p.evidence.some((e) => ids.has(e.evidenceId)));
  const [first, ...others] = blocking;
  if (first) {
    const rest = others.length > 0 ? `, and ${plural(others.length, 'more problem')}` : '';
    return `${first.brief}${rest}`;
  }
  const gap = gaps.find((g) => ids.has(g.evidence.evidenceId));
  return gap ? gap.brief : 'the risk score is too high';
}

/** What was found and what is missing, sorted by its part in the decision. */
export interface Grounds {
  /** What the decision rests on as a whole, in a few sentences. Empty when the problems say it. */
  opening: string[];
  /** Problems that a failed gate names. */
  blocking: Point[];
  /** Missing results that keep the decision from being a better one. */
  waiting: Gap[];
  /** Problems that do not block by themselves. */
  rest: Point[];
  /** Missing results that the decision does not wait for. */
  open: Gap[];
}

export function groundsOf(
  facts: ExplanationFacts,
  points: readonly Point[],
  gaps: readonly Gap[],
): Grounds {
  const { decision } = facts.assessment;
  const ids = blockingIds(facts);
  const isBlocking = (p: Point) =>
    decision === 'BLOCKED' && p.evidence.some((e) => ids.has(e.evidenceId));
  const blocking = points.filter(isBlocking);
  const rest = points.filter((p) => !isBlocking(p));
  const waiting = gaps.filter(({ evidence }) =>
    decision === 'BLOCKED' ? ids.has(evidence.evidenceId) : evidence.required,
  );
  return {
    opening: opening(facts, blocking.length + waiting.length, waiting, rest),
    blocking,
    waiting,
    rest,
    open: gaps.filter((gap) => !waiting.includes(gap)),
  };
}

export function summaryOf(
  facts: ExplanationFacts,
  points: readonly Point[],
  gaps: readonly Gap[],
): string {
  const { decision } = facts.assessment;
  const { opening, blocking, waiting, rest, open } = groundsOf(facts, points, gaps);

  return joined([
    ...opening,
    ...waiting.slice(0, MAX_LEADS).map((gap) => gap.statement),
    ...(waiting.length > MAX_LEADS
      ? [`The same goes for ${plural(waiting.length - MAX_LEADS, 'more required check')}`]
      : []),
    ...blocking.slice(0, MAX_LEADS).map((p) => p.lead),
    ...(blocking.length > MAX_LEADS
      ? [
          `${plural(blocking.length - MAX_LEADS, 'more problem')} like this ${blocking.length - MAX_LEADS === 1 ? 'is' : 'are'} explained below`,
        ]
      : []),
    ...furtherPoints(decision === 'READY_WITH_WARNINGS', rest),
    ...(open.length > 0
      ? [
          `Without a result so far: ${list(
            open
              .slice(0, 4)
              .map((g) => `${plain(subjectOf(g))} ${cite([g.evidence])}`)
              .concat(open.length > 4 ? [`${open.length - 4} more`] : []),
          )}`,
        ]
      : []),
    passedText(facts),
  ]);
}

function opening(
  facts: ExplanationFacts,
  obstacles: number,
  waiting: readonly Gap[],
  rest: readonly Point[],
): string[] {
  const { decision, score, policy } = facts.assessment;
  switch (decision) {
    case 'BLOCKED': {
      const isScoreTooHigh = policy.blockAtScore !== null && score >= policy.blockAtScore;
      return obstacles === 0 && isScoreTooHigh
        ? [
            `The risk score is ${score}, and this project blocks from ${policy.blockAtScore}`,
            'No single check stands in the way of this change. The score adds up from several points',
            ...mainFactors(facts),
          ]
        : [];
    }
    case 'INCOMPLETE':
      return waiting.length > 0
        ? ['This change cannot be judged yet, because required proof is missing']
        : ['This change cannot be judged yet, because no check gave a result'];
    case 'READY_WITH_WARNINGS':
      return rest.length > 0
        ? [
            `No check stands in the way of this change, but ${rest.length === 1 ? 'one point deserves' : `${rest.length} points deserve`} a look before it goes out`,
          ]
        : [
            `No check found a problem, but the risk score of ${score} reaches the ${policy.warnAtScore} from which this project wants a closer look`,
            ...mainFactors(facts),
          ];
    case 'READY':
      return ['No check stands in the way of this change'];
  }
}

/** Where the score comes from, in the words of the report. */
function mainFactors({ assessment }: ExplanationFacts): string[] {
  const factors = assessment.factors
    .filter((f) => f.applicable && f.contribution > 0)
    .sort((a, b) => b.contribution - a.contribution)
    .slice(0, 3)
    .map((f) => `${quotable(f.name, 60).toLowerCase()} (${f.contribution} points)`);
  return factors.length > 0 ? [`Most of it comes from ${list(factors)}`] : [];
}

/** Warnings are told in full when they are the news, and in one line next to something worse. */
function furtherPoints(isMainNews: boolean, rest: readonly Point[]): string[] {
  if (rest.length === 0) return [];
  if (isMainNews) {
    return [
      ...rest.slice(0, MAX_LEADS).map((p) => p.lead),
      ...(rest.length > MAX_LEADS
        ? [
            `${plural(rest.length - MAX_LEADS, 'more point')} ${rest.length - MAX_LEADS === 1 ? 'is' : 'are'} listed below`,
          ]
        : []),
    ];
  }
  const failed = rest.filter(isFailed);
  const warnings = rest.filter((p) => !isFailed(p));
  const brief = (items: readonly Point[]) =>
    list([
      ...items.slice(0, 3).map((p) => `${p.brief} ${cite(p.evidence, 3)}`),
      ...(items.length > 3 ? [`${items.length - 3} more`] : []),
    ]);
  return [
    ...(failed.length > 0 ? [`Failed as well, without blocking by itself: ${brief(failed)}`] : []),
    ...(warnings.length > 0 ? [`Worth a look as well: ${brief(warnings)}`] : []),
  ];
}

const subjectOf = (gap: Gap): string =>
  gap.brief.replace(/ (?:did not run|ha(?:s|ve) no clear result)$/, '');

/** A result that a person typed in shows nothing by itself, so it is not counted as a passed check. */
export function passedText({ evidence }: ExplanationFacts): string {
  const passed = evidence.filter((e) => e.status === 'passed');
  const checked = passed.filter((e) => e.executor !== 'manual');
  const byHand = passed.filter((e) => e.executor === 'manual');
  return joined([
    checked.length > 0
      ? `${capital(plural(checked.length, 'check'))} found no problem ${cite(checked)}`
      : 'No check has passed so far',
    ...(byHand.length > 0 ? [`Set to passed by hand: ${cite(byHand)}`] : []),
  ]);
}
