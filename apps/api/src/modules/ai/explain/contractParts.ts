import type { EvidenceFact, ExplanationFacts } from '../facts';
import { quotable } from '../safeText';
import type { ContractDetails } from './details';
import { proofOf } from './point';
import { cite, code, type Place } from './words';

/** Sentences that every explanation of a contract problem may need. */

export interface Contract {
  evidence: EvidenceFact;
  details: ContractDetails;
}

/** The usual objection to a break between repositories is that all tests are green. */
export function whyTestsMissIt(
  producer: string,
  consumer: string,
  { evidence, repoKey }: ExplanationFacts,
): string {
  const passed = evidence.filter(
    (e) =>
      e.status === 'passed' &&
      (e.category === 'tests' || e.category === 'integration') &&
      e.source?.repoKey === repoKey,
  );
  const because = `because the code that breaks is in ${consumer}`;
  return passed.length > 0
    ? `The tests of ${producer} pass ${cite(passed)}. They cannot show this, ${because}`
    : `Tests that run only in ${producer} cannot show this, ${because}`;
}

export const matchedByPath = (group: readonly Contract[]): string[] =>
  group.some((c) => c.details.confidence === 'inferred')
    ? [
        'Which endpoint is called was concluded from the path, because the base address is not known',
      ]
    : [];

export const outsideReaders = (use: string): string =>
  `Does anything outside the connected repositories ${use}? Bifröst cannot see it.`;

export const proofs = (group: readonly Contract[], endpoints: string): string[] => [
  ...proofOf(group[0]!.evidence),
  `After the fix, the contract check of ${endpoints} has to pass in a new analysis.`,
];

/** Whoever runs the code that depends on the endpoint. */
export const affectedBy = (
  group: readonly Contract[],
  places: readonly Place[],
  facts: ExplanationFacts,
) => ({
  evidence: group.map((c) => c.evidence),
  places,
  facts,
  repoKey: group[0]!.details.consumer!.repoKey,
});

/** Sets the field apart in a sentence of the check, which writes it like any other word. */
export function withNames(text: string, field: string): string {
  const name = quotable(field, 300);
  return quotable(text, 300)
    .split(' ')
    .map((word) => {
      const end = /[,;:.]$/.test(word) ? word.slice(-1) : '';
      return word.slice(0, word.length - end.length) === name ? `${code(name, 60)}${end}` : word;
    })
    .join(' ');
}
