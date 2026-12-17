import { evidenceDraftSchema, nodeId, type EvidenceDraft } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { analyzeMigrations } from '../../src/checks/migrations';
import type { FileChange, MigrationInfo, RepoModel } from '../../src/types';
import {
  access,
  API,
  BASE_SHA,
  change,
  config,
  deepFreeze,
  HEAD_SHA,
  migration,
  model,
  moduleInfo,
  op,
  repo,
  WEB,
} from './builders';

const FILE = 'migrations/20261214-change-users.js';

function run(input: {
  base?: RepoModel[];
  head: RepoModel[];
  changes?: FileChange[];
}): EvidenceDraft[] {
  const drafts = analyzeMigrations({
    base: input.base ?? [repo({ sha: BASE_SHA })],
    head: input.head,
    changes: input.changes ?? [change(FILE, 'added')],
    prRepoKey: API,
    baseSha: BASE_SHA,
    headSha: HEAD_SHA,
  });
  for (const draft of drafts) evidenceDraftSchema.parse(draft);
  return drafts;
}

/** Runs the check for one new migration and returns the single evidence item. */
function judge(
  operations: MigrationInfo['operations'],
  overrides: Partial<RepoModel> = {},
  info: Partial<MigrationInfo> = {},
): EvidenceDraft {
  const drafts = run({
    base: [repo({ dbModels: overrides.dbModels ?? [] })],
    head: [repo({ migrations: [migration(FILE, operations, info)], ...overrides })],
  });
  expect(drafts).toHaveLength(1);
  return drafts[0]!;
}

describe('nothing to check', () => {
  it('produces no evidence when the PR touches neither migrations nor models', () => {
    const migrations = [migration('migrations/001.js', [op('dropField', { field: 'name' })])];
    const same = { migrations, dbModels: [model({ name: 'String' })] };
    expect(
      run({ base: [repo(same)], head: [repo(same)], changes: [change('src/app.ts')] }),
    ).toEqual([]);
  });

  it('ignores migrations changed in another repository', () => {
    const head = [repo({ migrations: [migration(FILE, [op('dropField', { field: 'name' })])] })];
    expect(run({ head, base: head, changes: [change(FILE, 'added', { repoKey: WEB })] })).toEqual(
      [],
    );
  });

  it('ignores documentation and rollback scripts in the migrations directory', () => {
    const drafts = run({
      head: [repo()],
      changes: [
        change('migrations/README.md'),
        change('migrations/001.down.sql', 'added'),
        change('migrations/data.json', 'added'),
      ],
    });
    expect(drafts).toEqual([]);
  });

  it('returns nothing for an unknown repository', () => {
    expect(run({ head: [repo({ repoKey: WEB })] })).toEqual([]);
  });
});

