import type { MigrationOperation, MigrationOperationKind } from '../../../types';
import { operation, type OperationTarget } from './recorder';
import { readAlterTable } from './sqlAlterTable';
import { SqlCursor } from './sqlCursor';
import { readStatements, type SqlStatement } from './sqlTokens';

/**
 * Translates SQL statements into migration operations. Statements that leave existing tables and
 * rows alone produce nothing; statements whose effect is not understood produce `unknown`.
 */

/** Session, transaction and documentation statements. */
const NO_EFFECT = new Set([
  ...[
    'BEGIN',
    'COMMIT',
    'START',
    'END',
    'SET',
    'RESET',
    'COMMENT',
    'SAVEPOINT',
    'RELEASE',
    'LOCK',
    'UNLOCK',
  ],
  ...[
    'USE',
    'PRAGMA',
    'ANALYZE',
    'VACUUM',
    'REINDEX',
    'GRANT',
    'REVOKE',
    'SHOW',
    'EXPLAIN',
    'PRINT',
    'OPTIMIZE',
  ],
]);
/** New objects of these kinds do not touch tables or rows that already exist. */
const ADDITIVE_OBJECTS = [
  ...[
    'TYPE',
    'EXTENSION',
    'SCHEMA',
    'SEQUENCE',
    'DOMAIN',
    'VIEW',
    'MATERIALIZED',
    'DATABASE',
    'ROLE',
    'USER',
  ],
  ...['COLLATION', 'PUBLICATION', 'STATISTICS'],
];
/** Functions commonly selected in dumps that only change session or sequence state. */
const SAFE_FUNCTIONS = /^(?:setval|set_config|nextval|now|version)$/i;
const NO_OPTIONS = /^(?:CASCADE|RESTRICT|CONSTRAINTS|PURGE)$/i;

const MAX_DETAIL = 120;

export type Emit = (kind: MigrationOperationKind, target?: OperationTarget, line?: number) => void;

/** Operations of a SQL text, with line numbers counted from its first line. */
export function readSql(sql: string): MigrationOperation[] {
  return readStatements(sql).flatMap(readStatement);
}

export const hasStatements = (sql: string): boolean => readStatements(sql).length > 0;

function readStatement({ tokens, isBroken }: SqlStatement): MigrationOperation[] {
  const out: MigrationOperation[] = [];
  const start = tokens[0]?.line ?? 1;
  const detail = tokens
    .slice(0, 24)
    // String literals can hold personal data or secrets, so they are never quoted in messages.
    .map((t) => (t.kind === 'text' ? '?' : t.text))
    .join(' ')
    .slice(0, MAX_DETAIL);
  const emit: Emit = (kind, target, line = start) => {
    out.push(operation(kind, line, target, kind === 'unknown' ? detail : undefined));
  };
  if (isBroken) {
    emit('unknown');
    return out;
  }
  dispatch(new SqlCursor(tokens), emit);
  return out;
}

function dispatch(cursor: SqlCursor, emit: Emit): void {
  if (cursor.accept('CREATE')) return create(cursor, emit);
  if (cursor.accept('DROP')) return drop(cursor, emit);
  if (cursor.accept('ALTER')) {
    if (cursor.accept('TABLE')) return readAlterTable(cursor, emit);
    // New enum values and renamed indexes or sequences leave stored rows as they are.
    if (cursor.accept('TYPE') && cursor.table() !== undefined && cursor.is('ADD', 'VALUE')) return;
    if (cursor.isOneOf('INDEX', 'SEQUENCE', 'ROLE', 'USER', 'DATABASE', 'EXTENSION', 'DEFAULT'))
      return;
    return emit('unknown');
  }
  if (cursor.accept('RENAME', 'TABLE')) {
    for (const part of cursor.splitAtCommas()) {
      const collection = part.table();
      const to = part.accept('TO') ? part.table() : undefined;
      if (collection === undefined || to === undefined) emit('unknown');
      else emit('renameCollection', { collection, to });
    }
    return;
  }
  if (cursor.accept('TRUNCATE')) {
    cursor.accept('TABLE');
    return tables(cursor, emit, 'updateData', { destructive: true });
  }
  if (cursor.accept('WITH') && !cursor.seek('INSERT', 'UPDATE', 'DELETE', 'MERGE')) return;
  if (dataChange(cursor, emit)) return;
  if (cursor.accept('SELECT')) return select(cursor, emit);
  const keyword = cursor.name()?.toUpperCase();
  if (keyword === undefined || !NO_EFFECT.has(keyword)) emit('unknown');
}

