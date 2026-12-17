import type { Severity } from '@bifrost/shared';
import { plural, listText, locationText } from './common';
import type { MigrationOperation } from '../types';
import type { TouchedMigration } from './migrationFiles';
import {
  describeOperation,
  destructiveEffect,
  isOpaque,
  isSqlOperation,
  operationSignature,
  restoredLater,
  typeFamily,
  type MigrationStep,
} from './migrationOperations';
import type { ReferenceIndex, ReferenceSearch, StorageReference } from './storageReferences';

/**
 * Judges one touched migration file. `failed` needs two concrete locations: the operation that
 * removes a name, and head code that still uses it. Everything weaker is a warning or unknown.
 */

export interface MigrationFinding {
  rule:
    | 'still_referenced'
    | 'destructive'
    | 'unreadable'
    | 'no_rollback'
    | 'existing_migration_changed';
  status: 'failed' | 'unknown' | 'warning';
  severity: Severity;
  message: string;
  line?: number;
  references: StorageReference[];
}

export interface FindingContext {
  repoKey: string;
  steps: readonly MigrationStep[];
  /** Migrations that existed at the base: databases in use have already run them. */
  deployed: ReadonlySet<string>;
  references: ReferenceIndex;
  /** The extractor reported part of this file as unsupported or unparsable. */
  unreadable: ReadonlySet<string>;
}

export function findingsForMigration(
  migration: TouchedMigration,
  ctx: FindingContext,
): MigrationFinding[] {
  const findings: MigrationFinding[] = [];
  const history = historyFinding(migration);
  if (history) findings.push(history);

  const { head, file } = migration;
  if (!head) {
    if (migration.edited !== 'removed') findings.push(unreadableFile(migration));
    return findings;
  }
  // The file itself is unchanged: its operations are not part of this pull request.
  if (migration.edited === 'down_removed') return findings;

  const alreadyInBase = new Set(migration.base?.operations.map(operationSignature) ?? []);
  for (const step of ctx.steps) {
    if (step.file !== file) continue;
    const finding = judgeOperation(step, alreadyInBase.has(operationSignature(step.op)), ctx);
    if (finding) findings.push(finding);
  }
  const hasOpaque = findings.some((f) => f.rule === 'unreadable');
  if (!hasOpaque && (head.operations.length === 0 || ctx.unreadable.has(file))) {
    findings.push({
      rule: 'unreadable',
      status: 'unknown',
      severity: 'medium',
      message:
        head.operations.length === 0
          ? 'No database operation could be recognised in this file, so its effect is not known.'
          : 'Part of this file could not be read, so it may do more than is listed here.',
      references: [],
    });
  }
  if (!head.hasDown) {
    findings.push({
      rule: 'no_rollback',
      status: 'warning',
      severity: 'medium',
      message: 'There is no down step, so a failed release cannot be rolled back with it.',
      references: [],
    });
  }
  return findings;
}

function unreadableFile(migration: TouchedMigration): MigrationFinding {
  return {
    rule: 'unreadable',
    status: 'unknown',
    severity: migration.recognition === 'unsupported' ? 'medium' : 'low',
    message:
      migration.recognition === 'unsupported'
        ? 'This migration is written in a way Bifröst cannot read, so its effect is not known.'
        : 'This script is in the migrations directory but was not recognised as a migration, so its effect is not known.',
    references: [],
  };
}

function historyFinding(migration: TouchedMigration): MigrationFinding | null {
  const message = historyText(migration);
  if (!message) return null;
  return {
    rule: 'existing_migration_changed',
    status: 'warning',
    severity: 'medium',
    message,
    references: [],
  };
}

function historyText({ edited, previousFile }: TouchedMigration): string | null {
  switch (edited) {
    case null:
      return null;
    case 'modified':
      return 'This migration already existed before the pull request. Databases that have run it will not pick up the edit; a new migration would reach them.';
    case 'renamed':
      return `This migration already existed${previousFile ? ` as ${previousFile}` : ''}. Most migration tools track files by name, so databases that have run it may run it again.`;
    case 'removed':
      return 'This migration existed before the pull request and is now deleted. Databases that have run it keep its changes; new databases will never get them.';
    case 'down_removed':
      return 'The rollback step of this existing migration is removed, so it can no longer be reversed.';
  }
}