describe('destructive operations on data that head code uses', () => {
  it('fails as critical when code reads a renamed field, citing both locations', () => {
    const draft = judge([op('renameField', { field: 'name', to: 'fullName', line: 7 })], {
      dbAccesses: [access('src/services/userService.ts', 42, ['name'])],
    });
    expect(draft).toMatchObject({
      key: `migration:${API}/${FILE}`,
      category: 'database_migration',
      status: 'failed',
      severity: 'critical',
      required: true,
      executor: 'static',
      source: { repoKey: API, file: FILE, line: 7, baseSha: BASE_SHA, headSha: HEAD_SHA },
    });
    expect(draft.summary).toContain('Line 7 renames users.name to fullName');
    expect(draft.summary).toContain('src/services/userService.ts:42 (read)');
    expect(draft.summary).toContain('not executed');
    expect(draft.relatedNodeIds).toEqual([
      nodeId.collection('users'),
      nodeId.migration(API, FILE),
      nodeId.module(API, 'src/services/userService.ts'),
    ]);
  });

  it('counts writes as use', () => {
    const draft = judge([op('dropField', { field: 'name' })], {
      dbAccesses: [access('src/a.ts', 3, ['name'], { mode: 'write' })],
    });
    expect(draft.status).toBe('failed');
    expect(draft.summary).toContain('src/a.ts:3 (written)');
  });

  it('fails as high when only a schema still declares the field', () => {
    const draft = judge([op('dropField', { field: 'name' })], {
      dbModels: [model({ name: 'String' })],
    });
    expect(draft).toMatchObject({ status: 'failed', severity: 'high', required: true });
    expect(draft.summary).toContain('src/models/User.ts:10 (declared)');
  });

  it.each([
    ['dropCollection', {}],
    ['renameCollection', { to: 'accounts' }],
    ['sqlDropTable', {}],
  ] as const)('fails when code uses a collection removed by %s', (kind, extra) => {
    const draft = judge([op(kind, extra)], { dbAccesses: [access('src/a.ts', 3, [])] });
    expect(draft).toMatchObject({ status: 'failed', severity: 'critical', required: true });
  });

  it('fails for SQL columns regardless of case, quoting and schema', () => {
    const draft = judge(
      [op('sqlDropColumn', { collection: 'public."Users"', field: 'Full_Name' })],
      { dbAccesses: [access('src/a.ts', 3, ['full_name'])] },
    );
    expect(draft.status).toBe('failed');
  });

  it('treats MongoDB names as case-sensitive', () => {
    const otherCollection = judge([op('dropCollection', { collection: 'Users' })], {
      dbAccesses: [access('src/a.ts', 3, [])],
    });
    expect(otherCollection.status).toBe('warning');
    const draft = judge([op('dropField', { field: 'Name' })], {
      dbAccesses: [access('src/a.ts', 3, ['name'])],
    });
    expect(draft.status).toBe('warning');
  });

  it('links a dropped parent to reads of nested fields, but not the other way round', () => {
    const reads = (field: string) => ({ dbAccesses: [access('src/a.ts', 3, [field])] });
    expect(judge([op('dropField', { field: 'address' })], reads('address.city')).status).toBe(
      'failed',
    );
    expect(judge([op('dropField', { field: 'address.city' })], reads('address')).status).toBe(
      'warning',
    );
    expect(judge([op('dropField', { field: 'name' })], reads('nameHistory')).status).toBe(
      'warning',
    );
  });

  it('fails for another repository that uses the same collection, and states the assumption', () => {
    const worker = repo({
      repoKey: 'acme/worker',
      dbAccesses: [access('src/job.ts', 9, ['name'], { repoKey: 'acme/worker' })],
    });
    const head = repo({ migrations: [migration(FILE, [op('dropField', { field: 'name' })])] });
    const [draft] = run({ base: [repo(), worker], head: [head, worker] });
    expect(draft).toMatchObject({ status: 'failed', severity: 'high' });
    expect(draft!.summary).toContain('acme/worker src/job.ts:9 (read)');
    expect(draft!.summary).toContain('assumes both use the same database');
    expect(draft!.relatedNodeIds).toContain(nodeId.module('acme/worker', 'src/job.ts'));
  });

  it('does not match a repository that is configured for a different kind of database', () => {
    const worker = repo({
      repoKey: 'acme/worker',
      config: config({ database: { kind: 'sql' } }),
      dbAccesses: [access('src/job.ts', 9, ['name'], { repoKey: 'acme/worker' })],
    });
    const head = repo({ migrations: [migration(FILE, [op('dropField', { field: 'name' })])] });
    expect(run({ base: [repo(), worker], head: [head, worker] })[0]!.status).toBe('warning');
  });

  it('does not count tests or other migrations as code that uses the field', () => {
    const draft = judge([op('dropField', { field: 'name' })], {
      modules: [moduleInfo('src/fixtures/users.ts', { isTest: true })],
      dbAccesses: [
        access('tests/user.test.ts', 4, ['name']),
        access('src/fixtures/users.ts', 4, ['name']),
        access('migrations/001-old.js', 4, ['name']),
        access(FILE, 4, ['name']),
      ],
    });
    expect(draft.status).toBe('warning');
  });

  it('cites a bounded number of locations in the text and counts the rest', () => {
    const draft = judge([op('dropField', { field: 'name' })], {
      dbAccesses: Array.from({ length: 250 }, (_, i) => access('src/a.ts', i + 1, ['name'])),
    });
    expect(draft.summary).toContain('and 247 more');
    const [finding] = draft.details.findings as Array<Record<string, unknown>>;
    expect(finding!.references).toHaveLength(100);
    expect(finding!.referencesTotal).toBe(250);
  });
});

