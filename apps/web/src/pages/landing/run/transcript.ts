import type { Mark } from '../icons';

/**
 * What `npm run demo:simulate` printed on 16 December 2026, word for word. Only the folders are
 * shortened, and the last two lines are left out: they hold a link and a throwaway password.
 */

export interface Line {
  text: string;
  /** A title of the script, a check with its result, or anything else it says. */
  kind: 'step' | 'line' | 'detail' | 'decision';
  mark?: Mark;
}

const step = (text: string): Line => ({ kind: 'step', text });
const line = (text: string): Line => ({ kind: 'line', text });
const detail = (text: string): Line => ({ kind: 'detail', text });
const decision = (text: string, mark: Mark): Line => ({ kind: 'decision', text, mark });
const check = (mark: Mark, text: string): Line => ({ kind: 'line', mark, text });

const UNCHANGED = [
  check('passed', 'Every changed file was traced, and the change reaches acme/customer-web'),
  check('warning', '20261212090000-rename-user-name.js changes or removes existing data'),
  check('passed', 'User schema change fits existing data'),
  check('passed', 'No credentials found in the changed files'),
  check('passed', 'Type check: passed'),
];
const MIGRATION = check('passed', 'Migration up and down: passed');

export const SECONDS = 36;

export const TRANSCRIPT: Line[] = [
  step('Creating an account and two repositories'),
  line('acme/customer-api in .demo/simulation-7afe7e/acme/customer-api'),
  line('acme/customer-web in .demo/simulation-7afe7e/acme/customer-web'),
  step('Connecting them'),
  line('35 parts and 63 dependencies found'),
  step('Analysing the branch rename-full-name'),
  decision('BLOCKED, risk 44.4 of 100', 'failed'),
  check('failed', 'GET /api/users/:param does not return name, which acme/customer-web reads'),
  detail('name is no longer part of the response (read at src/components/UserCard.tsx:8).'),
  check('failed', 'GET /api/users does not return items.name, which acme/customer-web reads'),
  detail('items.name is no longer part of the response (read at src/components/UserList.tsx:16).'),
  ...UNCHANGED,
  check('passed', 'Unit tests: 4 of 4 passed'),
  MIGRATION,
  step('Pushing a version that keeps the old field, and checking again'),
  decision('READY_WITH_WARNINGS, risk 19.4 of 100', 'warning'),
  check('passed', 'GET /api/users/:param provides everything that acme/customer-web uses'),
  check('passed', 'GET /api/users provides everything that acme/customer-web uses'),
  ...UNCHANGED,
  check('passed', 'Unit tests: 5 of 5 passed'),
  MIGRATION,
  step('Approving it'),
  line('Approved for release'),
  step('Merging it and recording how the release went'),
  line('Released as f87fb68, outcome: healthy'),
  step('Checking the audit log'),
  line('All 15 entries are unchanged'),
];
