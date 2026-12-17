import { describe, expect, it } from 'vitest';
import type { FileMap } from '../../src/types';
import { extract } from './helpers';

const FILE = 'migrations/001_change.sql';

const ops = (sql: string): string[] =>
  (extract({ [FILE]: sql }).migrations[0]?.operations ?? []).map(
    (o) =>
      `${o.line} ${o.kind} ${[o.collection, o.field].filter((x) => x !== undefined).join('.')}${o.to ? ` -> ${o.to}` : ''}${o.destructive ? ' !' : ''}`,
  );

describe('SQL statements', () => {
  it('reads table and column changes', () => {
    expect(
      ops(`BEGIN;
CREATE TABLE IF NOT EXISTS public."users" (id serial PRIMARY KEY, name text NOT NULL, CHECK (id > 0));
ALTER TABLE users ADD COLUMN age int NOT NULL DEFAULT 0, DROP COLUMN IF EXISTS legacy CASCADE;
ALTER TABLE ONLY users RENAME COLUMN name TO full_name;
ALTER TABLE users ALTER COLUMN age TYPE numeric(10, 2) USING age::numeric;
ALTER TABLE users ALTER COLUMN age SET NOT NULL;
DROP TABLE IF EXISTS old_a, audit.old_b CASCADE;
ALTER TABLE users RENAME TO accounts;
COMMIT;`),
    ).toEqual([
      '2 sqlCreateTable users',
      '3 sqlAddColumn users.age',
      '3 sqlDropColumn users.legacy !',
      '4 sqlRenameColumn users.name -> full_name !',
      '5 sqlAlterColumnType users.age -> numeric(10, 2) !',
      '7 sqlDropTable old_a !',
      '7 sqlDropTable audit.old_b !',
      '8 renameCollection users -> accounts !',
    ]);
  });

  it('reads MySQL and SQL Server variants', () => {
    expect(
      ops(`ALTER TABLE \`users\` MODIFY COLUMN \`age\` bigint NOT NULL, CHANGE \`name\` \`title\` varchar(20);
RENAME TABLE a TO b, c TO d;
ALTER TABLE [dbo].[users] ALTER COLUMN [age] bigint NOT NULL;
ALTER TABLE users ADD a int, b int;
ALTER TABLE users ADD (c int, d int);
ALTER TABLE users DROP email;`),
    ).toEqual([
      '1 sqlAlterColumnType users.age -> bigint !',
      '1 sqlRenameColumn users.name -> title !',
      '1 sqlAlterColumnType users.title -> varchar(20) !',
      '2 renameCollection a -> b !',
      '2 renameCollection c -> d !',
      '3 sqlAlterColumnType users.age -> bigint !',
      '4 sqlAddColumn users.a',
      '4 sqlAddColumn users.b',
      '5 sqlAddColumn users.c',
      '5 sqlAddColumn users.d',
      '6 sqlDropColumn users.email !',
    ]);
  });

  it('reads indexes and data changes', () => {
    expect(
      ops(`CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS users_email ON public.users USING btree (lower(email));
DROP INDEX users_email;
UPDATE users SET a = 1 WHERE b = 2;
INSERT INTO users (a) SELECT a FROM other;
DELETE FROM users WHERE a = 1;
TRUNCATE TABLE logs, events RESTART IDENTITY;
WITH gone AS (DELETE FROM x RETURNING *) INSERT INTO archive SELECT * FROM gone;`),
    ).toEqual([
      '1 createIndex users',
      '2 dropIndex ',
      '3 updateData users',
      '4 updateData users',
      '5 updateData users !',
      '6 updateData logs !',
      '6 updateData events !',
      '7 updateData archive',
    ]);
  });

  it('is not fooled by comments, strings, dollar quotes or routine bodies', () => {
    expect(
      ops(`-- DROP TABLE a;
/* DROP TABLE b; /* nested; */ DROP TABLE c; */
INSERT INTO notes (t) VALUES ('it''s; DROP TABLE d;');
CREATE FUNCTION f() RETURNS void AS $body$ BEGIN DROP TABLE e; END; $body$ LANGUAGE plpgsql;
CREATE TRIGGER t AFTER INSERT ON x BEGIN DELETE FROM y; UPDATE z SET a = 1; END;
ALTER TABLE users ADD note text DEFAULT 'a, b; DROP COLUMN c', ADD "weird, name" int;
DROP TABLE f`),
    ).toEqual([
      '3 updateData notes',
      '4 unknown ',
      '5 unknown ',
      '6 sqlAddColumn users.note',
      '6 sqlAddColumn users.weird, name',
      '7 sqlDropTable f !',
    ]);
  });

  it('ignores statements without effect on tables or rows', () => {
    expect(
      ops(`SET search_path = public;
CREATE TYPE plan AS ENUM ('free', 'pro');
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
ALTER TYPE plan ADD VALUE 'team';
COMMENT ON TABLE users IS 'x';
GRANT SELECT ON users TO app;
ALTER TABLE users ADD CONSTRAINT c FOREIGN KEY (a) REFERENCES b (id), OWNER TO me;
SELECT setval('users_id_seq', 5);
DROP TABLE x;`),
    ).toEqual(['9 sqlDropTable x !']);
  });

  it.each([
    ['DO block', `DO $$ BEGIN EXECUTE 'DROP TABLE a'; END $$;`],
    ['procedure call', `CALL rebuild();`],
    ['function in SELECT', `SELECT drop_everything();`],
    ['DROP VIEW', `DROP VIEW v;`],
    ['not SQL', `this is not sql;`],
    ['unterminated string', `INSERT INTO a VALUES ('oops; DROP TABLE b;`],
    ['unterminated comment', `/* DROP TABLE b;`],
    ['incomplete ALTER', `ALTER TABLE users DROP COLUMN a whatever;`],
    ['moved schema', `ALTER TABLE users SET SCHEMA other;`],
  ])('%s is unknown and reported', (_name, sql) => {
    const model = extract({ [FILE]: sql });
    expect(model.migrations[0]?.operations.some((o) => o.kind === 'unknown')).toBe(true);
    expect(model.diagnostics.filter((d) => d.code === 'unsupported_migration')).toHaveLength(1);
  });

  it('splits scripts without semicolons and with custom delimiters', () => {
    expect(ops(`ALTER TABLE a DROP COLUMN b\nGO\nDROP TABLE c\nGO`)).toEqual([
      '1 sqlDropColumn a.b !',
      '3 sqlDropTable c !',
    ]);
    expect(ops(`ALTER TABLE a ADD b int\nALTER TABLE a DROP COLUMN c`)).toEqual([
      '1 sqlAddColumn a.b',
      '2 sqlDropColumn a.c !',
    ]);
    expect(
      ops(
        `DELIMITER //\nCREATE PROCEDURE p() BEGIN DELETE FROM a; END//\nDELIMITER ;\nDROP TABLE b;`,
      ),
    ).toEqual(['2 unknown ', '4 sqlDropTable b !']);
  });

  it('never copies string literals into messages or details', () => {
    const model = extract({ [FILE]: `CALL set_password('hunter2');` });
    expect(JSON.stringify(model)).not.toContain('hunter2');
  });
});

