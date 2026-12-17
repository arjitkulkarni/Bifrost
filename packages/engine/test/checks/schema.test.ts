import { evidenceDraftSchema, nodeId, type EvidenceDraft } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { analyzeMigrations } from '../../src/checks/migrations';
import type { DbModelInfo, MigrationInfo } from '../../src/types';
import { API, BASE_SHA, change, HEAD_SHA, migration, model, op, repo, required } from './builders';

const FILE = 'migrations/002-users.js';

/** Evidence about Mongoose schema changes, without the evidence about the migration file itself. */
function schemaEvidence(
  before: DbModelInfo[],
  after: DbModelInfo[],
  migrations: MigrationInfo[] = [],
): EvidenceDraft[] {
  return analyzeMigrations({
    base: [repo({ sha: BASE_SHA, dbModels: before })],
    head: [repo({ dbModels: after, migrations })],
    changes: [change('src/models/User.ts'), ...migrations.map((m) => change(m.file, 'added'))],
    prRepoKey: API,
    baseSha: BASE_SHA,
    headSha: HEAD_SHA,
  })
    .map((d) => {
      evidenceDraftSchema.parse(d);
      return d;
    })
    .filter((d) => d.key.startsWith('schema:'));
}

const kinds = (draft: EvidenceDraft | undefined) =>
  (draft?.details.risks as Array<{ kind: string }>).map((r) => r.kind);

describe('schema changes without a migration', () => {
  it('warns when a field becomes required', () => {
    const [draft] = schemaEvidence(
      [model({ email: 'String' })],
      [model({ email: required('String') })],
    );
    expect(draft).toMatchObject({
      key: `schema:${API}/users`,
      category: 'database_migration',
      status: 'warning',
      severity: 'medium',
      required: false,
      source: { file: 'src/models/User.ts', line: 10 },
    });
    expect(draft!.summary).toContain('email is now required');
    expect(draft!.summary).toContain('No new migration in this pull request handles this');
    expect(draft!.relatedNodeIds).toEqual([
      nodeId.collection('users'),
      nodeId.module(API, 'src/models/User.ts'),
    ]);
  });

  it('warns about a rename and presents it as a likely rename, not a fact', () => {
    const [draft] = schemaEvidence(
      [model({ name: 'String', age: 'Number' })],
      [model({ fullName: 'String', age: 'Number' })],
    );
    expect(draft!.status).toBe('warning');
    expect(draft!.summary).toContain('name is gone and fullName has the same type');
    expect(draft!.summary).toContain('looks like a rename');
  });

  it('prefers a similarly named field over others of the same type', () => {
    const [draft] = schemaEvidence(
      [model({ name: 'String' })],
      [model({ fullName: 'String', phone: 'String' })],
    );
    expect(draft!.details.risks).toEqual([
      expect.objectContaining({ kind: 'possible_rename', fields: ['name', 'fullName'] }),
    ]);
  });

  it('does not explain two removed fields with the same new field when one name fits better', () => {
    const [draft] = schemaEvidence(
      [model({ name: 'String', zip: 'String' })],
      [model({ fullName: 'String' })],
    );
    expect(draft!.details.risks).toEqual([
      expect.objectContaining({ kind: 'possible_rename', fields: ['name', 'fullName'] }),
    ]);
  });

  it('warns once, as a rename, when the new field is also required', () => {
    const [draft] = schemaEvidence(
      [model({ name: required('String') })],
      [model({ fullName: required('String') })],
    );
    expect(kinds(draft)).toEqual(['possible_rename']);
  });

  it('warns about a new required field, a changed type and a changed collection', () => {
    const [draft] = schemaEvidence(
      [model({ age: 'String' })],
      [model({ age: 'Number', plan: required('Boolean') }, { collection: 'accounts' })],
    );
    expect(draft!.status).toBe('warning');
    expect(kinds(draft)).toEqual(['collection_changed', 'type_changed', 'new_required']);
    expect(draft!.relatedNodeIds).toContain(nodeId.collection('accounts'));
    expect(draft!.relatedNodeIds).toContain(nodeId.collection('users'));
  });
});

