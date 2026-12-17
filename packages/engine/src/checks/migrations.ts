import { nodeId, SEVERITY_RANK, type EvidenceDraft, type Severity } from '@bifrost/shared';
import type { FileChange, RepoModel } from '../types';
import { toPosix } from '../util/paths';
import { compareText, findRepo, listText, MAX_DETAIL_ITEMS, sortedUnique } from './common';
import {
  filesWithDiagnostic,
  touchedMigrations,
  UNREADABLE_CODES,
  type TouchedMigration,
} from './migrationFiles';
import { findingsForMigration, type MigrationFinding } from './migrationFindings';
import { describeOperation, migrationSteps } from './migrationOperations';
import { schemaChangeEvidence } from './schemaEvidence';
import { indexReferences } from './storageReferences';

/**
 * Static migration check. Reads the migrations a pull request touches and compares what they
 * remove with what the head code of every connected repository still uses.
 *
 * Nothing is executed here: the best possible result is "read and found no problem", and the
 * evidence says so. Proof that a migration runs comes from the runner's up/down check.
 */

export interface MigrationCheckInput {
  base: RepoModel[];
  head: RepoModel[];
  changes: FileChange[];
  prRepoKey: string;
  baseSha: string;
  headSha: string;
}

/** Most urgent first. A proven break outranks missing knowledge, which outranks a caution. */
const STATUS_ORDER = ['failed', 'unknown', 'warning'] as const;
const MAX_SUMMARY_FINDINGS = 4;
const NOT_EXECUTED = 'The migration was read, not executed.';

export function analyzeMigrations(input: MigrationCheckInput): EvidenceDraft[] {
  const base = findRepo(input.base, input.prRepoKey);
  const head = findRepo(input.head, input.prRepoKey);
  if (!head) return [];
  const touched = touchedMigrations({ ...input, base, head });

  const drafts = schemaChangeEvidence({ ...input, base, head, touched });
  if (touched.length > 0) {
    const context = {
      repoKey: input.prRepoKey,
      steps: migrationSteps(head.migrations),
      deployed: new Set((base?.migrations ?? []).map((m) => toPosix(m.file))),
      references: indexReferences(input.head, input.prRepoKey),
      unreadable: filesWithDiagnostic(head, UNREADABLE_CODES),
    };
    for (const migration of touched) {
      const findings = findingsForMigration(migration, context);
      drafts.push(migrationEvidence(migration, findings, head, input));
    }
  }
  return drafts.sort((a, b) => compareText(a.key, b.key));
}

function migrationEvidence(
  migration: TouchedMigration,
  findings: MigrationFinding[],
  head: RepoModel,
  input: MigrationCheckInput,
): EvidenceDraft {
  const { file } = migration;
  const { prRepoKey, baseSha, headSha } = input;
  const status = STATUS_ORDER.find((s) => findings.some((f) => f.status === s)) ?? 'passed';
  const deciding = findings.filter((f) => f.status === status);
  const operations = (migration.head ?? migration.base)?.operations ?? [];
  const line = deciding.find((f) => f.line !== undefined)?.line ?? migration.head?.location.line;

  return {
    key: `migration:${prRepoKey}/${file}`,
    category: 'database_migration',
    checkName: 'Migration review',
    status,
    severity: strongest(deciding.map((f) => f.severity)),
    // A changed migration whose effect is unknown is missing proof. A script that may not be a
    // migration at all should not hold up the decision.
    required:
      status === 'failed' || (status === 'unknown' && migration.recognition !== 'unrecognised'),
    title: titleFor(status, deciding, file),
    summary:
      status === 'passed'
        ? `The migration ${listText(sortedUnique(operations.map(describeOperation)))}. It removes no field or collection, and it has a down step. ${NOT_EXECUTED} This check does not show whether it runs.`
        : problemSummary([...deciding, ...findings.filter((f) => f.status !== status)]),
    executor: 'static',
    source: {
      repoKey: prRepoKey,
      file,
      ...(line === undefined ? {} : { line }),
      baseSha,
      headSha,
    },
    details: detailsFor(migration, findings),
    relatedNodeIds: relatedNodes(migration, findings, prRepoKey),
    ...(migration.edited === 'removed' ? {} : { reproduce: reproduceFor(file, head) }),
  };
}