describe('type changes', () => {
  const retype = [op('changeType', { field: 'age', to: 'int' })];

  it('fails when the model still declares the old type', () => {
    const draft = judge(retype, { dbModels: [model({ age: 'String' })] });
    expect(draft).toMatchObject({ status: 'failed', severity: 'high', required: true });
    expect(draft.summary).toContain('the model still declares String');
  });

  it('fails when code uses the field and nothing declares the new type', () => {
    const draft = judge(retype, { dbAccesses: [access('src/a.ts', 3, ['age'])] });
    expect(draft).toMatchObject({ status: 'failed', severity: 'high' });
  });

  it('warns when the model already declares the new type', () => {
    const draft = judge(retype, {
      dbModels: [model({ age: 'Number' })],
      dbAccesses: [access('src/a.ts', 3, ['age'])],
    });
    expect(draft).toMatchObject({ status: 'warning', required: false });
    expect(draft.summary).toContain('already declares the new type');
  });

  it('is unknown when either type cannot be read', () => {
    const uses = { dbAccesses: [access('src/a.ts', 3, ['age'])] };
    const noTarget = judge([op('changeType', { field: 'age' })], uses);
    expect(noTarget).toMatchObject({ status: 'unknown', required: true });
    const mixed = judge(retype, { dbModels: [model({ age: 'Mixed' })] });
    expect(mixed).toMatchObject({ status: 'unknown', required: true });
  });
});

describe('destructive operations that do not break code', () => {
  it('warns when nothing uses the field', () => {
    const draft = judge([op('dropField', { field: 'legacy' })], {
      dbAccesses: [access('src/a.ts', 3, ['name'])],
    });
    expect(draft).toMatchObject({ status: 'warning', required: false });
    expect(draft.summary).toContain('No use of this field was found');
  });

  it('says when queries hide which fields they use', () => {
    const draft = judge([op('dropField', { field: 'legacy' })], {
      dbAccesses: [access('src/a.ts', 3, []), access('src/b.ts', 4, [])],
    });
    expect(draft.summary).toContain('2 queries on this collection do not show which fields');
  });

  it('warns instead of failing when a later step creates the same name again', () => {
    const uses = { dbAccesses: [access('src/a.ts', 3, ['age'])] };
    const swap = [
      op('sqlAddColumn', { field: 'age_new' }),
      op('sqlDropColumn', { field: 'age', line: 6 }),
      op('sqlRenameColumn', { field: 'age_new', to: 'age', line: 7 }),
    ];
    const draft = judge(swap, uses);
    expect(draft.status).toBe('warning');
    expect(draft.summary).toContain('A later step creates the same name again');
    // The order matters: creating it first does not help.
    expect(judge([swap[2]!, swap[0]!, swap[1]!], uses).status).toBe('failed');
  });

  it.each([
    [op('dropCollection'), op('createCollection')],
    [op('sqlDropTable'), op('sqlCreateTable', { collection: 'USERS' })],
    [
      op('renameCollection', { to: 'old' }),
      op('renameCollection', { collection: 'x', to: 'users' }),
    ],
  ])('accepts a collection that is replaced by a new one (%#)', (remove, create) => {
    const uses = { dbAccesses: [access('src/a.ts', 3, [])] };
    expect(judge([remove, create], uses).status).toBe('warning');
    expect(judge([create, remove], uses).status).toBe('failed');
  });

  it('finds the later step in a migration file that runs after this one', () => {
    const later = 'migrations/20261215-restore.js';
    const [draft] = run({
      head: [
        repo({
          migrations: [
            migration(later, [op('addField', { field: 'name' })]),
            migration(FILE, [op('dropField', { field: 'name' })]),
          ],
          dbAccesses: [access('src/a.ts', 3, ['name'])],
        }),
      ],
    });
    expect(draft!.status).toBe('warning');
  });

  it('does not count on a later migration that the databases already ran', () => {
    const deployed = migration('migrations/20261215-add-name.js', [
      op('addField', { field: 'name' }),
    ]);
    const [draft] = run({
      base: [repo({ migrations: [deployed] })],
      head: [
        repo({
          migrations: [migration(FILE, [op('dropField', { field: 'name' })]), deployed],
          dbAccesses: [access('src/a.ts', 3, ['name'])],
        }),
      ],
    });
    expect(draft).toMatchObject({ status: 'failed', required: true });
    expect(draft!.summary).toContain('will not run it again');
  });

  it('warns about operations that delete data without removing a name', () => {
    expect(judge([op('updateData', { destructive: true })]).status).toBe('warning');
    const index = judge([op('dropIndex', { destructive: true })]);
    expect(index.status).toBe('warning');
    expect(index.summary).toContain('unique index');
  });
});