describe('schema changes with a migration', () => {
  const before = [model({ name: 'String' })];
  const after = [model({ fullName: 'String' })];

  it('passes when the migration handles the same field', () => {
    const [draft] = schemaEvidence(before, after, [
      migration(FILE, [op('renameField', { field: 'name', to: 'fullName' })]),
    ]);
    expect(draft).toMatchObject({ status: 'passed', severity: 'info' });
    expect(draft!.summary).toContain('read, not executed');
  });

  it('still warns when the migration does something unrelated', () => {
    const unrelated = [
      migration(FILE, [op('createIndex')]),
      migration('migrations/003.js', [op('renameField', { collection: 'orders', field: 'name' })]),
    ];
    expect(schemaEvidence(before, after, unrelated)[0]!.status).toBe('warning');
  });

  it.each([
    ['only removes the old field', op('dropField', { field: 'name' })],
    ['renames in the other direction', op('renameField', { field: 'fullName', to: 'name' })],
    ['renames to another name', op('renameField', { field: 'name', to: 'displayName' })],
  ])('still warns when the migration %s', (_name, operation) => {
    const [draft] = schemaEvidence(before, after, [migration(FILE, [operation])]);
    expect(draft!.status).toBe('warning');
  });

  it('does not count an edit of a migration that the databases already ran', () => {
    const rename = op('renameField', { field: 'name', to: 'fullName' });
    const drafts = analyzeMigrations({
      base: [repo({ dbModels: before, migrations: [migration(FILE, [op('createIndex')])] })],
      head: [repo({ dbModels: after, migrations: [migration(FILE, [rename])] })],
      changes: [change('src/models/User.ts'), change(FILE)],
      prRepoKey: API,
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
    });
    expect(drafts.find((d) => d.key.startsWith('schema:'))!.status).toBe('warning');
  });

  it('warns when the collection is renamed to something the model does not use', () => {
    const moved = [model({ name: 'String' }, { collection: 'accounts' })];
    const status = (to: string) =>
      schemaEvidence(before, moved, [migration(FILE, [op('renameCollection', { to })])])[0]!.status;
    expect(status('accounts')).toBe('passed');
    expect(status('people')).toBe('warning');
  });

  it.each([
    ['an unreadable step', op('unknown', { collection: undefined })],
    ['a data update without visible fields', op('updateData')],
  ])('is unknown when the migration contains %s', (_name, operation) => {
    const [draft] = schemaEvidence(before, after, [migration(FILE, [operation])]);
    expect(draft).toMatchObject({ status: 'unknown', required: false });
  });

  it('is unknown when no operation of the migration could be recognised', () => {
    expect(schemaEvidence(before, after, [migration(FILE, [])])[0]!.status).toBe('unknown');
  });
});

describe('schema changes that existing documents already satisfy', () => {
  it.each([
    ['an added optional field', [model({ a: 'String' })], [model({ a: 'String', b: 'Number' })]],
    ['a field that becomes optional', [model({ a: required('String') })], [model({ a: 'String' })]],
    ['a removed field', [model({ a: 'String', b: 'Number' })], [model({ a: 'String' })]],
    ['a new model', [], [model({ a: required('String') })]],
    ['a removed model', [model({ a: 'String' })], []],
  ])('passes %s', (_name, before, after) => {
    const drafts = schemaEvidence(before, after);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ status: 'passed', severity: 'info', required: false });
    // A schema comparison proves nothing about the rest of the module.
    expect(drafts[0]!.relatedNodeIds).toEqual([nodeId.collection('users')]);
  });

  it('produces no evidence when a model only moves or is reformatted', () => {
    const before = model({ a: 'String', b: required('Number') });
    const after = { ...before, location: { ...before.location, line: 99 } };
    expect(schemaEvidence([before], [after])).toEqual([]);
    const moved = { ...before, file: 'src/db/user.ts' };
    expect(schemaEvidence([before], [moved])).toEqual([]);
  });
});

describe('several models', () => {
  it('compares same-named models of two services with their own earlier version', () => {
    const a = model({ x: 'String' }, { file: 'services/a/User.ts', collection: 'a_users' });
    const b = model({ y: 'String' }, { file: 'services/b/User.ts', collection: 'b_users' });
    const changed = { ...b, fields: { y: required('String') } };
    const drafts = schemaEvidence([a, b], [changed, a]);
    expect(drafts.map((d) => [d.key, d.status])).toEqual([[`schema:${API}/b_users`, 'warning']]);
  });

  it('keeps keys unique when two changed models share a collection', () => {
    const cat = model({ a: 'String' }, { name: 'Cat', collection: 'pets' });
    const dog = model({ b: 'String' }, { name: 'Dog', collection: 'pets' });
    const drafts = schemaEvidence(
      [cat, dog],
      [
        { ...cat, fields: { a: required('String') } },
        { ...dog, fields: { b: required('String') } },
      ],
    );
    expect(drafts).toHaveLength(2);
    expect(new Set(drafts.map((d) => d.key)).size).toBe(2);
  });

  it('claims nothing about models when there is no base version', () => {
    const drafts = analyzeMigrations({
      base: [],
      head: [repo({ dbModels: [model({ a: required('String') })] })],
      changes: [change('src/models/User.ts', 'added')],
      prRepoKey: API,
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
    });
    expect(drafts).toEqual([]);
  });

  it('handles prototype-polluting field names', () => {
    const hostile = (isRequired: boolean) => ({
      ...model({}),
      fields: Object.fromEntries(
        ['__proto__', 'constructor'].map((f) => [f, { type: 'String', required: isRequired }]),
      ),
    });
    const [draft] = schemaEvidence([hostile(false)], [hostile(true)]);
    expect(draft!.status).toBe('warning');
    expect(kinds(draft)).toEqual(['now_required', 'now_required']);
    expect(schemaEvidence([model({})], [hostile(false)])[0]!.details.addedFields).toEqual([
      '__proto__',
      'constructor',
    ]);
  });
});
