import { MISSING_STATUSES } from '@bifrost/shared';
import { EvidenceRecord, type IEvidenceRecord, type IRiskAssessment } from '../../db/models';
import { isReady } from './current';

/**
 * What keeps a pull request from being ready, as keys that mean the same in every run of it.
 *
 * An override accepts the problems that were known when it was given. Storing them by key is what
 * makes it stop counting as soon as something else turns up. Evidence ids would not do: E-005 can be
 * another check in the next run.
 *
 *   <evidence key>                a check that failed and is behind a failed gate
 *   part:<evidence key>:<part>    one of the things it found, see partsOf
 *   missing:<evidence key>        a check without a result
 *   gate:<gate id>                a failed gate that names no evidence
 *   policy:score                  the score alone blocks
 *   policy:score:<one of these>   a failed check that adds to this score
 *   policy:no_proof               nothing is known to be missing, and yet no check gave a result
 *
 * Failed and missing are kept apart on purpose. Somebody who accepts that the tests did not run has
 * not accepted that they fail, and both have the same evidence key.
 */

const MISSING = 'missing:';
const SCORE = 'policy:score';
const NO_PROOF = 'policy:no_proof';

export type AssessmentForProblems = Pick<
  IRiskAssessment,
  'organizationId' | 'validationRunId' | 'decision' | 'gates' | 'missingRequired'
>;
export type EvidenceForProblems = Pick<
  IEvidenceRecord,
  'evidenceId' | 'key' | 'status' | 'details'
>;

const citedEvidence = (assessment: AssessmentForProblems): string[] => [
  ...new Set([
    ...assessment.gates.filter((gate) => !gate.passed).flatMap((gate) => gate.evidenceIds),
    ...assessment.missingRequired,
  ]),
];

/** A decision that is not ready always has at least one problem, so no override covers it by chance. */
export function problemsOf(
  assessment: AssessmentForProblems,
  evidence: readonly EvidenceForProblems[],
): string[] {
  if (isReady(assessment.decision)) return [];
  const records = new Map(evidence.map((e) => [e.evidenceId, e]));
  const missing = new Set(assessment.missingRequired);
  const problems: string[] = [];
  for (const id of citedEvidence(assessment)) {
    const record = records.get(id);
    // Without its record the check cannot be named, and the name must not fit a check of another run.
    const key = record?.key ?? `evidence:${String(assessment.validationRunId)}:${id}`;
    if (missing.has(id) || (record && MISSING_STATUSES.has(record.status))) {
      problems.push(MISSING + key);
    } else {
      problems.push(...(record ? failureOf(record) : [key]));
    }
  }
  const failedGates = assessment.gates.filter((gate) => !gate.passed);
  for (const gate of failedGates) {
    if (gate.evidenceIds.length === 0) problems.push(`gate:${gate.gateId}`);
  }
  if (assessment.decision === 'BLOCKED' && failedGates.length === 0) {
    // The score sums everything up. Alone it would also accept whatever fails in a later run.
    const failures = evidence.filter((e) => e.status === 'failed').flatMap(failureOf);
    problems.push(SCORE, ...failures.map((failure) => `${SCORE}:${failure}`));
  }
  if (problems.length === 0) problems.push(NO_PROOF);
  return [...new Set(problems)];
}

const failureOf = (record: EvidenceForProblems): string[] => [
  record.key,
  ...partsOf(record).map((part) => `part:${record.key}:${part}`),
];

/**
 * One check can find several things that fail on their own: fields that a file reads from an
 * endpoint, tests, credentials, environments without the variable, routes of the preview. There can
 * be more of them in the next run of the same commit, because another repository or the environment
 * has changed, or because a file could be read this time. Whoever accepted that the web app loses
 * `name` has not accepted that it loses `email` too.
 */
function partsOf({ details }: EvidenceForProblems): string[] {
  const { findings, failures, failed, missingIn, routes } = details ?? {};
  const tests = rowsOf(failures);
  return [
    ...rowsOf(findings)
      // The secret scan lists nothing but failures and gives them no status.
      .filter((finding) => (finding.status ?? 'failed') === 'failed')
      .flatMap((finding) => {
        const what = nameOf(finding.field, finding.file, finding.line, finding.rule);
        const users = rowsOf(finding.references).map((place) => nameOf(what, place.repoKey));
        return users.length === 0 ? [what] : users;
      }),
    ...tests.map((test) => nameOf(test.file, test.name)),
    // Long lists are cut, and then the number is all there is to tell that it got worse.
    ...(Number(failed) > tests.length ? [`${Number(failed)} failed tests`] : []),
    ...(Array.isArray(missingIn) ? missingIn.map((environment) => nameOf(environment)) : []),
    ...rowsOf(routes)
      .filter((route) => route.error)
      .map((route) => nameOf(route.path)),
  ];
}

/** Details are an open record, so nothing about their form is certain. */
const rowsOf = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value) ? value.filter((row) => typeof row === 'object' && row !== null) : [];
const nameOf = (...words: unknown[]): string =>
  words.filter((word) => typeof word === 'string' || typeof word === 'number').join(' ');

/** The same, with the evidence read from the run the assessment belongs to. */
export async function loadProblems(assessment: AssessmentForProblems): Promise<string[]> {
  if (isReady(assessment.decision)) return [];
  const evidence = await EvidenceRecord.find({
    organizationId: assessment.organizationId,
    validationRunId: assessment.validationRunId,
    $or: [{ evidenceId: { $in: citedEvidence(assessment) } }, { status: 'failed' }],
  })
    .select('evidenceId key status details')
    .lean<EvidenceForProblems[]>();
  return problemsOf(assessment, evidence);
}

/**
 * Whether everything that stands in the way now was accepted. A check that was accepted as failed is
 * also accepted without a result, which is the lesser problem. The reverse does not hold.
 */
export function coversProblems(accepted: readonly string[], problems: readonly string[]): boolean {
  const known = new Set(accepted);
  return problems.every(
    (problem) =>
      known.has(problem) ||
      (problem.startsWith(MISSING) && known.has(problem.slice(MISSING.length))),
  );
}
