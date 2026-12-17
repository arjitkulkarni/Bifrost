/**
 * Migration (migrate-mongo style): rename users.name to users.fullName.
 *
 * Reversible: `down` moves every value back under its old name, so no data is lost either way.
 */

export async function up(db) {
  await db
    .collection('users')
    .updateMany({ name: { $exists: true } }, { $rename: { name: 'fullName' } });
}

export async function down(db) {
  await db
    .collection('users')
    .updateMany({ fullName: { $exists: true } }, { $rename: { fullName: 'name' } });
}
