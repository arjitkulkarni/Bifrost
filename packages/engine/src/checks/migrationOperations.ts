import type { MigrationInfo, MigrationOperation, MigrationOperationKind } from '../types';
import { toPosix } from '../util/paths';
import { compareText } from './common';

/**
 * What a migration operation means for existing data: which names disappear, which ones are put
 * back by a later step, and how to say it in plain language.
 */

export type DestructiveEffect = 'field_gone' | 'collection_gone' | 'type_changed' | 'data_loss';

const EFFECTS: Partial<Record<MigrationOperationKind, DestructiveEffect>> = {
  renameField: 'field_gone',
  dropField: 'field_gone',
  sqlDropColumn: 'field_gone',
  sqlRenameColumn: 'field_gone',
  dropCollection: 'collection_gone',
  renameCollection: 'collection_gone',
  sqlDropTable: 'collection_gone',
  changeType: 'type_changed',
  sqlAlterColumnType: 'type_changed',
};

/** Operations that make a field (or, in the second set, a collection) exist under a name. */
const CREATES_FIELD = new Set<MigrationOperationKind>(['addField', 'sqlAddColumn']);
const RENAMES_FIELD = new Set<MigrationOperationKind>(['renameField', 'sqlRenameColumn']);
const CREATES_COLLECTION = new Set<MigrationOperationKind>(['createCollection', 'sqlCreateTable']);

export const isSqlOperation = (op: MigrationOperation): boolean => op.kind.startsWith('sql');

/** `null` when the operation cannot remove or reinterpret data that already exists. */
export const destructiveEffect = (op: MigrationOperation): DestructiveEffect | null =>
  EFFECTS[op.kind] ?? (op.destructive && op.kind !== 'unknown' ? 'data_loss' : null);

/** True when the operation's target is not visible, so nothing can be said about its effect. */
export function isOpaque(op: MigrationOperation): boolean {
  if (op.kind === 'unknown') return true;
  const effect = EFFECTS[op.kind];
  if (!effect) return false;
  return !op.collection || (effect !== 'collection_gone' && !op.field);
}

/**
 * SQL identifiers are case-insensitive unless quoted and may carry a schema, so `public."Users"`
 * and `users` are one table. MongoDB names are exact.
 */
export function sameName(a: string | undefined, b: string | undefined, sql: boolean): boolean {
  if (a === undefined || b === undefined) return false;
  if (a === b) return true;
  return sql && sqlName(a) === sqlName(b);
}

const sqlName = (name: string): string =>
  (name.split('.').pop() ?? name).replace(/["'`[\]]/g, '').toLowerCase();

/** A reference to `address.city` depends on `address`; a reference to `address` proves nothing about `address.city`. */
export function fieldDependsOn(reference: string, field: string, sql: boolean): boolean {
  const ref = sql ? reference.toLowerCase() : reference;
  const target = sql ? field.toLowerCase() : field;
  return ref === target || ref.startsWith(`${target}.`);
}

/** Migration files run in file-name order, which is also how "later" is decided below. */
export interface MigrationStep {
  file: string;
  index: number;
  op: MigrationOperation;
}

export const migrationSteps = (migrations: readonly MigrationInfo[]): MigrationStep[] =>
  [...migrations]
    .sort((a, b) => compareText(toPosix(a.file), toPosix(b.file)))
    .flatMap((m) => m.operations.map((op, index) => ({ file: toPosix(m.file), index, op })));

/**
 * Does a later step put the removed name back? The usual way to change a column type is
 * "add copy, drop original, rename copy to original": code that uses the original name is fine.
 */
export function restoredLater(step: MigrationStep, steps: readonly MigrationStep[]): boolean {
  const { op } = step;
  const sql = isSqlOperation(op);
  const effect = destructiveEffect(op);
  const start = steps.indexOf(step);
  if (start < 0) return false;
  for (let i = start + 1; i < steps.length; i++) {
    const later = steps[i]!.op;
    const sameCollection = sameName(later.collection, op.collection, sql);
    if (effect === 'collection_gone') {
      if (CREATES_COLLECTION.has(later.kind) && sameCollection) return true;
      if (later.kind === 'renameCollection' && sameName(later.to, op.collection, sql)) return true;
    } else if (effect === 'field_gone' && sameCollection) {
      if (CREATES_FIELD.has(later.kind) && sameName(later.field, op.field, sql)) return true;
      if (RENAMES_FIELD.has(later.kind) && sameName(later.to, op.field, sql)) return true;
    }
  }
  return false;
}

/** The field that stored documents have a (new) value in after this operation. */
export function fieldWrittenBy(op: MigrationOperation): string | undefined {
  if (RENAMES_FIELD.has(op.kind)) return op.to;
  return CREATES_FIELD.has(op.kind) ||
    op.kind === 'updateData' ||
    EFFECTS[op.kind] === 'type_changed'
    ? op.field
    : undefined;
}

export const operationSignature = (op: MigrationOperation): string =>
  JSON.stringify([op.kind, op.collection ?? null, op.field ?? null, op.to ?? null]);

const target = (op: MigrationOperation): string =>
  op.field ? `${op.collection ?? '?'}.${op.field}` : (op.collection ?? 'an unnamed target');

export function describeOperation(op: MigrationOperation): string {
  switch (op.kind) {
    case 'renameField':
    case 'sqlRenameColumn':
      return `renames ${target(op)} to ${op.to ?? 'another name'}`;
    case 'dropField':
    case 'sqlDropColumn':
      return `removes ${target(op)}`;
    case 'addField':
    case 'sqlAddColumn':
      return `adds ${target(op)}`;
    case 'dropCollection':
    case 'sqlDropTable':
      return `drops ${target(op)}`;
    case 'createCollection':
    case 'sqlCreateTable':
      return `creates ${target(op)}`;
    case 'renameCollection':
      return `renames ${target(op)} to ${op.to ?? 'another name'}`;
    case 'createIndex':
      return `creates an index on ${op.collection ?? 'an unnamed target'}`;
    case 'dropIndex':
      return `drops an index on ${op.collection ?? 'an unnamed target'}`;
    case 'changeType':
    case 'sqlAlterColumnType':
      return `changes the type of ${target(op)}${op.to ? ` to ${op.to}` : ''}`;
    case 'updateData':
      return `updates data in ${target(op)}`;
    case 'unknown':
      return 'runs an operation that could not be read';
  }
}

const TYPE_FAMILIES: ReadonlyArray<[string, RegExp]> = [
  [
    'number',
    /^(?:number|int\d*|integer|tinyint|smallint|bigint|long|double|float\d*|real|decimal\d*|numeric|(?:small|big)?serial)\b/,
  ],
  ['string', /^(?:string|text|char|character|n?varchar|uuid|citext)\b/],
  ['boolean', /^bool(?:ean)?\b/],
  ['date', /^(?:date|datetime|timestamp(?:tz)?)\b/],
  ['objectid', /^(?:objectid|schema\.types\.objectid|mongoose\.(?:schema\.)?types\.objectid)\b/],
  ['array', /(?:^array\b|\[\]$|^\[)/],
];

/** Coarse type family so `Number`, `int` and `numeric(10,2)` compare equal; `null` when not recognised. */
export function typeFamily(type: string | undefined): string | null {
  if (!type) return null;
  const text = type.trim().toLowerCase();
  // Arrays first: `string[]` would otherwise match the string family.
  if (TYPE_FAMILIES[TYPE_FAMILIES.length - 1]![1].test(text)) return 'array';
  return TYPE_FAMILIES.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}
