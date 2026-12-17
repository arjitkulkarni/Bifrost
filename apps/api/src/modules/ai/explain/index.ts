import {
  SEVERITY_RANK,
  type AiAnalysisDTO,
  type Decision,
  type EvidenceCategory,
  type Severity,
  type ValidatedFinding,
  type ValidatedHypothesis,
} from '@bifrost/shared';
import { logger } from '../../../lib/logger';
import { code, prose } from '../../github/markdown';
import type { EvidenceFact, ExplanationFacts } from '../facts';
import { clip, quotable } from '../safeText';
import { contractPoints } from './contracts';
import { gapLine, gapsOf, type Gap } from './gaps';
import { pointMarkdown } from './markdown';
import { migrationPoints } from './migrations';
import {
  byUrgency,
  isFailed,
  plainPoint,
  severityOf,
  type Point,
  type PointBuilder,
} from './point';
import { runnerPoints } from './runs';
import { headlineOf, summaryOf } from './summary';
import { environmentPoints, impactPoints, previewPoints, securityPoints } from './surroundings';
import { cite, clipped, code as named, joined, list, plain, plural } from './words';

/**
 * The built-in explanation: fixed rules turn stored evidence into sentences. Most people read this
 * one, because a language model is optional. It is also what replaces an answer of the model that
 * cannot be used.
 */

export const BUILT_IN_VERSION = 'deterministic-explanation@1.0.0';

export type ExplanationTexts = Pick<
  AiAnalysisDTO,
  | 'headline'
  | 'summary'
  | 'overallSeverity'
  | 'findings'
  | 'hypotheses'
  | 'remediationPlan'
  | 'reviewerChecklist'
  | 'unknowns'
  | 'prSummaryMarkdown'
>;

export interface Explanation {
  texts: ExplanationTexts;
  /** What had to be left out. */
  notes: string[];
  points: Point[];
  gaps: Gap[];
}

const MAX_FINDINGS = 15;
const MAX_HYPOTHESES = 10;
const MAX_LIST = 12;
const MAX_IDS = 20;

const BUILDERS: Record<EvidenceCategory, PointBuilder> = {
  api_contract: contractPoints,
  database_migration: migrationPoints,
  tests: runnerPoints,
  integration: runnerPoints,
  typecheck: runnerPoints,
  build: runnerPoints,
  environment: environmentPoints,
  preview: previewPoints,
  security: securityPoints,
  impact: impactPoints,
};

export function explainFacts(facts: ExplanationFacts): Explanation {
  const points = pointsOf(facts);
  const gaps = gapsOf(facts);
  const { decision } = facts.assessment;
  const headline = clip(plain(headlineOf(facts, points, gaps)), 200);
  const summary = clipped(summaryOf(facts, points, gaps), 3_000);
  const notes = [
    ...cutNote(points.length, MAX_FINDINGS, 'problems'),
    ...cutNote(gaps.length, MAX_HYPOTHESES, 'checks without a result'),
    ...(points.some((p) => p.evidence.length > MAX_IDS)
      ? [`A finding names at most ${MAX_IDS} pieces of evidence.`]
      : []),
  ];
  return {
    texts: {
      headline,
      summary,
      overallSeverity: overallSeverityOf(facts),
      findings: points.slice(0, MAX_FINDINGS).map(toFinding),
      hypotheses: gaps.slice(0, MAX_HYPOTHESES).map(toHypothesis),
      remediationPlan: limited(planOf(decision, points, gaps), 500),
      reviewerChecklist: limited(checklistOf(facts, points, gaps), 300),
      unknowns: limited(unknownsOf(facts, gaps), 500),
      prSummaryMarkdown: markdownOf(facts, headline, summary, points),
    },
    notes,
    points,
    gaps,
  };
}

export function pointsOf(facts: ExplanationFacts): Point[] {
  const byCategory = new Map<EvidenceCategory, EvidenceFact[]>();
  for (const item of facts.evidence) {
    if (item.status !== 'failed' && item.status !== 'warning') continue;
    byCategory.set(item.category, [...(byCategory.get(item.category) ?? []), item]);
  }
  return [...byCategory]
    .flatMap(([category, items]) => {
      try {
        return BUILDERS[category](items, facts);
      } catch (err) {
        // Evidence of an unexpected form must not cost the reader the whole explanation.
        logger.warn({ err, category }, 'explained evidence in its own words only');
        return items.map((item) => plainPoint(item));
      }
    })
    .sort(byUrgency);
}

/** The most serious open problem. A check without a result counts when the decision waits for it. */
export function overallSeverityOf({ evidence }: ExplanationFacts): Severity {
  return evidence
    .filter(
      ({ status, required }) =>
        status === 'failed' ||
        status === 'warning' ||
        (required && (status === 'not_run' || status === 'unknown')),
    )
    .reduce<Severity>(
      (worst, e) => (SEVERITY_RANK[e.severity] > SEVERITY_RANK[worst] ? e.severity : worst),
      'info',
    );
}

const cutNote = (count: number, max: number, what: string): string[] =>
  count > max
    ? [
        `Only the ${max} most important of ${count} ${what} are explained here. The evidence lists all.`,
      ]
    : [];