describe('rollback and history', () => {
  const safe = [op('createIndex')];

  it('passes a safe, reversible migration and says it was not executed', () => {
    const draft = judge(safe);
    expect(draft).toMatchObject({ status: 'passed', severity: 'info', required: false });
    expect(draft.summary).toContain('creates an index on users');
    expect(draft.summary).toContain('read, not executed');
    expect(draft.details.executed).toBe(false);
  });

  it('warns when there is no down step', () => {
    const draft = judge(safe, {}, { hasDown: false });
    expect(draft.status).toBe('warning');
    expect(draft.title).toContain('cannot be rolled back');
  });

  it('warns when an existing migration is edited', () => {
    const [draft] = run({
      base: [repo({ migrations: [migration(FILE, safe)] })],
      head: [repo({ migrations: [migration(FILE, [...safe, op('createCollection')])] })],
      changes: [change(FILE)],
    });
    expect(draft).toMatchObject({ status: 'warning', details: { changeKind: 'modified' } });
    expect(draft!.summary).toContain('already existed');
  });

  it('does not blame the PR for a conflict that the edited migration already had', () => {
    const existing = migration(FILE, [op('dropField', { field: 'name' })]);
    const uses = { dbAccesses: [access('src/a.ts', 3, ['name'])] };
    const before = repo({ migrations: [existing], ...uses });
    const [old] = run({ base: [before], head: [before], changes: [change(FILE)] });
    expect(old!.status).toBe('warning');
    expect(old!.summary).toContain('already in the migration before the pull request');

    const [added] = run({
      base: [repo({ migrations: [migration(FILE, safe)] })],
      head: [before],
      changes: [change(FILE)],
    });
    expect(added!.status).toBe('failed');
  });

  it('warns when an existing migration is renamed, and names the old file', () => {
    const old = 'migrations/001-index.js';
    const [draft] = run({
      base: [repo({ migrations: [migration(old, safe)] })],
      head: [repo({ migrations: [migration(FILE, safe)] })],
      changes: [change(FILE, 'renamed', { previousPath: old })],
    });
    expect(draft!.status).toBe('warning');
    expect(draft!.summary).toContain(`already existed as ${old}`);
  });

  it('treats a file moved into the migrations directory as new', () => {
    const [draft] = run({
      head: [repo({ migrations: [migration(FILE, safe)] })],
      changes: [change(FILE, 'renamed', { previousPath: 'drafts/index.js' })],
    });
    expect(draft!.status).toBe('passed');
  });

  it('warns when an existing migration is deleted', () => {
    const [draft] = run({
      base: [repo({ migrations: [migration(FILE, safe)] })],
      head: [repo()],
      changes: [change(FILE, 'removed')],
    });
    expect(draft).toMatchObject({ status: 'warning', details: { changeKind: 'removed' } });
    expect(draft!.summary).toContain('now deleted');
  });

  it('never judges a rollback script as a migration, even if it is listed as one', () => {
    const down = 'migrations/001.down.sql';
    const drafts = run({
      head: [
        repo({
          migrations: [migration(down, [op('sqlDropTable')])],
          dbAccesses: [access('src/a.ts', 3, ['name'])],
        }),
      ],
      changes: [change(down, 'added')],
    });
    expect(drafts).toEqual([]);
  });

  it('warns when only the paired rollback file is deleted', () => {
    const file = 'migrations/001.up.sql';
    const [draft] = run({
      base: [repo({ migrations: [migration(file, safe)] })],
      head: [repo({ migrations: [migration(file, safe, { hasDown: false })] })],
      changes: [change('migrations/001.down.sql', 'removed')],
    });
    expect(draft).toMatchObject({ status: 'warning', details: { changeKind: 'down_removed' } });
  });
});

