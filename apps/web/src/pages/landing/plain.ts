import type { RiskFactorKey } from '@bifrost/shared';
import type { DecisionKey, Mark } from './icons';

/**
 * The words for readers who do not write software. The example is the same recording as in
 * recorded.ts: customer-api is the "records system" here, and customer-web is the "website".
 */

export const MEANING: Record<DecisionKey, string> = {
  READY: 'Safe to release.',
  READY_WITH_WARNINGS: 'Can be released, with something to keep an eye on.',
  BLOCKED: 'Must not be released like this.',
  INCOMPLETE: 'Nobody can tell yet, because proof is missing.',
};

interface PlainCheck {
  name: string;
  /** What each result means. A result that is not listed was not part of the recording. */
  says: Partial<Record<Mark, string>>;
}

export const PLAIN_CHECKS: Record<string, PlainCheck> = {
  'E-001': {
    name: 'Customer page',
    says: {
      failed: "The website's customer page would lose the name",
      passed: "The website's customer page gets everything it needs",
    },
  },
  'E-002': {
    name: 'Customer list',
    says: {
      failed: "The website's customer list would lose every name",
      passed: "The website's customer list gets everything it needs",
    },
  },
  'E-003': {
    name: 'Who is affected',
    says: { passed: 'The change was followed all the way, and it reaches the website' },
  },
  'E-004': {
    name: 'Stored data',
    says: { warning: 'Customer data that is already stored gets rewritten' },
  },
  'E-005': {
    name: 'Old data still fits',
    says: { passed: 'Customer data that is already stored still fits' },
  },
  'E-006': {
    name: 'Forgotten passwords',
    says: { passed: 'Nobody left a password in the changed files' },
  },
  'E-007': {
    name: 'Code check',
    says: { passed: 'The code of the records system fits together' },
  },
  'E-008': {
    name: 'Automatic tests',
    says: { passed: 'The records system passes all of its own tests' },
  },
  'E-009': {
    name: 'Data update',
    says: { passed: 'The data update works, and it can be undone' },
  },
};

export const PLAIN_FACTORS: Record<RiskFactorKey, string> = {
  C: 'Programs that rely on it',
  D: 'How far the change reaches',
  T: 'Testing',
  M: 'Changes to stored data',
  E: 'Passwords and settings',
  P: 'Trial run',
};
