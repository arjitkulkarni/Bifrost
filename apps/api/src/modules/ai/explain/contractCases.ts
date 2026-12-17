import type { ExplanationFacts } from '../facts';
import { quotable } from '../safeText';
import {
  affectedBy,
  matchedByPath,
  outsideReaders,
  proofs,
  whyTestsMissIt,
  withNames,
  type Contract,
} from './contractParts';
import { effectOfMissing, peopleOf } from './effects';
import { proofOf, type Point } from './point';
import { cite, code, distinctPlaces, joined, list, plain, shortList, spotIn, spots } from './words';

/** Contract problems other than a removed field: types, new reads, endpoints, unclear calls. */

/** Both sides were compared, and the check says what does not fit. */
export function statedProblem(contract: Contract, facts: ExplanationFacts): Point {
  const { evidence, details } = contract;
  const stated = details.findings.filter((f) => f.status === evidence.status);
  const findings = stated.length > 0 ? stated : details.findings;
  const names = [...new Set(findings.map((f) => f.field))].filter((f) => f !== '(root)');
  const fields =
    names.length > 0
      ? shortList(
          names.map((name) => code(name, 60)),
          4,
          'more fields',
        )
      : 'the response';
  const endpoint = code(details.endpoint);
  const found = distinctPlaces(findings.flatMap((f) => f.locations));
  const places = found.length > 0 ? found : [details.consumer!];
  const at = spots(places);
  const consumer = quotable(details.consumer!.repoKey);
  const producer = details.producer!;
  const isReaderHere =
    details.consumer!.repoKey === facts.repoKey && producer.repoKey !== facts.repoKey;
  const isMissing = details.missingReads.some((r) => names.includes(r.field));
  const types = details.typeChanges.filter((t) => names.includes(t.field)).slice(0, 3);
  const title = quotable(evidence.title, 180);
  const fixes = waysToAgree({ isReaderHere, isType: types.length > 0 });

  function waysToAgree(kind: { isReaderHere: boolean; isType: boolean }): string[] {
    if (kind.isReaderHere) {
      return [
        `Let ${spotIn(producer)} return ${fields} first, release it, and merge this pull request after that.`,
        `Or change the code at ${at} so that it works with what ${endpoint} returns today.`,
      ];
    }
    return kind.isType
      ? [
          `Keep ${fields} as it was and return the new form under another name, until ${consumer} has moved to it.`,
          `Or change the reader first: let ${consumer} accept the old and the new form at ${at}, release it, and merge this pull request after that.`,
        ]
      : [
          `Keep the answer of ${endpoint} as it was (${spotIn(producer)}) until ${consumer} copes with the change.`,
          `Or change the reader first: adapt ${consumer} at ${at}, release it, and merge this pull request after that.`,
        ];
  }

  return {
    evidence: [evidence],
    brief: isMissing
      ? plain(`${endpoint} does not return ${fields}`)
      : types.length > 0
        ? plain(`the type of ${fields} changed, and ${consumer} relies on the old one`)
        : title,
    title,
    lead: joined([
      ...findings.slice(0, 3).map((f) => withNames(f.text, f.field)),
      `The endpoint is ${endpoint} of ${quotable(producer.repoKey)}, and ${isReaderHere ? 'the code that needs it is' : `${consumer} uses it`} at ${at} ${cite([evidence])}`,
      evidence.status === 'failed'
        ? effectOfMissing({
            fields,
            isOne: names.length <= 1,
            isWrongForm: types.length > 0,
            ...affectedBy([contract], places, facts),
          })
        : 'That is no proof that something breaks, but somebody should look at these lines once',
    ]),
    more: [
      ...types.map(
        (t) => `${code(t.field, 60)} was ${code(t.from, 100)} and is ${code(t.to, 100)} now`,
      ),
      `The response is built in ${spotIn(producer)}`,
      ...(findings.length > 3 ? [`The evidence lists ${findings.length - 3} more`] : []),
      ...matchedByPath([contract]),
    ],
    fixes,
    plan: [fixes[0]!.replace(/\.$/, ` ${cite([evidence])}.`)],
    proof: proofs([contract], endpoint),
    questions: isReaderHere ? [] : [outsideReaders(`use ${fields} of ${endpoint}`)],
    places,
  };
}