function problemSummary(findings: MigrationFinding[]): string {
  const rest = findings.length - MAX_SUMMARY_FINDINGS;
  return [
    ...findings.slice(0, MAX_SUMMARY_FINDINGS).map((f) => f.message),
    ...(rest > 0 ? [`The details list ${rest} more.`] : []),
    NOT_EXECUTED,
  ].join(' ');
}

function detailsFor(migration: TouchedMigration, findings: MigrationFinding[]) {
  const operations = (migration.head ?? migration.base)?.operations ?? [];
  return {
    executed: false,
    file: migration.file,
    changeKind: migration.edited ?? 'added',
    ...(migration.previousFile ? { previousFile: migration.previousFile } : {}),
    hasDown: migration.head?.hasDown ?? null,
    // Raw statements (`op.detail`) stay out: they can hold credentials or customer data.
    operations: operations.slice(0, MAX_DETAIL_ITEMS).map((op) => ({
      kind: op.kind,
      ...(op.collection === undefined ? {} : { collection: op.collection }),
      ...(op.field === undefined ? {} : { field: op.field }),
      ...(op.to === undefined ? {} : { to: op.to }),
      destructive: op.destructive,
      line: op.line,
    })),
    operationsTotal: operations.length,
    findings: findings.slice(0, MAX_DETAIL_ITEMS).map((f) => ({
      rule: f.rule,
      status: f.status,
      severity: f.severity,
      message: f.message,
      ...(f.line === undefined ? {} : { line: f.line }),
      references: f.references.slice(0, MAX_DETAIL_ITEMS).map((r) => ({
        kind: r.kind,
        repoKey: r.location.repoKey,
        file: r.location.file,
        line: r.location.line,
        ...(r.field === undefined ? {} : { field: r.field }),
        ...(r.modelName === undefined ? {} : { model: r.modelName }),
        confidence: r.confidence,
      })),
      referencesTotal: f.references.length,
    })),
    findingsTotal: findings.length,
  };
}

function relatedNodes(
  migration: TouchedMigration,
  findings: MigrationFinding[],
  repoKey: string,
): string[] {
  const ids = [nodeId.migration(repoKey, migration.file)];
  for (const op of (migration.head ?? migration.base)?.operations ?? []) {
    if (op.collection) ids.push(nodeId.collection(op.collection));
    if (op.kind === 'renameCollection' && op.to) ids.push(nodeId.collection(op.to));
  }
  for (const { references } of findings) {
    for (const { location } of references) {
      ids.push(nodeId.module(location.repoKey, toPosix(location.file)));
    }
  }
  return sortedUnique(ids);
}

function reproduceFor(file: string, head: RepoModel): EvidenceDraft['reproduce'] {
  const command = head.config?.checks.migrateUp?.command;
  return command
    ? {
        command,
        description: `Run ${file} against a disposable copy of the database, then run its down step.`,
      }
    : { description: `Open ${file} and compare its steps with the code that uses the same data.` };
}

const strongest = (severities: Severity[]): Severity =>
  severities.reduce<Severity>((a, b) => (SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a), 'info');

function titleFor(
  status: EvidenceDraft['status'],
  deciding: MigrationFinding[],
  file: string,
): string {
  const name = file.split('/').pop() ?? file;
  if (status === 'passed') return `${name}: no problem found by reading it`;
  const rules = new Set(deciding.map((f) => f.rule));
  if (rules.has('still_referenced')) return `${name} removes or changes data that code still uses`;
  if (rules.has('unreadable')) return `${name}: effect could not be determined`;
  if (rules.has('existing_migration_changed')) return `${name} already existed and was changed`;
  if (rules.has('destructive')) return `${name} changes or removes existing data`;
  return `${name} cannot be rolled back`;
}
