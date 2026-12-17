import type { EvidenceCategory } from '@bifrost/shared';
import type { EvidenceFact } from '../facts';
import { dataText, quotable } from '../safeText';
import { runnerDetails, type RunnerDetails } from './details';
import { plainPoint, proofOf, type Point, type PointBuilder } from './point';
import { capital, cite, code, joined, plural, type Place } from './words';

/** Explains commands that were run for the commit and failed: tests, type check, build, migrations. */

export const runnerPoints: PointBuilder = (evidence) => evidence.map(runnerPoint);

const SUBJECT: Partial<Record<EvidenceCategory, string>> = {
  tests: 'the unit tests',
  integration: 'the integration tests',
  typecheck: 'the type check',
  build: 'the build',
  database_migration: 'the test run of the migration',
};

/** The repository a check ran for. Its key is `runner:<repository>:<kind>`. */
export const repositoryOf = ({ source, key }: EvidenceFact): string =>
  source?.repoKey ?? (key.startsWith('runner:') ? (key.split(':')[1] ?? '') : '');

/** "the unit tests of acme/customer-api"; null when no command is behind the evidence. */
export function subjectOf(evidence: EvidenceFact): string | null {
  const subject = evidence.executor === 'runner' ? SUBJECT[evidence.category] : undefined;
  if (!subject) return null;
  const repository = repositoryOf(evidence);
  return repository ? `${subject} of ${quotable(repository)}` : subject;
}

export function runnerPoint(evidence: EvidenceFact): Point {
  const { data: details } = runnerDetails.safeParse(evidence.details);
  const subject = subjectOf(evidence);
  if (!details || !subject) return plainPoint(evidence);

  const isTest = evidence.category === 'tests' || evidence.category === 'integration';
  const repository = quotable(repositoryOf(evidence));
  const proof = proofOf(evidence);
  const base = {
    evidence: [evidence],
    proof: proof.length > 0 ? proof : [`Run ${code(details.command, 160)} in ${repository}.`],
    questions: [],
    places: details.failures.flatMap((f): Place[] =>
      f.file ? [{ repoKey: repositoryOf(evidence), file: f.file, line: f.line }] : [],
    ),
  };

  // Without an exit code the program was stopped or never started, so there is no verdict on the code.
  if (details.exitCode === undefined && details.failures.length === 0) {
    const what = `${subject} did not finish`;
    return {
      ...base,
      brief: what,
      title: capital(what),
      lead: joined([`${capital(what)} ${cite([evidence])}`, quotable(evidence.summary, 600)]),
      more: excerpt(details),
      fixes: [
        `Run ${code(details.command, 160)} in ${repository}, and look at what it waits for.`,
        'Or give the check more time with timeoutSeconds in bifrost.config.json, if it is only slow.',
      ],
      plan: [`Find out why ${subject} did not finish ${cite([evidence])}.`],
    };
  }

  const what =
    isTest && details.failed
      ? `${countOf(details.failed, details.total, evidence.category)} of ${repository} ${details.failed === 1 ? 'fails' : 'fail'}`
      : `${subject} ${isTest ? 'fail' : 'fails'}`;

  return {
    ...base,
    brief: what,
    title: capital(what),
    lead: joined([`${capital(what)} ${cite([evidence])}`, ...failureTexts(details, isTest)]),
    more: [
      ...(isTest ? [] : excerpt(details)),
      ...(details.failures.length > 2
        ? [
            `${plural(details.failures.length - 2, 'more failing test')} ${details.failures.length === 3 ? 'is' : 'are'} listed in the evidence`,
          ]
        : []),
    ],
    fixes: fixesFor(evidence.category, details, repository),
    plan: [`Get ${subject} to pass ${cite([evidence])}.`],
  };
}

/** "3 of 47 unit tests". */
function countOf(failed: number, total: number | undefined, category: EvidenceCategory): string {
  const kind = category === 'tests' ? 'unit test' : 'integration test';
  return total ? `${failed} of ${plural(total, kind)}` : plural(failed, kind);
}

/** What a test reported, without the stack below it. The place is already known. */
export const failureMessage = (message: string | undefined, max: number): string => {
  const lines = (message ?? '').slice(0, 4_000).split('\n');
  return dataText(
    lines
      .filter((line) => line.trim() && !/^\s*at\s/.test(line))
      .slice(0, 2)
      .join(' '),
    max,
  );
};

/** The first two failures say more than any count. Names and messages are output of the repository. */
const failureTexts = ({ failures }: RunnerDetails, isTest: boolean): string[] =>
  failures.slice(0, 2).map((f) => {
    const where = f.file ? ` in ${code(f.line ? `${f.file}:${f.line}` : f.file, 160)}` : '';
    const message = failureMessage(f.message, 200);
    return `${isTest ? 'The test ' : ''}${code(f.name, 160)}${where} ${message ? `reports ${code(message, 200)}` : 'fails'}`;
  });

/** Many tools print the lines around an error. They are source code and say little on their own. */
const SOURCE_LINE = /^(?:>\s*)?\d*\s*\|/;

/** The line of the output that names the error, so nobody has to open the log for it. */
export function tellingLine({ logExcerpt }: Pick<RunnerDetails, 'logExcerpt'>): string | null {
  const lines = (logExcerpt ?? '')
    .slice(0, 8_000)
    .split('\n')
    .map((line) => dataText(line, 240))
    .filter((line) => line && !SOURCE_LINE.test(line));
  return lines.find((line) => /\b(?:error|failed|exception)\b/i.test(line)) ?? lines.at(-1) ?? null;
}

function excerpt(details: RunnerDetails): string[] {
  const line = details.failures.length === 0 ? tellingLine(details) : null;
  return line ? [`The output says ${code(line, 240)}`] : [];
}

function fixesFor(
  category: EvidenceCategory,
  details: RunnerDetails,
  repository: string,
): string[] {
  const command = code(details.command, 160);
  switch (category) {
    case 'tests':
    case 'integration':
      return [
        'Correct the code so that the failing tests pass again.',
        'Or, if the new behaviour is intended, change the tests in this pull request and say why in its description.',
      ];
    case 'typecheck':
      return [
        `Run ${command} in ${repository}, and start with the first error. Later ones often follow from it.`,
      ];
    case 'build':
      return [
        `Run ${command} in ${repository}, and correct what stops it. Without a build there is nothing to release.`,
      ];
    default:
      return [
        'Correct the migration so that it runs up, down and up again on a test database.',
        'Or take it out of this pull request, and release the code in a form that works without it.',
      ];
  }
}
