import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { collectionNameFor } from '../../src/extract/data/pluralize';
import type { FileMap } from '../../src/types';
import { extract } from './helpers';

const IMPORT = `import mongoose, { Schema, model } from 'mongoose';\n`;

const models = (code: string, more: FileMap = {}) =>
  extract({ 'src/models.ts': IMPORT + code, ...more }).dbModels.map((m) => ({
    ...m,
    fields: { ...m.fields },
  }));

describe('collection names', () => {
  it('agree with the pluralizer of the installed Mongoose version', () => {
    const pluralize = createRequire(import.meta.url)('mongoose/lib/helpers/pluralize.js') as (
      name: string,
    ) => string;
    const names = [
      ...[
        'User',
        'Person',
        'Child',
        'Category',
        'Box',
        'Status',
        'News',
        'Address',
        'Analysis',
        'Leaf',
        'Human',
      ],
      ...[
        'Woman',
        'Mouse',
        'Potato',
        'Quiz',
        'Matrix',
        'Index',
        'Wolf',
        'Wife',
        'Day',
        'Bus',
        'Media',
        'User2',
      ],
      ...[
        'OrderItem',
        'Cactus',
        'Datum',
        'Goose',
        'Hive',
        'ox',
        'Sheep',
        'Series',
        'Virus',
        'Axis',
        'Safe',
        'x_',
      ],
    ];
    for (const name of names)
      expect([name, collectionNameFor(name)]).toEqual([name, pluralize(name)]);
  });
});

describe('models', () => {
  it('reads names, collections and fields', () => {
    const [post, user] = models(`
const userSchema = new Schema({
  name: { type: String, required: true },
  email: { type: String, required: [true, 'needed'] },
  age: Number,
  nick: { type: String, required: () => true },
  tags: [String],
  roles: [{ type: String }],
  boss: { type: Schema.Types.ObjectId, ref: 'User' },
  address: { city: { type: String, required: true }, geo: { lat: Number } },
  pets: [{ name: String }],
  meta: mongoose.Schema.Types.Mixed,
  point: { type: { type: String }, coordinates: [Number] },
}, { timestamps: { createdAt: 'created', updatedAt: false } });
export const User = mongoose.model('User', userSchema);
export const Post = model('Post', new Schema({ title: String }), 'articles');`).reverse();
    expect(post).toMatchObject({
      name: 'Post',
      collection: 'articles',
      fields: { title: { type: 'String', required: false } },
    });
    expect(user).toMatchObject({
      name: 'User',
      collection: 'users',
      file: 'src/models.ts',
      location: { line: 16 },
    });
    expect(user!.fields).toEqual({
      name: { type: 'String', required: true },
      email: { type: 'String', required: true },
      age: { type: 'Number', required: false },
      nick: { type: 'String', required: false },
      tags: { type: '[String]', required: false },
      roles: { type: '[String]', required: false },
      boss: { type: 'ObjectId', required: false },
      address: { type: 'Object', required: false },
      'address.city': { type: 'String', required: true },
      'address.geo': { type: 'Object', required: false },
      'address.geo.lat': { type: 'Number', required: false },
      pets: { type: '[Object]', required: false },
      'pets.name': { type: 'String', required: false },
      meta: { type: 'Mixed', required: false },
      point: { type: 'Object', required: false },
      'point.type': { type: 'String', required: false },
      'point.coordinates': { type: '[Number]', required: false },
      created: { type: 'Date', required: false },
    });
  });

  it.each([
    [
      'schema option',
      `export const M = model('Person', new Schema({ a: String }, { collection: 'staff' }));`,
      'staff',
    ],
    [
      'schema.set',
      `const s = new Schema({ a: String });\ns.set('collection', 'crew');\nexport const M = model('Person', s);`,
      'crew',
    ],
    [
      'constant',
      `const NAME = 'folk';\nexport const M = model('Person', new Schema({ a: String }), NAME);`,
      'folk',
    ],
    ['pluralised', `export const M = model('Person', new Schema({ a: String }));`, 'people'],
    [
      'hot reload guard',
      `export const M = mongoose.models.Person || model('Person', new Schema({ a: String }));`,
      'people',
    ],
    [
      'connection',
      `const c = mongoose.createConnection('x');\nexport const M = c.model('Person', new Schema({ a: String }));`,
      'people',
    ],
  ])('finds the collection through %s', (_name, code, collection) => {
    expect(models(code)).toMatchObject([
      { name: 'Person', collection, fields: { a: { type: 'String' } } },
    ]);
  });

  it('merges schemas from other files, spreads and schema.add', () => {
    expect(
      models(
        `import { base, Address } from './base';
const s = new Schema({ ...base, name: String, home: Address });
s.add({ late: { type: Boolean, required: true } });
export const M = model('User', s);`,
        {
          'src/base.ts': `import { Schema } from 'mongoose';\nexport const base = { tenant: { type: String, required: true } };\nexport const Address = new Schema({ city: String });`,
        },
      )[0]!.fields,
    ).toEqual({
      tenant: { type: 'String', required: true },
      name: { type: 'String', required: false },
      home: { type: 'Object', required: false },
      'home.city': { type: 'String', required: false },
      late: { type: 'Boolean', required: true },
    });
  });

  it('expands a local helper around mongoose.model at the place it is used', () => {
    expect(
      models(
        `export function define(name: string, schema: Schema) { return mongoose.models[name] ?? mongoose.model(name, schema); }`,
        {
          'src/user.ts': `import { Schema } from 'mongoose';\nimport { define } from './models';\nexport const User = define('User', new Schema({ a: String }));`,
        },
      ),
    ).toMatchObject([
      {
        name: 'User',
        collection: 'users',
        file: 'src/user.ts',
        location: { line: 3 },
        fields: { a: {} },
      },
    ]);
  });

  it('does not invent models from unrelated calls or lookups', () => {
    expect(
      extract({
        'src/a.ts': `import mongoose from 'mongoose';
const three = { model: (name: string, x: object) => name };
three.model('Chair', { a: 1 });
export const User = mongoose.model('User');`,
      }).dbModels,
    ).toEqual([]);
  });
});

