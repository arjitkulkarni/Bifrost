import { describe, expect, it } from 'vitest';
import type { EvidenceRecordDTO } from '@bifrost/shared';
import { buildSeed } from '@/data/seed';
import { reports } from '@/testing/fixtures';
import { recorded } from './evidence/recorded';
import { evidenceFacts, leadSentence, type EvidenceFact } from './evidenceFacts';

const live = Object.entries(reports).flatMap(([name, report]) =>
  report.evidence.map((e) => ({ name: `${name} ${e.evidenceId}`, e })),
);
const { state } = buildSeed(Date.UTC(2026, 11, 15, 12));
const sample = Object.values(state.pulls).flatMap((pull) =>
  [...pull.evidence, ...(pull.fix?.results ?? [])].map((e) => ({
    name: `${pull.repoKey}#${pull.number} ${e.key}`,
    e,
  })),
);
const all = [...live, ...sample, ...Object.entries(recorded).map(([name, e]) => ({ name, e }))];

/** "Label: value", with code marked, so that a whole result reads like it does on the screen. */
const said = (facts: EvidenceFact[]) =>
  facts.map((f) => `${f.label}: ${f.code ? `\`${f.value}\`` : f.value}`);
const of = (report: keyof typeof reports, evidenceId: string) =>
  said(evidenceFacts(reports[report].evidence.find((e) => e.evidenceId === evidenceId)!));

describe('evidenceFacts', () => {
  it('says something short and complete about every record', () => {
    expect(all.length).toBeGreaterThan(150);
    for (const { name, e } of all) {
      const facts = evidenceFacts(e);
      expect(facts.length, name).toBeLessThanOrEqual(3);
      // A pass always has something to show for it; any other result may need its summary.
      if (e.status === 'passed') expect(facts, name).not.toEqual([]);
      for (const { label, value } of facts) {
        expect(value, name).not.toMatch(/undefined|null|NaN|\[object|\n/);
        expect(value.length, name).toBeGreaterThan(0);
        expect(value.length, name).toBeLessThanOrEqual(220);
        expect(label, name).toMatch(/^[A-Z][^:]*$/);
      }
      expect(new Set(facts.map((f) => f.label)).size, name).toBe(facts.length);
    }
  });

  it('names the field that is gone, every place that reads it, and its new name', () => {
    expect(of('blocked', 'E-001')).toEqual([
      'No longer returned: `name`',
      'Read in customer-web: `UserCard.tsx:8,9 and UserList.tsx:16`',
      'Possible rename: `name → fullName`',
    ]);
    // The sample stores the same finding in its own shape.
    const rename = sample.find(({ e }) => e.status === 'failed' && e.key.includes('CustomerPage'))!;
    expect(said(evidenceFacts(rename.e))).toEqual([
      'No longer returned: `plan`',
      'Read in customer-web: `CustomerPage.tsx:33`',
      'Possible rename: `plan → tier`',
    ]);
  });

  it('tells a field that was never there from one that is gone', () => {
    expect(of('blockedConsumer', 'E-001')[0]).toBe('Not in the response: `phone`');
    expect(of('blockedConsumer', 'E-002')[1]).toBe('Declared in customer-web: `users.ts:22`');
  });

  it('covers every other mistake the checks can find', () => {
    const facts = Object.fromEntries(
      Object.entries(recorded).map(([name, e]) => [name, said(evidenceFacts(e))]),
    );
    expect(facts).toEqual({
      removedEndpoint: [
        'Still called in customer-web: `users.ts:26`',
        'Was served in customer-api: `users.ts:20`',
        'Possible replacement: `GET /api/accounts/:param`',
      ],
      undeclaredVariable: [
        'Not declared: `LOG_LEVEL`',
        'Missing in: preview and production',
        'Used at: `server.ts:17`',
      ],
      missingVariable: [
        'Variable: `SESSION_SECRET`',
        'Missing in: preview',
        'Used at: `server.ts:15`',
      ],
      weakerRules: ['Weaker rules: 3', 'First change: checks.migrateUp was removed.'],
      droppedField: [
        'Removes: `users.plan`',
        'Still used in customer-api: `User.ts:31`',
        'Way back: No down step',
      ],
      secret: [
        'Found: AWS access key id in plain text.',
        'Where: `upload-backup.mjs:2`',
        'Searched: 8 changed files',
      ],
      typeErrors: [
        'First error: `src/services/userService.ts(52,14): error TS2322: Type \'"basic"\' is not assignable to type \'"free" | "pro"\'.`',
        'Command: `npm run typecheck`',
        'Exit code: 2',
      ],
      failedTests: [
        'Tests: 1 of 4 failed',
        'First failure: sorts by name, then by id, and leaves its input alone',
        expect.stringContaining('Message: `AssertionError [ERR_ASSERTION]: Expected values'),
      ],
      unclearCall: [
        'Called in customer-web: `orders.ts:18`',
        'Could mean: `GET /api/users/:param`',
      ],
      unservedCall: [
        'Called in customer-web: `orders.ts:10`',
        'Served by: No connected repository',
      ],
      wrongMethod: ['Called in customer-web: `orders.ts:14`', 'The path answers to: `GET`'],
      changedType: [
        'Type changed: `plan`',
        'From and to: `"free" | "pro" → { id: string; seats: number }`',
        'Read in customer-web: `UserCard.tsx:13`',
      ],
      changedDeclaredType: [
        'Type changed: `items.plan`',
        'From and to: `"free" | "pro" → { id: string; seats: number }`',
        'Used in customer-web: `users.ts:21`',
      ],
    });
  });

  it('chooses by what was executed, because a runner reports migrations as well', () => {
    expect(of('blocked', 'E-009')).toEqual(['Command: `npm run migrate:check`', 'Exit code: 0']);
    expect(of('blocked', 'E-004')).toEqual([
      'Renames: `users.name → fullName`',
      'Use in connected code: None found',
      'Way back: Has a down step',
    ]);
    expect(of('blocked', 'E-005')).toEqual([
      'Removed: `name`',
      'Added: `fullName`',
      'Migration: Covers this change',
    ]);
  });

  it('stays silent where only the summary knows the reason', () => {
    expect(of('incomplete', 'E-003')).toEqual([]);
    // The tests passed on the second try: their count would hide the warning.
    const retried = sample.filter(({ e }) => e.status === 'warning' && e.category === 'tests');
    expect(retried.length).toBeGreaterThan(0);
    for (const { name, e } of retried) expect(evidenceFacts(e), name).toEqual([]);
  });

  it('describes a preview by its wrong answers and a repository nobody could read', () => {
    const preview = {
      category: 'preview',
      executor: 'preview',
      status: 'failed',
      details: {
        deployment: 'https://accounts-git-rename.example.app',
        routes: [
          { path: '/api/health', expectStatus: 200, status: 200, durationMs: 80 },
          {
            path: '/api/users',
            expectStatus: 200,
            status: 500,
            durationMs: 91,
            error: 'Status 200 was expected and the answer was 500.',
          },
          { path: '/', expectStatus: 200, status: null, durationMs: null, error: 'No answer.' },
        ],
      },
    } satisfies Parameters<typeof evidenceFacts>[0];
    expect(said(evidenceFacts(preview))).toEqual([
      'Wrong answer: `/api/users: 500 instead of 200`',
      'No answer: `/`',
      'As declared: 1 of 3 routes',
    ]);
    const details = {
      changedNodes: 0,
      affectedNodes: 0,
      repositories: ['acme/billing'],
      unresolved: [],
    };
    expect(
      said(evidenceFacts({ category: 'impact', executor: 'static', status: 'unknown', details })),
    ).toEqual(['Could not be read: `acme/billing`']);
  });

  it('survives details of any shape', () => {
    const odd: unknown[] = [
      {},
      null,
      [],
      { operations: null, endpoint: null, command: null, routes: null, findings: null },
      { operations: [null, 3, {}], exitCode: 'x', command: 7 },
      { endpoint: 'GET /x', missingReads: [null, { field: null }, { field: 'a' }], findings: [1] },
      { routes: [{ path: '/', expectStatus: null, status: null }, null], changedNodes: null },
      { variable: 'A', environments: [null, { name: 'p' }], references: [{ file: 'a.ts' }] },
      { model: null, collection: null, risks: [{ message: 'x', migration: 'later' }] },
      { scannedFiles: '4', findings: [{ message: 'x', file: 3 }], unresolved: {} },
    ];
    const kinds = new Map(all.map(({ e }) => [`${e.category} ${e.executor}`, e]));
    for (const e of kinds.values())
      for (const details of odd)
        for (const status of ['passed', 'failed', 'unknown', 'not_run'] as const) {
          const given = { ...e, status, details } as EvidenceRecordDTO;
          for (const { value } of evidenceFacts(given))
            expect(value, JSON.stringify(details)).not.toMatch(/undefined|null|NaN|\[object/);
        }
  });
});

describe('leadSentence', () => {
  it('stops at the end of the first sentence and not inside of paths or numbers', () => {
    expect(
      leadSentence('Line 10 renames users.name to fullName. No use of this field was found.'),
    ).toBe('Line 10 renames users.name to fullName.');
    expect(leadSentence('8 parts were found on the map. 1 changed file is not part of it.')).toBe(
      '8 parts were found on the map.',
    );
    expect(leadSentence('Node v22.1 runs src/a.ts:4 in 1.5 s')).toBe(
      'Node v22.1 runs src/a.ts:4 in 1.5 s',
    );
  });
});