export function removedEndpoint(contract: Contract, facts: ExplanationFacts): Point {
  const { evidence, details } = contract;
  const endpoint = code(details.endpoint);
  const successor = details.possibleRenames[0] && code(details.possibleRenames[0].to);
  const consumer = quotable(details.consumer!.repoKey);
  const producer = quotable(details.producer?.repoKey ?? facts.repoKey);
  // The old route line is gone in this commit, so only the callers are worth opening.
  const calls = distinctPlaces([details.consumer!, ...details.consumers]);
  const at = spots(calls);
  const who = peopleOf(affectedBy([contract], calls, facts));
  const effect = who.isScreen
    ? `people using ${who.name} cannot use what depends on them`
    : `what ${who.name} does with them fails`;

  return {
    evidence: [evidence],
    brief: plain(`${consumer} still calls ${endpoint}`),
    title: plain(`${consumer} still calls ${endpoint}, which this pull request removes`),
    lead: joined([
      `This pull request removes ${endpoint} ${cite([evidence])}, but ${consumer} still calls it at ${at}`,
      `After the release these calls no longer get their answer, and ${effect}`,
    ]),
    more: [
      ...(successor ? [`${successor} looks like the new address`] : []),
      whyTestsMissIt(producer, consumer, facts),
      ...matchedByPath([contract]),
    ],
    fixes: [
      `Keep ${endpoint} in ${producer}${successor ? ` next to ${successor}` : ''} until ${consumer} no longer calls it.`,
      successor
        ? `Or change the caller first: let ${consumer} call ${successor} at ${at}, release it, and merge this pull request after that.`
        : `Or remove the call from ${consumer} first, at ${at}, release that, and merge this pull request after it.`,
    ],
    plan: [`Put ${endpoint} back for now ${cite([evidence])}.`],
    later: [
      `After the release, let ${consumer} ${successor ? `call ${successor}` : `work without ${endpoint}`} and release that too.`,
      `Only then remove ${endpoint} from ${producer}, in a pull request of its own.`,
    ],
    proof: proofs([contract], endpoint),
    questions: [outsideReaders(`call ${endpoint}`)],
    places: calls,
  };
}

export function unansweredCall({ evidence, details }: Contract): Point {
  const endpoint = code(details.endpoint);
  const places = [details.consumer!];
  const methods = details.servedMethods.map((m) => code(m, 12));
  return {
    evidence: [evidence],
    brief: plain(`no connected repository answers ${endpoint}`),
    title: plain(`No connected repository answers ${endpoint}`),
    lead: joined([
      `This pull request calls ${endpoint} at ${spots(places)}, and no connected repository answers it ${cite([evidence])}`,
      methods.length > 0
        ? `The path exists, but only for ${list(methods)}`
        : 'Either the path is wrong, or it belongs to a service that Bifröst does not know',
    ]),
    more: [],
    fixes: [
      methods.length > 0
        ? `Check the method of the call. The path answers ${list(methods)}.`
        : 'Check the path of the call against the service that should answer it.',
      'If the call is right, connect the repository of that service, so that both sides can be compared.',
    ],
    plan: [`Find out which service answers ${endpoint} ${cite([evidence])}.`],
    proof: proofOf(evidence),
    questions: [`Is the service that answers ${endpoint} already released?`],
    places,
  };
}

export function unclearCall({ evidence, details }: Contract): Point {
  const call = code(details.endpoint);
  const places = [details.consumer!];
  const candidates = shortList(
    details.candidates.map((c) => code(c)),
    3,
    'more endpoints',
  );
  return {
    evidence: [evidence],
    brief: plain(`it is not clear which endpoint answers ${call}`),
    title: plain(`It is not clear which endpoint answers ${call}`),
    lead: joined([
      `${quotable(details.consumer!.repoKey)} calls ${call} at ${spots(places)}, and the code does not show which endpoint answers ${cite([evidence])}`,
      `It could be ${candidates}. The fields on both sides were therefore not compared`,
    ]),
    more: [],
    fixes: [
      'Look up which service answers this call, and compare the fields it reads with what that service returns.',
    ],
    plan: [`Compare the fields of ${call} by hand ${cite([evidence])}.`],
    proof: proofOf(evidence),
    questions: [],
    places,
  };
}

export function noKnownReader({ evidence, details }: Contract): Point {
  const endpoint = code(details.endpoint);
  const gone = details.removedFields.map((f) => code(f, 60));
  const change =
    details.change === 'removed'
      ? `This pull request removes ${endpoint}`
      : gone.length > 0
        ? `This pull request removes ${shortList(gone, 4, 'more fields')} from the response of ${endpoint}`
        : `This pull request changes the response of ${endpoint}`;
  return {
    evidence: [evidence],
    brief: plain(`${endpoint} changes, and nobody is known to use it`),
    title: plain(`${endpoint} changes, and no connected repository is known to use it`),
    lead: joined([
      `${change} ${cite([evidence])}`,
      'No connected repository uses it. There may still be others, for example an app or a partner',
    ]),
    more: details.producer ? [`It is served by ${spotIn(details.producer)}`] : [],
    fixes: [
      `Look in the access logs of the service whether ${endpoint} is still called, and by whom.`,
      'If somebody uses it, keep the old form until they have moved, or connect their repository so that Bifröst checks it.',
    ],
    plan: [`Make sure that nobody else depends on ${endpoint} ${cite([evidence])}.`],
    proof: proofOf(evidence),
    questions: [`Who else uses ${endpoint}?`],
    places: details.change === 'removed' || !details.producer ? [] : [details.producer],
  };
}
