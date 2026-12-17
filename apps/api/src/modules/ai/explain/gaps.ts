import type { EvidenceFact, ExplanationFacts } from '../facts';
import { clip, quotable } from '../safeText';
import { proofOf } from './point';
import { subjectOf } from './runs';
import { capital, cite, joined, plain } from './words';

/**
 * A check without a result. It is neither good nor bad news, so it never becomes a finding: it is
 * listed as something that can still turn out either way, with the reason and a way to find out.
 */
export interface Gap {
  evidence: EvidenceFact;
  /** Completes a headline: "the unit tests of acme/customer-api did not run". */
  brief: string;
  /** What to do about it, for the plan. */
  step: string;
  /** What is not known, and why. */
  statement: string;
  howToVerify: string;
}

export const isGap = ({ status }: EvidenceFact): boolean =>
  status === 'not_run' || status === 'unknown' || status === 'skipped';

export const gapsOf = (facts: ExplanationFacts): Gap[] =>
  facts.evidence
    .filter(isGap)
    .map(gapOf)
    // Missing proof that the decision waits for comes first.
    .sort((a, b) => Number(b.evidence.required) - Number(a.evidence.required));

function gapOf(evidence: EvidenceFact): Gap {
  const subject = subjectOf(evidence);
  const title = quotable(evidence.title, 180);
  const why = quotable(evidence.summary, 600);
  const proof = proofOf(evidence)[0];
  const howToVerify = proof ?? 'Run the analysis again once the reason is gone.';
  if (!subject) {
    return {
      evidence,
      brief: title,
      step: joined([`Clear this up first: ${title} ${cite([evidence])}`, howToVerify]),
      statement: joined([`${title} ${cite([evidence])}`, why]),
      howToVerify,
    };
  }
  const isPlural = subject.startsWith('the unit') || subject.startsWith('the integration');
  const brief =
    evidence.status === 'unknown'
      ? `${subject} ${isPlural ? 'have' : 'has'} no clear result`
      : `${subject} did not run`;
  return {
    evidence,
    brief,
    step: joined([`Get a result for ${subject} ${cite([evidence])}`, howToVerify]),
    statement: joined([
      `${capital(brief)} ${cite([evidence])}, so a problem there would not show up here`,
      why,
    ]),
    howToVerify,
  };
}

/** One line for the list of what was not checked. */
export const gapLine = ({ brief, evidence }: Gap): string => {
  const why = quotable(evidence.summary, 300);
  return clip(joined([`${capital(plain(brief))} ${cite([evidence])}`, why]), 480);
};
