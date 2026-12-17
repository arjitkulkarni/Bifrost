import type { ExplanationFacts } from '../facts';
import { quotable } from '../safeText';
import {
  noKnownReader,
  removedEndpoint,
  statedProblem,
  unansweredCall,
  unclearCall,
} from './contractCases';
import {
  affectedBy,
  matchedByPath,
  outsideReaders,
  proofs,
  whyTestsMissIt,
  type Contract,
} from './contractParts';
import { contractDetails } from './details';
import { effectOfMissing } from './effects';
import { plainPoint, type Point, type PointBuilder } from './point';
import { cite, code, distinctPlaces, joined, list, plain, shortList, spotIn, spots } from './words';

/**
 * Explains broken contracts between repositories. This file has the case Bifröst exists for: a
 * field disappears from a response while another repository still reads it.
 */

export const contractPoints: PointBuilder = (evidence, facts) => {
  const sameFields = new Map<string, Contract[]>();
  const points: Point[] = [];
  for (const item of evidence) {
    const { data: details } = contractDetails.safeParse(item.details);
    if (!details) {
      points.push(plainPoint(item));
      continue;
    }
    const contract = { evidence: item, details };
    const reads = removedReads(contract);
    if (!details.consumer || reads.length === 0) {
      points.push(otherPoint(contract, facts));
      continue;
    }
    // A list and a detail endpoint often share one type. One change breaks both and one fix
    // repairs both, so the reader gets one explanation.
    const key = JSON.stringify([
      details.consumer.repoKey,
      details.producer?.repoKey,
      reads.map((r) => lastName(r.field)).sort(),
      distinctPlaces(reads.flatMap((r) => r.locations)),
    ]);
    sameFields.set(key, [...(sameFields.get(key) ?? []), contract]);
  }
  return [...[...sameFields.values()].map((group) => removedFields(group, facts)), ...points];
};

function otherPoint(contract: Contract, facts: ExplanationFacts): Point {
  const { details } = contract;
  if (!details.consumer) return noKnownReader(contract);
  if (details.change === 'removed') return removedEndpoint(contract, facts);
  if (details.candidates.length > 0) return unclearCall(contract);
  if (!details.producer) return unansweredCall(contract);
  return details.findings.length > 0
    ? statedProblem(contract, facts)
    : plainPoint(contract.evidence);
}

const lastName = (field: string): string => field.split('.').at(-1) ?? field;

/** Fields that this pull request takes out of the response although the consumer uses them. */
const removedReads = ({ evidence, details }: Contract) =>
  details.missingReads.filter(
    ({ field, status }) =>
      evidence.status === 'failed' &&
      (status ?? 'failed') === 'failed' &&
      details.removedFields.some((gone) => field === gone || field.startsWith(`${gone}.`)),
  );

function removedFields(group: readonly Contract[], facts: ExplanationFacts): Point {
  const evidence = group.map((c) => c.evidence);
  const { details } = group[0]!;
  const reads = group.flatMap(removedReads);
  // `name` in one response and `items.name` in the other are the same field of one type.
  const short = group.length > 1 ? lastName : (field: string) => field;
  const names = [...new Set(reads.map((r) => short(r.field)))];
  const renames = new Map(details.possibleRenames.map((r) => [short(r.from), short(r.to)]));
  const isRenamed = names.every((name) => renames.has(name));
  const isOne = names.length === 1;
  const it = isOne ? 'it' : 'them';

  const fields = shortList(
    names.map((name) => code(name, 60)),
    4,
    'more fields',
  );
  const newFields = list(names.map((name) => code(renames.get(name) ?? name, 60)));
  const endpoints = shortList(
    group.map((c) => code(c.details.endpoint)),
    3,
    'more endpoints',
  );
  const places = distinctPlaces(reads.flatMap((r) => r.locations));
  const at = spots(places);
  const consumer = quotable(details.consumer!.repoKey);
  const producer = quotable(details.producer?.repoKey ?? facts.repoKey);
  const builtAt = details.producer ? spotIn(details.producer) : producer;
  // Both sides in one repository: whoever opened the pull request can change the reader as well.
  const isHere = details.consumer!.repoKey === facts.repoKey;
  const isOnlyDeclared = reads.every((r) => r.basis === 'declared_type');
  const reader = `${consumer} still ${isOnlyDeclared ? 'expects' : 'reads'}`;

  const keep = isRenamed
    ? `eep the old ${isOne ? 'field' : 'fields'} for now: let ${builtAt} return ${fields} next to ${newFields}, and remove ${it} once ${consumer} no longer reads ${it}.`
    : `eep the ${isOne ? 'field' : 'fields'} for now: let ${builtAt} return ${fields} until ${consumer} no longer reads ${it}.`;
  const fixes = isHere
    ? [
        `Change the readers in this pull request: use ${isRenamed ? newFields : `something other than ${fields}`} at ${at}.`,
        `Or k${keep}`,
      ]
    : [
        `K${keep}`,
        `Or change the reader first: let ${consumer} ${isRenamed ? `read ${newFields} and fall back to ${fields}` : `work without ${fields}`} at ${at}, release it, and merge this pull request after that.`,
      ];

  return {
    evidence,
    brief: plain(`${reader} ${fields}`),
    title: plain(`${reader} ${fields}, which this pull request removes`),
    lead: joined([
      `This pull request removes ${fields} from the ${group.length > 1 ? 'responses' : 'response'} of ${endpoints} ${cite(evidence)}, but ${reader} ${it} at ${at}`,
      effectOfMissing({ fields, isOne, ...affectedBy(group, places, facts) }),
    ]),
    more: [
      ...(isRenamed
        ? [
            `The ${isOne ? 'field looks' : 'fields look'} renamed: the response has ${newFields} now`,
          ]
        : []),
      `The response is built in ${builtAt}`,
      ...(isOnlyDeclared
        ? [`The type declared there requires ${fields}. No line that reads ${it} was found`]
        : []),
      ...(isHere ? [] : [whyTestsMissIt(producer, consumer, facts)]),
      ...matchedByPath(group),
    ],
    fixes,
    plan: [
      isHere
        ? `Change the code at ${at} in this pull request ${cite(evidence)}.`
        : `Let ${producer} keep returning ${fields}${isRenamed ? ` next to ${newFields}` : ''} ${cite(evidence)}.`,
    ],
    later: isHere
      ? []
      : [
          `After the release, move ${consumer} to ${isRenamed ? newFields : `code that works without ${fields}`} and release that too.`,
          `Only then remove ${fields} from ${producer}, in a pull request of its own.`,
        ],
    proof: proofs(group, endpoints),
    questions: [outsideReaders(`read ${fields} from ${endpoints}`)],
    places,
  };
}
