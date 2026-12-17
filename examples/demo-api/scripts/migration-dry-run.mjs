#!/usr/bin/env node
/**
 * Runs every migration up and down against the documents in migration-fixtures.json.
 *
 * Each migration is applied, reverted and applied again. After the revert the documents and
 * indexes must be exactly what they were before, otherwise the migration cannot be rolled back.
 * Everything happens in memory: no database, no network, no installed packages.
 *
 * The stand-in database knows only the operations below. Anything else stops the run with an
 * error, so a migration that was not really exercised can never be reported as reversible.
 *
 * Exit code 0 when every migration is reversible, 1 otherwise.
 */
import { readdir, readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';

const MIGRATIONS = new URL('../migrations/', import.meta.url);
const FIXTURES = new URL('./migration-fixtures.json', import.meta.url);

const unsupported = (what) => new Error(`${what} is not supported by the dry run`);

class Collection {
  indexes = new Map();

  constructor(documents) {
    this.documents = documents;
  }

  async createIndex(key, { name = defaultIndexName(key), unique = false } = {}) {
    if (unique) this.#assertUnique(Object.keys(key), name);
    this.indexes.set(name, { key, unique });
    return name;
  }

  async dropIndex(name) {
    if (!this.indexes.delete(name)) throw new Error(`index ${name} does not exist`);
  }

  async updateMany(filter, update) {
    const matching = this.documents.filter((d) => matches(d, filter));
    for (const document of matching) applyUpdate(document, update);
    for (const [name, { key, unique }] of this.indexes)
      if (unique) this.#assertUnique(Object.keys(key), name);
    return { matchedCount: matching.length };
  }

  #assertUnique(fields, name) {
    const seen = new Set();
    for (const document of this.documents) {
      const value = JSON.stringify(fields.map((f) => document[f] ?? null));
      if (seen.has(value)) throw new Error(`duplicate value ${value} for unique index ${name}`);
      seen.add(value);
    }
  }
}

const defaultIndexName = (key) => Object.entries(key).flat().join('_');

/** Supports `{ field: value }` and `{ field: { $exists: boolean } }`. */
function matches(document, filter) {
  return Object.entries(filter).every(([field, condition]) => {
    if (field.startsWith('$')) throw unsupported(`The filter ${field}`);
    if (condition === null || typeof condition !== 'object') return document[field] === condition;
    const { $exists, ...others } = condition;
    if (typeof $exists !== 'boolean' || Object.keys(others).length > 0)
      throw unsupported(`The condition on ${field}`);
    return Object.hasOwn(document, field) === $exists;
  });
}

function applyUpdate(document, update) {
  for (const [operator, changes] of Object.entries(update)) {
    for (const [field, value] of Object.entries(changes)) {
      if (field.includes('.')) throw unsupported(`The nested field ${field}`);
      if (operator === '$set') document[field] = value;
      else if (operator === '$unset') delete document[field];
      else if (operator === '$rename') {
        if (!Object.hasOwn(document, field)) continue;
        document[value] = document[field];
        delete document[field];
      } else throw unsupported(`The update operator ${operator}`);
    }
  }
}

/** Proxies turn a call to an unknown method into a clear message instead of a TypeError. */
const strict = (target, label) =>
  new Proxy(target, {
    get(object, property) {
      // Awaiting the value asks for `then`, which is not a database call.
      if (property === 'then') return undefined;
      if (!(property in object)) throw unsupported(`${label}.${String(property)}`);
      const value = object[property];
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });

function createDatabase(fixtures) {
  const collections = new Map(
    Object.entries(fixtures).map(([name, documents]) => [
      name,
      new Collection(structuredClone(documents)),
    ]),
  );
  return {
    collection(name) {
      if (!collections.has(name)) collections.set(name, new Collection([]));
      return strict(collections.get(name), `collection('${name}')`);
    },
    /** Collections without content are left out: asking for one does not create it. */
    snapshot: () =>
      structuredClone(
        Object.fromEntries(
          [...collections]
            .filter(([, c]) => c.documents.length > 0 || c.indexes.size > 0)
            .map(([name, c]) => [
              name,
              { documents: c.documents, indexes: Object.fromEntries(c.indexes) },
            ]),
        ),
      ),
  };
}

/** Throws unless the migration can be applied, reverted without a trace, and applied again. */
async function checkMigration(file, database) {
  const migration = await import(new URL(file, MIGRATIONS).href);
  for (const step of ['up', 'down'])
    if (typeof migration[step] !== 'function') throw new Error(`it exports no ${step}() function`);

  const db = strict({ collection: database.collection }, 'db');
  const before = database.snapshot();
  await migration.up(db);
  const after = database.snapshot();
  await migration.down(db);
  if (!isDeepStrictEqual(database.snapshot(), before))
    throw new Error(`down() does not restore the previous state: ${difference(before, database)}`);
  await migration.up(db);
  if (!isDeepStrictEqual(database.snapshot(), after))
    throw new Error('running up() again after down() gives a different result');
}

/** Names what differs, without printing document contents. */
function difference(before, database) {
  const now = database.snapshot();
  const names = [...new Set([...Object.keys(before), ...Object.keys(now)])];
  return names
    .filter((name) => !isDeepStrictEqual(before[name], now[name]))
    .map((name) => {
      const old = before[name]?.documents ?? [];
      const changed = (now[name]?.documents ?? []).filter((d, i) => !isDeepStrictEqual(d, old[i]));
      return changed.length > 0
        ? `${changed.length} documents in ${name}`
        : `the indexes of ${name}`;
    })
    .join(', ');
}

const database = createDatabase(JSON.parse(await readFile(FIXTURES, 'utf8')));
const files = (await readdir(MIGRATIONS)).filter((file) => file.endsWith('.js')).sort();
const documents = Object.values(database.snapshot()).flatMap((c) => c.documents).length;

for (const file of files) {
  try {
    await checkMigration(file, database);
    console.log(`ok    ${file}`);
  } catch (error) {
    // Later migrations build on this one, so their results would mean nothing.
    console.error(`FAIL  ${file}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
console.log(
  `${files.length} of ${files.length} migrations ran up, down and up again on ${documents} fixture documents.`,
);
