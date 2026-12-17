import type { EvidenceFact, ExplanationFacts } from '../facts';
import { quotable } from '../safeText';
import { migrationDetails, schemaDetails, type MigrationDetails } from './details';
import { plainPoint, proofOf, type Point, type PointBuilder } from './point';
import { runnerPoint } from './runs';
import { cite, code, distinctPlaces, joined, spots } from './words';

/** Explains changes to stored data: what a migration takes away, who still needs it, how to do it safely. */

export const migrationPoints: PointBuilder = (evidence, facts) =>
  evidence.map((item) => {
    if (item.executor === 'runner') return runnerPoint(item);
    const { data: migration } = migrationDetails.safeParse(item.details);
    if (migration && migration.findings.length > 0) return migrationPoint(item, migration, facts);
    const { data: schema } = schemaDetails.safeParse(item.details);
    return schema ? schemaPoint(item, schema.collection) : plainPoint(item);
  });

type Finding = MigrationDetails['findings'][number];
type Operation = MigrationDetails['operations'][number];

interface Advice {
  brief: string;
  fixes: string[];
  questions: string[];
}

function migrationPoint(
  evidence: EvidenceFact,
  details: MigrationDetails,
  facts: ExplanationFacts,
): Point {
  const name = details.file.split('/').pop() ?? details.file;
  // The finding that decided the status explains it; the others follow.
  const findings = [
    ...details.findings.filter((f) => f.status === evidence.status),
    ...details.findings.filter((f) => f.status !== evidence.status),
  ];
  const advice = findings.map((f) =>
    adviceFor(
      f,
      details.operations.find((o) => o.line !== undefined && o.line === f.line),
    ),
  );
  const [main, ...others] = advice as [Advice, ...Advice[]];
  const repoKey = evidence.source?.repoKey ?? facts.repoKey;
  const executed = facts.evidence.find(
    (e) =>
      e.executor === 'runner' &&
      e.category === 'database_migration' &&
      e.status === 'passed' &&
      e.source?.repoKey === repoKey,
  );

  return {
    evidence: [evidence],
    brief: main.brief,
    title: quotable(evidence.title, 180),
    lead: joined([
      `The migration ${code(name)} changes stored data ${cite([evidence])}`,
      ...findings.slice(0, 2).map((f) => quotable(f.message, 600)),
    ]),
    more: [
      ...findings.slice(2, 4).map((f) => quotable(f.message, 400)),
      ...(findings.length > 4 ? [`The evidence lists ${findings.length - 4} more`] : []),
      executed
        ? `It also ran on a test database without an error ${cite([executed])}`
        : 'It was only read for this, not run',
    ],
    fixes: [...main.fixes, ...others.flatMap((a) => a.fixes.slice(0, 1))],
    plan: [`${code(name)} ${cite([evidence])}: ${main.fixes[0]!}`],
    proof: proofOf(evidence),
    questions: advice.flatMap((a) => a.questions),
    places: distinctPlaces([
      ...findings.flatMap((f) => f.references),
      ...findings.flatMap((f) =>
        f.line === undefined ? [] : [{ repoKey, file: details.file, line: f.line }],
      ),
    ]),
  };
}

function adviceFor(finding: Finding, operation: Operation | undefined): Advice {
  const target =
    operation?.collection &&
    code([operation.collection, operation.field].filter(Boolean).join('.'), 80);
  const isRename = /rename/i.test(operation?.kind ?? '');
  switch (finding.rule) {
    case 'still_referenced':
      return {
        brief: 'a migration removes data that code still uses',
        fixes: [
          `Change the code at ${spots(finding.references)} in this pull request, so that nothing uses the old form once the migration has run.`,
          'Or split it into two releases: let the code work with both forms first, and remove the old one in a later pull request.',
        ],
        questions: [],
      };
    case 'destructive':
      if (operation?.kind === 'dropIndex') {
        return {
          brief: 'a migration removes a database index',
          fixes: ['Check which queries use this index, and remove it only when none needs it.'],
          questions: ['Which queries get slower without this index?'],
        };
      }
      return isRename
        ? {
            brief: 'a migration renames stored data',
            fixes: [
              `Split it into two releases: copy ${target ?? 'the values'} to the new name first and keep both, then remove the old name when no older version is running any more.`,
              'Or run the migration while no older version of the code is serving requests, and plan the short interruption.',
            ],
            questions: ['Is an older version of the code still running while this migration runs?'],
          }
        : {
            brief: 'a migration changes or removes stored data',
            fixes: [
              `Back up ${target ?? 'the data'} right before the migration runs, because a down step cannot bring old values back.`,
              'Or only stop using the data in this release, and remove it in a later one.',
            ],
            questions: [
              `Is there a backup of ${target ?? 'the data'} that this migration changes?`,
            ],
          };
    case 'no_rollback':
      return {
        brief: 'a migration cannot be undone',
        fixes: [
          'Add a down step that undoes the migration, and try it on a copy of the data.',
          'Or write down how to go back without one, for example from a backup.',
        ],
        questions: ['How do you go back if the release fails after this migration?'],
      };
    case 'existing_migration_changed':
      return {
        brief: 'a migration that existed before was changed',
        fixes: [
          'Leave the existing migration as it was, and put the change into a new one.',
          'Or make sure that it has not run on any database yet.',
        ],
        questions: ['On which databases has the existing migration already run?'],
      };
    default:
      return {
        brief: 'the effect of a migration is not known',
        fixes: ['Read the migration by hand, and run it on a copy of the data before the release.'],
        questions: [],
      };
  }
}

/** A changed model without a migration: documents stored earlier keep the old form. */
function schemaPoint(evidence: EvidenceFact, collection: string): Point {
  const stored = code(collection, 80);
  return {
    ...plainPoint(evidence),
    brief: `documents already stored in ${quotable(collection, 80)} may not fit the new schema`,
    fixes: [
      `Add a migration that brings the documents stored in ${stored} into the new form.`,
      'Or let the code read the old form as well, for example through a default value.',
    ],
    plan: [`Decide what happens to the documents already stored in ${stored} ${cite([evidence])}.`],
    questions: [`What do documents look like that were stored in ${stored} before this change?`],
  };
}
