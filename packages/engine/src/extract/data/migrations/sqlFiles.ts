import type { MigrationOperation } from '../../../types';
import { hasStatements, readSql } from './sqlStatements';

/** Pairs SQL migrations with their rollback: a second file, or a marked section of the same one. */

export interface SqlMigration {
  operations: MigrationOperation[];
  hasDown: boolean;
}

const isSql = (file: string): boolean => /\.sql$/i.test(file);

/** Rollback scripts: `1.down.sql`, `1_down.sql`, `1/down.sql`, `1.undo.sql`, Flyway's `U1__x.sql`. */
const DOWN_FILE = /(?:(?:^|[/._-])(?:down|undo|rollback)|(?:^|\/)U\d[\w.]*__[^/]*)\.sql$/i;
/** `-- +goose Down`, `-- migrate:down`, `-- Down Migration`, `-- down`, `--//@UNDO` */
const SECTION =
  /^\s*--+\s*(?:\/\/\s*)?(?:\+goose\s+|migrate:|\+migrate\s+|@)?(up|down|undo|rollback)(?:\s+migration)?\b[\s:.-]*(?:transaction:(?:true|false)\s*)?$/i;

export const isDownFile = (file: string): boolean => isSql(file) && DOWN_FILE.test(file);

export function readSqlMigration(file: string, files: ReadonlyMap<string, string>): SqlMigration {
  const { up, down } = sections(files.get(file) ?? '');
  const paired = downCandidates(file).some((name) => hasStatements(files.get(name) ?? ''));
  return { operations: readSql(up), hasDown: paired || hasStatements(down) };
}

/** Blank lines replace the other section, so line numbers stay those of the file. */
function sections(text: string): { up: string; down: string } {
  const up: string[] = [];
  const down: string[] = [];
  let isDown = false;
  for (const line of text.split('\n')) {
    const marker = SECTION.exec(line.trimEnd())?.[1];
    if (marker) isDown = marker.toLowerCase() !== 'up';
    up.push(isDown ? '' : line);
    down.push(isDown ? line : '');
  }
  return { up: up.join('\n'), down: down.join('\n') };
}

/** Names a rollback for `file` may have under the conventions of common tools. */
function downCandidates(file: string): string[] {
  const slash = file.lastIndexOf('/') + 1;
  const directory = file.slice(0, slash);
  const name = file.slice(slash);
  const out: string[] = [];
  const paired = /^(.*?)(^|[._-])(up|do)\.sql$/i.exec(name);
  if (paired) {
    const [, stem = '', separator = '', word = ''] = paired;
    for (const down of word.toLowerCase() === 'do' ? ['undo'] : ['down']) {
      out.push(`${directory}${stem}${separator}${down}.sql`);
    }
  }
  const stem = name.replace(/\.sql$/i, '');
  for (const suffix of ['.down', '_down', '-down', '.undo', '.rollback'])
    out.push(`${directory}${stem}${suffix}.sql`);
  // Prisma style folders hold `migration.sql` and optionally `down.sql`.
  if (stem.toLowerCase() === 'migration') out.push(`${directory}down.sql`);
  if (/^V\d/i.test(name)) out.push(`${directory}U${name.slice(1)}`);
  return out;
}
