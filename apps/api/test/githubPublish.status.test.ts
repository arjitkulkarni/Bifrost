import { describe, expect, it } from 'vitest';
import { readinessOf } from '../src/modules/github/readiness';
import {
  ADDED_FIELD,
  RENAME,
  RENAME_SAFELY,
  notRun,
  runnerCheck,
  secretFound,
} from './ai.fixtures';
import { standingOf } from './githubPublish.support';

/** Which of the four states a commit gets on GitHub, and what the one line next to it says. */

const passed = runnerCheck('unit_tests', 'passed', { total: 47, failed: 0 });

describe('the decision', () => {
  it('BLOCKED is a failure that names the problem and its evidence', () => {
    expect(readinessOf(standingOf({ edits: RENAME, extra: [passed] }))).toEqual({
      state: 'failure',
      description: 'Do not merge yet: acme/customer-web still reads name (E-001, E-002)',
    });
  });

  it('INCOMPLETE is an error that names the missing check', () => {
    const extra = [notRun('unit_tests', 'The runner did not answer within 30 minutes.')];
    expect(readinessOf(standingOf({ edits: ADDED_FIELD, extra }))).toEqual({
      state: 'error',
      description:
        'Not enough evidence yet: the unit tests of acme/customer-api did not run (E-004)',
    });
  });

  it('READY_WITH_WARNINGS is a success that says what to read', () => {
    const { state, description } = readinessOf(
      standingOf({ edits: RENAME_SAFELY, extra: [passed] }),
    );
    expect(state).toBe('success');
    expect(description).toBe(
      'Ready to merge, with one point to read first: a migration renames stored data (E-004)',
    );
  });

  it('READY is a success', () => {
    expect(readinessOf(standingOf({ edits: ADDED_FIELD, extra: [passed] }))).toEqual({
      state: 'success',
      description: 'Ready to merge: no check found a problem',
    });
  });

  it('says how many approvals are still missing', () => {
    const missing = { approvals: { required: 2, counted: 1 } };
    const ready = standingOf({ edits: ADDED_FIELD, extra: [passed] }, missing);
    expect(readinessOf(ready).description).toBe(
      'Ready to merge: no check found a problem. Approvals: 1 of 2',
    );
    // An approval does not help here, so counting them would point in the wrong direction.
    const blocked = standingOf({ edits: RENAME }, missing);
    expect(readinessOf(blocked).description).not.toMatch(/approval/i);
  });

  it.each([
    ['READY', 'success', 'Ready to merge'],
    ['READY_WITH_WARNINGS', 'success', 'Ready to merge'],
    ['BLOCKED', 'failure', 'Do not merge yet'],
    ['INCOMPLETE', 'error', 'Not enough evidence yet'],
  ] as const)('%s without its details is still %s', (decision, state, description) => {
    expect(readinessOf(standingOf(null, { decision }))).toEqual({ state, description });
  });
});

describe('what outweighs the decision', () => {
  const hold = { name: 'Ada Lovelace', action: 'block' } as const;
  const everything = {
    hold,
    overriddenBy: 'Grace Hopper',
    failure: 'The runner could not be started.',
  };

  it('is pending while results are worked out, whatever was known before', () => {
    const standing = standingOf({ edits: ADDED_FIELD }, { ...everything, isWorking: true });
    expect(readinessOf(standing)).toEqual({
      state: 'pending',
      description: 'Analysing this commit',
    });
  });

  it('is a failure while somebody holds the commit back', () => {
    const ready = { edits: ADDED_FIELD, extra: [passed] };
    expect(readinessOf(standingOf(ready, everything))).toEqual({
      state: 'failure',
      description: 'Blocked by Ada Lovelace',
    });
    const asked = { hold: { ...hold, action: 'request_changes' as const } };
    expect(readinessOf(standingOf(ready, asked))).toEqual({
      state: 'failure',
      description: 'Changes requested by Ada Lovelace',
    });
  });

  it('is a success when the known problems were accepted, also those of a failed analysis', () => {
    const expected = { state: 'success', description: 'Overridden by Grace Hopper' };
    const { overriddenBy, failure } = everything;
    expect(readinessOf(standingOf({ edits: RENAME }, { overriddenBy }))).toEqual(expected);
    expect(readinessOf(standingOf(null, { overriddenBy, failure }))).toEqual(expected);
  });

  it('is an error when the analysis failed, also after an earlier good result', () => {
    const { failure } = everything;
    const expected = {
      state: 'error',
      description: 'The analysis failed: The runner could not be started.',
    };
    expect(readinessOf(standingOf(null, { failure }))).toEqual(expected);
    const ready = standingOf({ edits: ADDED_FIELD, extra: [passed] }, { failure });
    expect(readinessOf(ready)).toEqual(expected);
  });

  it('does not call a commit finished that has no result', () => {
    expect(readinessOf(standingOf(null)).state).toBe('pending');
  });
});

describe('the length', () => {
  it('stays within what GitHub accepts and keeps the ids', () => {
    const failures = [{ name: 'x'.repeat(300), message: 'y'.repeat(500) }];
    const standings = [
      standingOf(null, { failure: 'z'.repeat(600) }),
      standingOf(null, { hold: { name: 'A'.repeat(80), action: 'request_changes' } }),
      standingOf({
        edits: RENAME_SAFELY,
        extra: [secretFound(`src/${'deep/'.repeat(40)}config.ts`, 12)],
      }),
      standingOf(
        { edits: RENAME, extra: [runnerCheck('unit_tests', 'failed', { failures })] },
        { approvals: { required: 10, counted: 0 } },
      ),
    ];
    for (const standing of standings) {
      const { description } = readinessOf(standing);
      expect(description.length).toBeLessThanOrEqual(140);
      if (standing.explained) expect(description).toMatch(/\(E-\d+(?:, E-\d+| and \d+ more)*\)$/);
    }
  });
});
