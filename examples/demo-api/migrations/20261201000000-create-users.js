/**
 * Migration (migrate-mongo style): unique index on users.email.
 *
 * Reversible: `down` drops exactly the index `up` created, by name, so a rollback leaves the
 * collection as it was. Checked by `npm run migrate:check` (scripts/migration-dry-run.mjs).
 */

export async function up(db) {
  await db
    .collection('users')
    .createIndex({ email: 1 }, { unique: true, name: 'users_email_unique' });
}

export async function down(db) {
  await db.collection('users').dropIndex('users_email_unique');
}
