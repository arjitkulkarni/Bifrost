import { describe, expect, it } from 'vitest';
import type { FileMap, MigrationInfo } from '../../src/types';
import { extract, lineOf } from './helpers';

const FILE = 'migrations/20260101-change.js';

function run(source: string, more: FileMap = {}) {
  const model = extract({ [FILE]: source, ...more });
  return {
    migration: model.migrations.find((m) => m.file === FILE),
    unsupported: model.diagnostics.filter((d) => d.code === 'unsupported_migration'),
  };
}

const describeOps = (migration: MigrationInfo | undefined): string[] =>
  (migration?.operations ?? []).map(
    (o) =>
      `${o.line} ${o.kind} ${[o.collection, o.field].filter((x) => x !== undefined).join('.')}${o.to ? ` -> ${o.to}` : ''}${o.destructive ? ' !' : ''}`,
  );

const ops = (source: string, more?: FileMap): string[] => describeOps(run(source, more).migration);

/** Wraps statements in an `up` that starts on line 1, so statement n is on line n + 1. */
const up = (body: string): string => `export async function up(db, client) {\n${body}\n}`;

describe('operations', () => {
  it('reads field changes with the line of each field', () => {
    expect(
      ops(
        up(`await db.collection('users').updateMany({}, {
  $rename: { name: 'fullName', 'address.zip': 'address.postcode' },
  $unset: { legacy: '' },
  $set: { version: 2 },
});
await db.collection('users').updateMany({ plan: { $exists: false } }, { $set: { plan: 'free' } });
await db.collection('users').updateMany({}, { $inc: { n: 1 }, $pull: { tags: 'x' } });`),
      ),
    ).toEqual([
      '3 renameField users.name -> fullName !',
      '3 renameField users.address.zip -> address.postcode !',
      '4 dropField users.legacy !',
      '5 updateData users.version',
      '7 addField users.plan',
      '8 updateData users.n',
      '8 updateData users.tags !',
    ]);
  });

  it('reads update pipelines, including type conversions', () => {
    expect(
      ops(
        up(`await db.collection('users').updateMany({}, [{ $set: { age: { $toInt: '$age' }, fullName: '$name' } }, { $unset: ['name', 'x'] }]);
await db.collection('users').updateMany({}, [{ $set: { at: { $convert: { input: '$at', to: 'date' } } } }, { $unset: 'y' }]);
await db.collection('users').updateMany({}, [{ $project: { a: 1 } }]);`),
      ),
    ).toEqual([
      '2 changeType users.age -> int !',
      '2 updateData users.fullName',
      '2 dropField users.name !',
      '2 dropField users.x !',
      '3 changeType users.at -> date !',
      '3 dropField users.y !',
      '4 unknown users',
    ]);
  });

  it('reads collection, index and document operations', () => {
    expect(
      ops(
        up(`await db.createCollection('audit');
await db.collection('audit').createIndex({ at: 1 });
await db.collection('audit').createIndexes([{ key: { a: 1 } }]);
await db.collection('audit').dropIndex('at_1');
await db.collection('old').drop();
await db.dropCollection('older');
await db.collection('people').rename('users');
await db.renameCollection('cats', 'pets');
await db.collection('a').insertMany([{ x: 1 }]);
await db.collection('a').deleteMany({ x: 1 });
await db.collection('a').replaceOne({ x: 1 }, { y: 1 });
await db.collection('a').find().toArray();`),
      ),
    ).toEqual([
      '2 createCollection audit',
      '3 createIndex audit',
      '4 createIndex audit',
      '5 dropIndex audit',
      '6 dropCollection old !',
      '7 dropCollection older !',
      '8 renameCollection people -> users !',
      '9 renameCollection cats -> pets !',
      '10 updateData a',
      '11 updateData a !',
      '12 updateData a !',
    ]);
  });

  it('reads bulk writes given directly, mapped, or collected in a loop', () => {
    expect(
      ops(
        up(`const users = db.collection('users');
await users.bulkWrite([{ updateMany: { filter: {}, update: { $unset: { a: 1 } } } }, { deleteOne: { filter: {} } }]);
const docs = await users.find().toArray();
await users.bulkWrite(docs.map((d) => ({ updateOne: { filter: { _id: d._id }, update: { $rename: { b: 'c' } } } })));
const batch = [];
for (const doc of docs) {
  const [first] = doc.name.split(' ');
  batch.push({ updateOne: { filter: { _id: doc._id }, update: { $set: { first } } } });
}
await users.bulkWrite(batch);`),
      ),
    ).toEqual([
      '3 dropField users.a !',
      '3 updateData users !',
      '5 renameField users.b -> c !',
      '9 updateData users.first',
    ]);
  });
});

