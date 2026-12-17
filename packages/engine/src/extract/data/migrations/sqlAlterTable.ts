import type { SqlCursor } from './sqlCursor';
import type { Emit } from './sqlStatements';

/** Reads the actions of `ALTER TABLE`, including the MySQL and SQL Server variants. */

const CONSTRAINTS = ['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'CHECK', 'EXCLUDE', 'PERIOD'];
const INDEXES = ['INDEX', 'KEY', 'UNIQUE', 'FULLTEXT', 'SPATIAL'];
/** Table options and ownership: neither rows nor columns change. */
const OPTIONS = [
  ...[
    'OWNER',
    'ENABLE',
    'DISABLE',
    'FORCE',
    'NO',
    'VALIDATE',
    'CLUSTER',
    'REPLICA',
    'ENGINE',
    'AUTO_INCREMENT',
  ],
  ...[
    'COMMENT',
    'CHARACTER',
    'CHARSET',
    'COLLATE',
    'ROW_FORMAT',
    'INHERIT',
    'NOT',
    'RESET',
    'ATTACH',
    'ALGORITHM',
  ],
  ...['LOCK', 'WITH', 'CHECK', 'NOCHECK'],
];

export function readAlterTable(cursor: SqlCursor, emit: Emit): void {
  cursor.accept('IF', 'EXISTS');
  cursor.accept('ONLY');
  const collection = cursor.table();
  if (collection === undefined) return emit('unknown');
  cursor.accept('*');
  const actions = cursor.splitAtCommas();
  if (actions.length === 0) return emit('unknown');
  let isAdding = false;
  for (const action of actions) {
    const { line } = action;
    const report: Emit = (kind, target) => emit(kind, { collection, ...target }, line);
    if (action.accept('ADD')) {
      isAdding = true;
      addAction(action, report);
    } else if (isAdding && !startsAction(action)) {
      // SQL Server: `ADD a int, b int`
      addColumn(action, report);
    } else {
      isAdding = false;
      otherAction(action, report);
    }
  }
}

const startsAction = (action: SqlCursor): boolean =>
  action.isOneOf('DROP', 'ALTER', 'RENAME', 'MODIFY', 'CHANGE', 'SET', ...OPTIONS);

function addAction(action: SqlCursor, report: Emit): void {
  if (action.isOneOf(...INDEXES)) return report('createIndex');
  if (action.isOneOf(...CONSTRAINTS)) return;
  if (action.is('PARTITION')) return;
  action.accept('COLUMN');
  action.accept('IF', 'NOT', 'EXISTS');
  // Oracle and MySQL: `ADD (a int, b int)`
  const list = action.unwrapParentheses();
  if (list) for (const column of list.splitAtCommas()) addColumn(column, report);
  else addColumn(action, report);
}

function addColumn(action: SqlCursor, report: Emit): void {
  if (action.isOneOf(...CONSTRAINTS)) return;
  if (action.isOneOf(...INDEXES)) return report('createIndex');
  const field = action.name();
  if (field === undefined) report('unknown');
  else report('sqlAddColumn', { field });
}

function otherAction(action: SqlCursor, report: Emit): void {
  if (action.accept('DROP')) return dropAction(action, report);
  if (action.accept('RENAME')) return renameAction(action, report);
  if (action.accept('ALTER')) {
    action.accept('COLUMN');
    return alterColumn(action, report);
  }
  if (action.accept('MODIFY')) {
    action.accept('COLUMN');
    return retype(action, report, action.name());
  }
  if (action.accept('CHANGE')) {
    action.accept('COLUMN');
    const from = action.name();
    const to = action.name();
    if (from === undefined || to === undefined) return report('unknown');
    if (from.toLowerCase() !== to.toLowerCase()) report('sqlRenameColumn', { field: from, to });
    return retype(action, report, to);
  }
  if (action.accept('SET')) {
    // `SET (fillfactor = 70)`, `SET LOGGED`; moving to another schema changes the table's name.
    if (action.is('SCHEMA')) report('unknown');
    return;
  }
  if (!action.isOneOf(...OPTIONS)) report('unknown');
}

function dropAction(action: SqlCursor, report: Emit): void {
  if (action.isOneOf('INDEX', 'KEY')) return report('dropIndex');
  if (action.isOneOf('CONSTRAINT', 'PRIMARY', 'FOREIGN', 'CHECK')) return;
  if (action.is('PARTITION')) return report('unknown');
  action.accept('COLUMN');
  action.accept('IF', 'EXISTS');
  const list = action.unwrapParentheses();
  for (const column of list ? list.splitAtCommas() : [action]) {
    const field = column.name();
    if (field === undefined) return report('unknown');
    report('sqlDropColumn', { field });
    // Anything after the name other than CASCADE means the statement was not understood.
    if (!column.acceptOneOf('CASCADE', 'RESTRICT') && !column.done) report('unknown');
  }
}

function renameAction(action: SqlCursor, report: Emit): void {
  if (action.isOneOf('CONSTRAINT', 'INDEX', 'KEY')) return;
  if (action.acceptOneOf('TO', 'AS')) {
    const to = action.table();
    return to === undefined ? report('unknown') : report('renameCollection', { to });
  }
  action.accept('COLUMN');
  const field = action.name();
  const to = action.accept('TO') ? action.name() : undefined;
  if (field === undefined || to === undefined) report('unknown');
  else report('sqlRenameColumn', { field, to });
}

/** PostgreSQL `ALTER c TYPE t`, SQL Server `ALTER COLUMN c t`, and defaults or nullability. */
function alterColumn(action: SqlCursor, report: Emit): void {
  if (action.isOneOf('CONSTRAINT', 'INDEX', 'CHECK')) return;
  const field = action.name();
  if (field === undefined) return report('unknown');
  if (action.accept('SET', 'DATA', 'TYPE') || action.accept('TYPE'))
    return retype(action, report, field);
  if (action.isOneOf('SET', 'DROP', 'ADD', 'RESTART', 'RESET')) return;
  retype(action, report, field);
}

function retype(action: SqlCursor, report: Emit, field: string | undefined): void {
  const to = action.type();
  if (field === undefined || to === '') report('unknown');
  else report('sqlAlterColumnType', { field, to });
}