/** INSERT, UPDATE, DELETE, MERGE, REPLACE and COPY. */
function dataChange(cursor: SqlCursor, emit: Emit): boolean {
  const { line } = cursor;
  let destructive = false;
  if (cursor.accept('UPDATE')) {
    cursor.acceptOneOf('ONLY', 'LOW_PRIORITY', 'IGNORE');
  } else if (cursor.accept('DELETE')) {
    destructive = true;
    if (!cursor.accept('FROM')) cursor.seek('FROM');
    cursor.accept('FROM');
    cursor.accept('ONLY');
  } else if (cursor.acceptOneOf('INSERT', 'REPLACE', 'MERGE')) {
    while (cursor.acceptOneOf('OR', 'REPLACE', 'IGNORE', 'ROLLBACK', 'ABORT', 'FAIL')) continue;
    cursor.accept('INTO');
  } else if (!cursor.accept('COPY')) {
    return false;
  }
  const collection = cursor.table();
  if (collection === undefined) emit('unknown', undefined, line);
  else emit('updateData', { collection, destructive }, line);
  return true;
}

function create(cursor: SqlCursor, emit: Emit): void {
  cursor.accept('OR', 'REPLACE');
  const isTemporary = cursor.acceptOneOf('TEMP', 'TEMPORARY');
  cursor.acceptOneOf('UNLOGGED', 'VIRTUAL');
  if (cursor.accept('TABLE')) {
    cursor.accept('IF', 'NOT', 'EXISTS');
    const collection = cursor.table();
    if (collection === undefined) emit('unknown');
    else if (!isTemporary) emit('sqlCreateTable', { collection });
    return;
  }
  while (cursor.acceptOneOf('UNIQUE', 'FULLTEXT', 'SPATIAL', 'CLUSTERED', 'NONCLUSTERED')) continue;
  if (cursor.accept('INDEX')) {
    cursor.accept('CONCURRENTLY');
    const named = cursor.seek('ON') && cursor.accept('ON');
    cursor.accept('ONLY');
    const collection = named ? cursor.table() : undefined;
    return collection === undefined ? emit('unknown') : emit('createIndex', { collection });
  }
  // Functions, triggers and rules can change rows later on.
  if (!cursor.isOneOf(...ADDITIVE_OBJECTS)) emit('unknown');
}

function drop(cursor: SqlCursor, emit: Emit): void {
  if (cursor.accept('TABLE')) {
    cursor.accept('IF', 'EXISTS');
    return tables(cursor, emit, 'sqlDropTable');
  }
  if (cursor.accept('INDEX')) {
    const collection = cursor.seek('ON') && cursor.accept('ON') ? cursor.table() : undefined;
    return emit('dropIndex', { collection });
  }
  if (!cursor.is('TEMPORARY')) emit('unknown');
}

/** A comma separated list of tables that all get the same operation. */
function tables(
  cursor: SqlCursor,
  emit: Emit,
  kind: MigrationOperationKind,
  target?: OperationTarget,
): void {
  const parts = cursor.splitAtCommas();
  if (parts.length === 0) emit('unknown');
  for (const part of parts) {
    part.accept('ONLY');
    const collection = part.table();
    if (collection === undefined) emit('unknown');
    else emit(kind, { ...target, collection });
    part.accept('*');
    while (!part.done) {
      if (part.accept('RESTART', 'IDENTITY') || part.accept('CONTINUE', 'IDENTITY')) continue;
      const option = part.name();
      if (option === undefined || !NO_OPTIONS.test(option)) return emit('unknown');
    }
  }
}

/** A plain SELECT changes nothing, but it can call a function that does. */
function select(cursor: SqlCursor, emit: Emit): void {
  let previous: string | undefined;
  while (!cursor.done) {
    if (cursor.is('INTO')) return emit('unknown');
    if (cursor.is('(') && previous !== undefined && !SAFE_FUNCTIONS.test(previous))
      return emit('unknown');
    previous = cursor.name();
    if (previous === undefined) cursor.skip();
  }
}
