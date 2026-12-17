import type { EvidenceCategory } from '@bifrost/shared';
import type { Mark } from './icons';

/**
 * Pull request #1 of acme/customer-api as the running API recorded it on 15 December 2026, before
 * and after the commit that fixed it. The answers themselves are 75 KB each, so this is a short
 * copy for the sections below the first screen. landing.test.tsx scores it with the engine and expects the recorded numbers.
 */

export type Version = 'renamed' | 'both';

type Outcome = [status: Mark, says: string, ms?: number];

export interface Result {
  id: string;
  /** What was checked, short enough for a table. */
  name: string;
  category: EvidenceCategory;
  /** A decision needs this result. Without it the answer is Incomplete. */
  required: boolean;
  /** Set when a runner executed something. Everything else is read from the source. */
  command?: string;
  renamed: Outcome;
  both: Outcome;
}

const result = (
  id: string,
  category: EvidenceCategory,
  required: boolean,
  name: string,
  renamed: Outcome,
  both: Outcome = renamed,
  command?: string,
): Result => ({ id, category, required, name, renamed, both, command });

const usesEverything = (endpoint: string): Outcome => [
  'passed',
  `${endpoint} provides everything that acme/customer-web uses`,
];

export const RESULTS: Result[] = [
  result(
    'E-001',
    'api_contract',
    true,
    'GET /api/users/:param',
    ['failed', 'GET /api/users/:param does not return name, which acme/customer-web reads'],
    usesEverything('GET /api/users/:param'),
  ),
  result(
    'E-002',
    'api_contract',
    true,
    'GET /api/users',
    ['failed', 'GET /api/users does not return items.name, which acme/customer-web reads'],
    usesEverything('GET /api/users'),
  ),
  result('E-003', 'impact', false, 'Impact traced', [
    'passed',
    'Every changed file was traced, and the change reaches acme/customer-web',
  ]),
  result('E-004', 'database_migration', false, 'Migration review', [
    'warning',
    '20261212090000-rename-user-name.js changes or removes existing data',
  ]),
  result('E-005', 'database_migration', false, 'Schema and data', [
    'passed',
    'User schema change fits existing data',
  ]),
  result('E-006', 'security', true, 'Credentials', [
    'passed',
    'No credentials found in the changed files',
  ]),
  result(
    'E-007',
    'typecheck',
    true,
    'Type check',
    ['passed', 'Type check: passed', 8781],
    ['passed', 'Type check: passed', 9108],
    'npm run typecheck',
  ),
  result(
    'E-008',
    'tests',
    true,
    'Unit tests',
    ['passed', 'Unit tests: 4 of 4 passed', 2103],
    ['passed', 'Unit tests: 5 of 5 passed', 1763],
    'npm test',
  ),
  result(
    'E-009',
    'database_migration',
    true,
    'Migration up and down',
    ['passed', 'Migration up and down: passed', 1108],
    ['passed', 'Migration up and down: passed', 2836],
    'npm run migrate:check',
  ),
];

export const DECISIONS = {
  renamed: { commit: 'ad6f78d', decision: 'BLOCKED', score: 44.4 },
  both: { commit: '06e5cb6', decision: 'READY_WITH_WARNINGS', score: 19.4 },
} as const;