describe('accesses', () => {
  const accesses = (code: string, more: FileMap = {}) =>
    extract({
      'src/user.ts': `${IMPORT}export const User = model('User', new Schema({ name: String }));`,
      'src/a.ts': `import { User } from './user';\n${code}`,
      ...more,
    }).dbAccesses.map(
      (a) => `${a.mode} ${a.collection} [${a.fields.join(',')}] ${a.location.line}`,
    );

  it('covers model reads and writes with the fields they name', () => {
    expect(
      accesses(`User.find({ name: 'x', $or: [{ age: { $gt: 1 } }, { 'address.city': 'y' }] }).select('email -secret').sort({ createdAt: -1 });
User.findById(id, 'nick');
User.countDocuments();
User.distinct('plan', { active: true });
User.create({ name: 'x', email: 'y' });
User.updateOne({ _id: id }, { $set: { name: 'x' }, $unset: { old: '' }, $inc: { hits: 1 } });
User.findByIdAndUpdate(id, { title: 'x' });
User.deleteMany({ stale: true });
new User({ name: 'x' }).save();
User.bulkWrite([{ updateOne: { filter: { a: 1 }, update: { $set: { b: 2 } } } }]);
async function f() { const user = await User.findOne({ slug: 1 }); user.name = 'z'; await user.save(); }`),
    ).toEqual([
      'read users [address.city,age,createdAt,email,name,secret] 2',
      'read users [nick] 3',
      'read users [] 4',
      'read users [active,plan] 5',
      'write users [email,name] 6',
      'write users [_id,hits,name,old] 7',
      'write users [title] 8',
      'write users [stale] 9',
      'write users [name] 10',
      'write users [a,b] 11',
      'read users [slug] 12',
      'write users [] 12',
    ]);
  });

  it('covers the native driver, also through variables, helpers and constants', () => {
    expect(
      accesses(`const C = { orders: 'orders' } as const;
declare const db: any;
const orders = db.collection(C.orders);
orders.findOne({ total: 1 }, { projection: { id: 1 } });
const users = () => db.collection('users');
users().insertOne({ name: 'x' });
db.collection(process.env.NAME).find({});`),
    ).toEqual(['read orders [id,total] 5', 'write users [name] 7']);
  });

  it('includes the collections an aggregation joins or writes', () => {
    expect(
      accesses(`User.aggregate([
  { $match: { active: true } },
  { $lookup: { from: 'orders', localField: 'orderIds', foreignField: 'key', as: 'orders' } },
  { $group: { _id: '$plan', n: { $sum: '$spent' } } },
  { $sort: { n: -1 } },
  { $out: 'stats' },
]);`),
    ).toEqual([
      'read users [active,orderIds,plan,spent] 2',
      'read orders [key] 4',
      'write stats [] 7',
    ]);
  });

  it('ignores arrays, Maps, tests and migrations', () => {
    expect(
      accesses(`const list = [1, 2];\nlist.find((x) => x > 1);\nnew Map().delete('x');`, {
        'src/a.test.ts': `import { User } from './user';\nUser.find();`,
        'migrations/1-x.js': `export const up = (db) => db.collection('users').find();`,
      }),
    ).toEqual([]);
  });
});