describe('styles', () => {
  const BODY = `await db.collection('users').drop();`;
  it.each([
    ['ES function', `export async function up(db) { ${BODY} }`],
    ['ES constant', `export const up = async (db) => { ${BODY} };`],
    ['default object', `export default { async up(db) { ${BODY} } };`],
    ['module.exports object', `module.exports = { async up(db) { ${BODY} }, async down(db) {} };`],
    ['exports.up', `exports.up = async function (db) { ${BODY} };`],
    ['module.exports.up', `module.exports.up = async (db) => { ${BODY} };`],
    ['local functions', `async function up(db) { ${BODY} }\nmodule.exports = { up };`],
    ['class', `export class Change20260101 { async up(db) { ${BODY} } }`],
  ])('%s', (_style, source) => {
    expect(ops(source)).toEqual(['1 dropCollection users !']);
  });

  it('works in TypeScript with sessions and transactions', () => {
    const file = 'migrations/20260101-ts.ts';
    const model = extract({
      [file]: `import type { Db, MongoClient } from 'mongodb';
export const up = async (db: Db, client: MongoClient): Promise<void> => {
  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      await db.collection('users').updateMany({}, { $unset: { a: '' } }, { session });
    });
  } finally {
    await session.endSession();
  }
};`,
    });
    expect(describeOps(model.migrations[0])).toEqual(['6 dropField users.a !']);
    expect(model.diagnostics.filter((d) => d.code === 'unsupported_migration')).toEqual([]);
  });

  it('uses Mongoose models and their collections', () => {
    expect(
      ops(
        `import { User } from '../src/user';\nexport async function up() {\n  await User.updateMany({}, { $rename: { name: 'fullName' } });\n  await User.collection.dropIndex('x');\n}`,
        {
          'src/user.ts': `import mongoose from 'mongoose';\nexport const User = mongoose.model('User', new mongoose.Schema({ name: String }), 'people');`,
        },
      ),
    ).toEqual(['3 renameField people.name -> fullName !', '4 dropIndex people']);
  });

  it('unrolls loops over literal lists and follows helpers with their arguments', () => {
    expect(
      ops(`const NAMES = ['users', 'teams'];
async function clean(db, name, field) {
  await db.collection(name).updateMany({}, { $unset: { [field]: '' } });
}
export async function up(db) {
  for (const name of NAMES) await db.collection(name).createIndex({ a: 1 });
  await Promise.all(['a', 'b'].map((name) => db.collection(name).drop()));
  await clean(db, 'users', 'x');
  await clean(db, 'teams', 'y');
}`),
    ).toEqual([
      '6 createIndex users',
      '6 createIndex teams',
      '7 dropCollection a !',
      '7 dropCollection b !',
      '3 dropField users.x !',
      '3 dropField teams.y !',
    ]);
  });

  it('reports operations of imported helpers at the line that calls them', () => {
    const source = `import { renameField } from '../scripts/helpers';\nexport async function up(db) {\n  await renameField(db, 'users', 'name', 'fullName');\n}`;
    expect(
      ops(source, {
        'scripts/helpers.js': `// one\n// two\n// three\n// four\nexport const renameField = (db, c, from, to) => db.collection(c).updateMany({}, { $rename: { [from]: to } });`,
      }),
    ).toEqual(['3 renameField users.name -> fullName !']);
  });

  it('reads SQL passed to a query runner', () => {
    const source = `export class M {
  async up(queryRunner) {
    await queryRunner.query(\`ALTER TABLE users
      DROP COLUMN name\`);
    await queryRunner.query('CREATE TABLE t (id int)');
  }
  async down(queryRunner) { await queryRunner.query('ALTER TABLE users ADD name text'); }
}`;
    const { migration } = run(source);
    expect(describeOps(migration)).toEqual(['4 sqlDropColumn users.name !', '5 sqlCreateTable t']);
    expect(migration?.hasDown).toBe(true);
  });
});