describe('content that cannot be read', () => {
  it('is unknown and required for an opaque operation', () => {
    const draft = judge([op('unknown', { collection: undefined, line: 12 })]);
    expect(draft).toMatchObject({ status: 'unknown', required: true, source: { line: 12 } });
    expect(draft.summary).toContain('Line 12');
  });

  it('is unknown when the target of a destructive operation is not visible', () => {
    expect(judge([op('dropField', { field: undefined })]).status).toBe('unknown');
    expect(judge([op('dropCollection', { collection: undefined })]).status).toBe('unknown');
  });

  it('is unknown when no operation was recognised', () => {
    expect(judge([]).status).toBe('unknown');
  });

  it('never passes when the extractor could not read part of the file', () => {
    const diagnostics = [
      {
        level: 'warning' as const,
        code: 'unsupported_migration' as const,
        message: 'dynamic collection',
        location: { repoKey: API, file: FILE, line: 3 },
      },
    ];
    expect(judge([op('createIndex')], { diagnostics })).toMatchObject({
      status: 'unknown',
      required: true,
    });
    expect(run({ head: [repo({ diagnostics })] })[0]).toMatchObject({
      status: 'unknown',
      required: true,
    });
  });

  it('reports an unrecognised script in the directory without holding up the decision', () => {
    const drafts = run({ head: [repo()], changes: [change('migrations/0001_init.py', 'added')] });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ status: 'unknown', required: false });
  });

  it('still fails when a proven break sits next to an unreadable step, and mentions both', () => {
    const draft = judge([op('unknown', { line: 3 }), op('dropField', { field: 'name' })], {
      dbAccesses: [access('src/a.ts', 3, ['name'])],
    });
    expect(draft.status).toBe('failed');
    expect(draft.summary).toContain('Line 3 runs an operation that could not be read');
  });

  it('does not copy raw statements into evidence', () => {
    const draft = judge([op('unknown', { detail: "CREATE USER x PASSWORD 'hunter2'" })]);
    expect(JSON.stringify(draft)).not.toContain('hunter2');
  });
});

describe('robustness', () => {
  it('is deterministic, order-independent and does not mutate its input', () => {
    const files = ['migrations/003.js', 'migrations/001.js', 'migrations/002.js'];
    const build = (order: string[]) => ({
      head: [
        repo({
          migrations: order.map((f) => migration(f, [op('dropField', { field: 'name' })])),
          dbAccesses: [access('src/b.ts', 2, ['name']), access('src/a.ts', 9, ['name'])],
        }),
      ],
      changes: order.map((f) => change(f, 'added')),
    });
    const first = run(deepFreeze(build(files)));
    const second = run(deepFreeze(build([...files].reverse())));
    expect(second).toEqual(first);
    expect(first.map((d) => d.key)).toEqual([...first.map((d) => d.key)].sort());
    expect(new Set(first.map((d) => d.key)).size).toBe(3);
  });

  it('handles prototype-polluting names as ordinary names', () => {
    const fields = Object.fromEntries([
      ['constructor', { type: 'String', required: false }],
      ['__proto__', { type: 'String', required: false }],
    ]);
    for (const field of ['constructor', '__proto__', 'toString']) {
      const draft = judge([op('dropField', { field, collection: '__proto__' })], {
        dbModels: [{ ...model({}), collection: '__proto__', fields }],
      });
      expect(draft.status).toBe(field === 'toString' ? 'warning' : 'failed');
    }
    expect(({} as Record<string, unknown>).type).toBeUndefined();
  });

  it('stays fast for a very large migration', () => {
    const operations = Array.from({ length: 2_000 }, (_, i) =>
      op('dropField', { field: `f${i}`, line: i + 1 }),
    );
    const dbAccesses = Array.from({ length: 2_000 }, (_, i) => access('src/a.ts', i, [`g${i}`]));
    const started = performance.now();
    const draft = judge(operations, { dbAccesses });
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(draft.details.operations).toHaveLength(100);
    expect(draft.details.operationsTotal).toBe(2_000);
    expect(draft.summary.length).toBeLessThan(2_000);
  });
});