describe('rollbacks', () => {
  const hasDown = (files: FileMap): Array<[string, boolean]> =>
    extract(files).migrations.map((m) => [m.file.split('/').slice(1).join('/'), m.hasDown]);
  const UP = 'ALTER TABLE a ADD b int;';
  const DOWN = 'ALTER TABLE a DROP COLUMN b;';

  it.each<[string, FileMap, string]>([
    ['.up/.down', { 'migrations/1_a.up.sql': UP, 'migrations/1_a.down.sql': DOWN }, '1_a.up.sql'],
    ['name and .down', { 'migrations/1_a.sql': UP, 'migrations/1_a.down.sql': DOWN }, '1_a.sql'],
    ['folder', { 'migrations/1_a/up.sql': UP, 'migrations/1_a/down.sql': DOWN }, '1_a/up.sql'],
    [
      'migration.sql with down.sql',
      { 'migrations/1_a/migration.sql': UP, 'migrations/1_a/down.sql': DOWN },
      '1_a/migration.sql',
    ],
    ['Flyway', { 'migrations/V1__a.sql': UP, 'migrations/U1__a.sql': DOWN }, 'V1__a.sql'],
  ])('pairs %s files and does not list the rollback', (_name, files, file) => {
    expect(hasDown(files)).toEqual([[file, true]]);
    const [first, second] = Object.keys(files) as [string, string];
    expect(hasDown({ [first]: UP })).toEqual([[file, false]]);
    expect(hasDown({ [first]: UP, [second]: '-- nothing' })).toEqual([[file, false]]);
  });

  it.each([
    ['goose', '-- +goose Up', '-- +goose Down'],
    ['dbmate', '-- migrate:up', '-- migrate:down'],
    ['node-pg-migrate', '-- Up Migration', '-- Down Migration'],
    ['plain', '-- up', '-- down'],
  ])('separates the sections of %s files', (_name, upMarker, downMarker) => {
    const model = extract({ [FILE]: `${upMarker}\n${UP}\n${downMarker}\n${DOWN}\n` });
    expect(model.migrations[0]?.operations.map((o) => `${o.line} ${o.kind}`)).toEqual([
      '2 sqlAddColumn',
    ]);
    expect(model.migrations[0]?.hasDown).toBe(true);
    expect(extract({ [FILE]: `${upMarker}\n${UP}\n${downMarker}\n` }).migrations[0]?.hasDown).toBe(
      false,
    );
  });

  it('does not take an ordinary comment for a section marker', () => {
    expect(ops(`-- down the road we also need b\n${UP}`)).toEqual(['2 sqlAddColumn a.b']);
  });
});