describe('honesty', () => {
  it.each([
    ['a computed collection', `await db.collection(process.env.NAME).drop();`],
    ['a computed update', `await db.collection('users').updateMany({}, buildUpdate());`],
    [
      'a computed field',
      `await db.collection('users').updateMany({}, { $unset: { [pick()]: '' } });`,
    ],
    ['a command', `await db.command({ collMod: 'users', validator: {} });`],
    ['the database handed to unseen code', `await external(db);`],
    ['the database inside an options object', `await external({ db });`],
    ['a constructor that receives the database', `await new Migrator(db).run();`],
    ['dropping the database', `await db.dropDatabase();`],
    ['an unknown collection method', `await db.collection('users').doSomething();`],
    [
      'a legacy bulk builder',
      `const bulk = db.collection('users').initializeUnorderedBulkOp(); bulk.find({}).update({ $set: { a: 1 } });`,
    ],
    ['an interpolated SQL statement', 'await db.query(`ALTER TABLE ${table} DROP COLUMN x`);'],
  ])('%s is an unknown operation with a diagnostic', (_name, body) => {
    const { migration, unsupported } = run(up(body));
    expect(migration?.operations.some((o) => o.kind === 'unknown')).toBe(true);
    expect(unsupported).toHaveLength(1);
    expect(unsupported[0]?.location).toMatchObject({ file: FILE, line: 2 });
  });

  it('treats schema builders of other tools as unreadable, not as empty', () => {
    const knex = run(
      `exports.up = (knex) => knex.schema.table('users', (t) => { t.dropColumn('name'); });`,
    );
    expect(knex.migration?.operations.map((o) => o.kind)).toEqual(['unknown']);
    const umzug = run(
      `export const up = async ({ context: queryInterface }) => { await queryInterface.removeColumn('users', 'name'); };`,
    );
    expect(umzug.migration?.operations.map((o) => o.kind)).toEqual(['unknown']);
  });

  it('does not call ordinary code unknown', () => {
    const { migration, unsupported } = run(
      up(`console.log('start', db.databaseName);
const docs = await db.collection('users').find({}).project({ a: 1 }).toArray();
const names = docs.map((d) => d.name.trim()).filter(Boolean);
if (names.length === 0) return;
const { modifiedCount } = await db.collection('users').updateMany({}, { $set: { seen: new Date() } });
console.log(modifiedCount.toString());
await new Promise((resolve) => setTimeout(resolve, 10));`),
    );
    expect(describeOps(migration)).toEqual(['6 updateData users.seen']);
    expect(unsupported).toEqual([]);
  });

  it('reports versioned files without an up function and ignores helpers', () => {
    const model = extract({
      'migrations/20260101-script.js': `db.users.drop();`,
      'migrations/utils.js': `export const x = 1;`,
      'migrations/__tests__/20260101-x.test.ts': `export const up = () => {};`,
    });
    expect(model.migrations).toEqual([]);
    expect(
      model.diagnostics
        .filter((d) => d.code === 'unsupported_migration')
        .map((d) => d.location?.file),
    ).toEqual(['migrations/20260101-script.js']);
  });
});

describe('down', () => {
  const withDown = (down: string) =>
    run(`export const up = (db) => db.collection('a').drop();\n${down}`).migration?.hasDown;

  it.each([
    ['real rollback', `export const down = (db) => db.createCollection('a');`, true],
    ['missing', ``, false],
    ['empty', `export const down = async () => {};`, false],
    ['comment only', `export async function down(db) { /* cannot undo */ }`, false],
    ['throws', `export async function down() { throw new Error(message('no')); }`, false],
    [
      'logs only',
      `export async function down() { console.log('irreversible'); return Promise.resolve(); }`,
      false,
    ],
  ])('%s', (_name, source, expected) => {
    expect(withDown(source)).toBe(expected);
  });
});

describe('location of migrations', () => {
  const source = `export const up = (db) => db.collection('a').drop();`;

  it('uses the configured directory, at the root or inside a package', () => {
    const config = JSON.stringify({
      components: [{ id: 'api', name: 'API', kind: 'backend', paths: ['**'] }],
      database: { migrationsDir: './db/changes/' },
    });
    const model = extract({
      'bifrost.config.json': config,
      'db/changes/1-a.js': source,
      'apps/api/db/changes/2-b.js': source,
      'migrations/3-c.js': source,
      'other/4-d.js': source,
    });
    expect(model.migrations.map((m) => m.file)).toEqual([
      'apps/api/db/changes/2-b.js',
      'db/changes/1-a.js',
    ]);
  });

  it('points at the up function', () => {
    const text = `// header\n\n${source}`;
    expect(run(text).migration?.location.line).toBe(lineOf(text, '(db) =>'));
  });
});