function judgeOperation(
  step: MigrationStep,
  alreadyInBase: boolean,
  ctx: FindingContext,
): MigrationFinding | null {
  const { op } = step;
  if (isOpaque(op)) {
    return {
      rule: 'unreadable',
      status: 'unknown',
      severity: 'medium',
      message:
        op.kind === 'unknown'
          ? `Line ${op.line} runs an operation that could not be read, so its effect is not known.`
          : `Line ${op.line} removes or changes data, but which collection or field it targets is not visible in the code.`,
      line: op.line,
      references: [],
    };
  }
  const effect = destructiveEffect(op);
  if (!effect) return null;

  const what = `Line ${op.line} ${describeOperation(op)}`;
  const warning = (why: string, references: StorageReference[] = []): MigrationFinding => ({
    rule: 'destructive',
    status: 'warning',
    severity: 'medium',
    message: `${what}. ${why}`,
    line: op.line,
    references,
  });
  if (effect === 'data_loss') {
    return warning(
      op.kind === 'dropIndex'
        ? 'Queries that rely on it may become slow, and a unique index stops preventing duplicates.'
        : 'Existing values are deleted or overwritten, and a down step cannot bring them back.',
    );
  }

  const sql = isSqlOperation(op);
  const search: ReferenceSearch =
    effect === 'collection_gone'
      ? ctx.references.collection(op.collection!, sql)
      : ctx.references.field(op.collection!, op.field!, sql);
  if (search.references.length === 0) return warning(unreferencedText(op, search));

  const usedAt = usageText(search.references, ctx.repoKey);
  const isNew = !ctx.deployed.has(step.file);
  // A migration that databases have already run does not run again after this new one.
  const stepsToCome = isNew ? ctx.steps.filter((s) => !ctx.deployed.has(s.file)) : ctx.steps;
  if (restoredLater(step, stepsToCome)) {
    return warning(
      `A later step creates the same name again, so code that uses it still works (${usedAt}).`,
      search.references,
    );
  }
  if (alreadyInBase) {
    return warning(
      `This step was already in the migration before the pull request. Code uses the old name at ${usedAt}; check that this is intended.`,
      search.references,
    );
  }
  if (effect === 'type_changed') {
    return judgeTypeChange(step, search.references, ctx.repoKey, what, warning);
  }
  const misleading = restoredLater(step, ctx.steps)
    ? ' A migration with a later name creates it again, but it existed before this pull request, so databases that have run it will not run it again.'
    : '';
  return {
    rule: 'still_referenced',
    status: 'failed',
    severity: severityOfUse(search.references),
    message: `${what}, but code at the head commit still uses it: ${usedAt}.${misleading}${assumption(search.references)}`,
    line: op.line,
    references: search.references,
  };
}

/**
 * A type change is expected to stay referenced: that is the point of it. What matters is whether
 * the head code was updated with it, and the schema is the only place that says so.
 */
function judgeTypeChange(
  step: MigrationStep,
  references: StorageReference[],
  repoKey: string,
  what: string,
  warning: (why: string, references?: StorageReference[]) => MigrationFinding,
): MigrationFinding {
  const { op } = step;
  const usedAt = usageText(references, repoKey);
  const unknown = (why: string): MigrationFinding => ({
    rule: 'unreadable',
    status: 'unknown',
    severity: 'medium',
    message: `${what}, and code uses the field at ${usedAt}. ${why}, so whether that code still works is not known.`,
    line: op.line,
    references,
  });
  const failed = (proof: string): MigrationFinding => ({
    rule: 'still_referenced',
    status: 'failed',
    severity: 'high',
    message: `${what}, but ${proof}.${assumption(references)}`,
    line: op.line,
    references,
  });

  const wanted = typeFamily(op.to);
  if (!wanted) return unknown('The new type could not be read');
  const declared = references.filter((r) => r.kind === 'model');
  if (declared.length === 0) {
    return failed(`code still uses the field and nothing declares the new type: ${usedAt}`);
  }
  const readable = declared.filter((r) => typeFamily(r.declaredType) !== null);
  const outdated = readable.filter((r) => typeFamily(r.declaredType) !== wanted);
  if (outdated.length > 0) {
    return failed(
      `the model still declares ${outdated[0]!.declaredType}: ${usageText(outdated, repoKey)}`,
    );
  }
  if (readable.length === 0) return unknown('The type the model declares could not be compared');
  return warning(
    `The model already declares the new type (${usageText(readable, repoKey)}). Converting existing values can fail or lose precision.`,
    references,
  );
}

/** Code that reads or writes the name breaks at run time; a declaration alone loses data more quietly. */
const severityOfUse = (references: StorageReference[]): Severity =>
  references.some((r) => r.kind !== 'model' && r.confidence === 'static') ? 'critical' : 'high';

const assumption = (references: StorageReference[]): string =>
  references.every((r) => r.confidence === 'inferred')
    ? ' The other repository is matched by collection name, which assumes both use the same database.'
    : '';

function usageText(references: StorageReference[], homeRepoKey: string): string {
  const verb = { read: 'read', write: 'written', model: 'declared' } as const;
  const places = references.map(
    (r) => `${locationText(r.location, homeRepoKey)} (${verb[r.kind]})`,
  );
  return listText([...new Set(places)]);
}

function unreferencedText(op: MigrationOperation, search: ReferenceSearch): string {
  const effect = destructiveEffect(op);
  const subject = effect === 'collection_gone' ? 'collection' : 'field';
  const hidden = search.wholeDocumentAccesses;
  const blindSpot =
    hidden > 0
      ? ` ${plural(hidden, 'query', 'queries')} on this collection ${hidden === 1 ? 'does' : 'do'} not show which fields ${hidden === 1 ? 'it uses' : 'they use'}.`
      : '';
  const risk =
    effect === 'type_changed'
      ? 'Converting existing values can fail or lose precision.'
      : /rename/i.test(op.kind)
        ? 'An older version of the code that is still running during the release will look for the old name.'
        : 'The removed values cannot be brought back by a down step.';
  return `No use of this ${subject} was found in the connected code.${blindSpot} ${risk}`;
}