function toFinding(point: Point): ValidatedFinding {
  const isInferred = point.evidence.some((e) => e.details.confidence === 'inferred');
  return {
    title: clip(plain(point.title), 200),
    severity: severityOf(point),
    explanation: clipped(joined([point.lead, ...point.more]), 2_000),
    evidenceIds: [...new Set(point.evidence.map((e) => e.evidenceId))].slice(0, MAX_IDS),
    // It restates a result, so it is as certain as the check: a call that was matched by its path
    // is a little less so.
    confidence: isInferred ? 0.8 : 1,
    remediation: [...new Set(point.fixes.map((fix) => clip(plain(fix), 500)))].slice(0, 10),
    verificationSteps: [...new Set(point.proof.map((p) => clipped(p, 500)))].slice(0, 10),
    rejectedEvidenceIds: [],
  };
}

const toHypothesis = (gap: Gap): ValidatedHypothesis => ({
  statement: clipped(gap.statement, 1_000),
  // Nothing is known about it, in either direction.
  confidence: 0,
  howToVerify: clipped(gap.howToVerify, 1_000),
  evidenceIds: [gap.evidence.evidenceId],
  demotedFromFinding: false,
  unverified: true,
});

/** Distinct entries within the limits of the contract. What does not fit is counted, not dropped. */
function limited(entries: readonly string[], maxLength: number): string[] {
  const distinct = [...new Set(entries.map((entry) => clipped(entry, maxLength)))];
  if (distinct.length <= MAX_LIST) return distinct;
  const rest = distinct.length - (MAX_LIST - 1);
  return [
    ...distinct.slice(0, MAX_LIST - 1),
    `${rest} more are in the evidence of this pull request.`,
  ];
}

function planOf(decision: Decision, points: readonly Point[], gaps: readonly Gap[]): string[] {
  const missing = gaps.filter((gap) => gap.evidence.required);
  const before = [...points.flatMap((p) => p.plan), ...missing.map((gap) => gap.step)];
  return [
    ...before,
    ...(decision === 'BLOCKED' || decision === 'INCOMPLETE'
      ? ['Let the analysis run again. The decision is made anew from the new evidence.']
      : []),
    ...points.filter(isFailed).flatMap((p) => p.later ?? []),
  ];
}

function checklistOf(
  facts: ExplanationFacts,
  points: readonly Point[],
  gaps: readonly Gap[],
): string[] {
  const { uncoveredComponents } = facts.assessment.impactCoverage;
  const all = [
    ...points.flatMap((p) => {
      const [place] = p.places;
      const open = place
        ? [
            `Read ${named(place.line === undefined ? place.file : `${place.file}:${place.line}`, 160)} in ${quotable(place.repoKey, 80)} with this change in mind ${cite(p.evidence, 3)}.`,
          ]
        : [];
      return [...open, ...p.questions];
    }),
    ...gaps.map(
      (gap) =>
        `Decide whether you can do without this result: ${plain(gap.brief)} ${cite([gap.evidence])}.`,
    ),
    ...(uncoveredComponents.length > 0
      ? [
          `No check says anything about ${componentNames(facts, uncoveredComponents)}. Look at how it uses the change.`,
        ]
      : []),
  ];
  return all.length > 0 ? all : ['Read the change once. No check found a problem in it.'];
}

const componentNames = (facts: ExplanationFacts, nodeIds: readonly string[]): string => {
  const names = nodeIds.map(
    (id) => facts.components.find((c) => c.nodeId === id)?.name ?? id.split(':').at(-1) ?? id,
  );
  const shown = names.slice(0, 3).map((name) => quotable(name, 60));
  return list(names.length > 3 ? [...shown, `${names.length - 3} more`] : shown);
};

/** Everything nobody has checked, the most important first. */
export function unknownsOf(facts: ExplanationFacts, gaps: readonly Gap[]): string[] {
  const hasTests = facts.evidence.some(
    (e) => e.category === 'tests' || e.category === 'integration',
  );
  const { covered, total, uncoveredComponents } = facts.assessment.impactCoverage;
  return [
    ...gaps.map(gapLine),
    ...(hasTests ? [] : ['No test result belongs to this analysis.']),
    ...(uncoveredComponents.length > 0
      ? [
          `Checks passed for ${covered} of ${plural(total, 'affected component')}. Nothing is known about ${componentNames(facts, uncoveredComponents)}.`,
        ]
      : []),
    ...facts.limitations.map((limitation) => joined([quotable(limitation, 480)])),
  ];
}

function markdownOf(
  facts: ExplanationFacts,
  headline: string,
  summary: string,
  points: readonly Point[],
): string {
  const { decision, score, band } = facts.assessment;
  const head = [
    `### ${prose(headline)}`,
    `Decision ${code(decision)}, risk score ${score} (${band}), commit ${code(facts.headSha.slice(0, 7))}.`,
    prose(clipped(summary, 1_800)),
  ].join('\n\n');
  // Whole entries only: half a sentence about a fix is worse than a pointer to the report.
  let body = head;
  for (const [i, point] of points.entries()) {
    const next = `${body}\n\n${pointMarkdown(point, i + 1)}`;
    if (next.length > 5_800) {
      const rest = points.length - i;
      return `${body}\n\n${rest} more ${rest === 1 ? 'is' : 'are'} in the report.`;
    }
    body = next;
  }
  return body;
}
