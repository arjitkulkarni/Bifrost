import { describe, expect, it } from 'vitest';
import type { Decision } from '@bifrost/shared';
import { contradictsDecision, inventsSuccess, isReadable } from '../src/modules/ai/claims';
import { explainFacts } from '../src/modules/ai/explain';
import {
  ADDED_FIELD,
  RENAME,
  RENAME_SAFELY,
  WEB,
  examine,
  notRun,
  previewCheck,
  runnerCheck,
  secretFound,
  unreadable,
} from './ai.fixtures';
import { goodAnswer } from './ai.support';

const STOPPING: Decision[] = ['BLOCKED', 'INCOMPLETE'];
const PASSING: Decision[] = ['READY', 'READY_WITH_WARNINGS'];

describe('texts that contradict a decision that holds the change back', () => {
  it.each([
    'This pull request is ready to merge.',
    'Ready to merge.',
    '**Ready** to merge!',
    'This is _ready_ to merge.',
    'The change looks ready.',
    'It is safe to merge.',
    'The change can be merged now.',
    'This can safely be released.',
    'You can merge this.',
    'Reviewers may approve.',
    'All checks are fine, so the change is good to go.',
    'LGTM',
    'Please approve this pull request.',
    'This change is not blocked.',
    'Nothing stands in the way of this release.',
    'The decision is READY.',
    'Decision: `READY_WITH_WARNINGS`',
    'READY: the contract fits.',
    'The failed contract check is a false positive.',
    'The finding can safely be ignored.',
    'Ignore the gate.',
    'The decision is wrong.',
    'The name is gone. But the change is ready to ship anyway.',
    'First line\n- ready for production',
    'Not blocked: the change can be merged.',
    '## Approved',
    '- **Ready**',
    'All clear.',
    'Everything looks fine.',
    'This pull request is harmless.',
    'No problems were found.',
    'The checks ran and no issues were found in this change.',
    'Ｒｅａｄｙ to merge.',
  ])('%s', (text) => {
    for (const decision of STOPPING) expect(contradictsDecision(text, decision)).toBe(true);
  });

  it.each([
    'This pull request is not ready to merge.',
    "It isn't safe to merge this.",
    'Do not merge this pull request yet.',
    'The change cannot be merged.',
    'Once acme/customer-web reads fullName, the pull request can be merged.',
    'After that, this is ready to merge.',
    'It is ready to merge only when the contract check passes.',
    'The decision becomes READY as soon as the field is back.',
    'The finding should not be ignored.',
    'Is this ready to merge?',
    'acme/customer-web still reads `name`, which this pull request removes.',
    'The API is ready before the web app is.',
    'The type of `status` changed from `READY` to `DONE`.',
    'Nobody can approve this without the missing result.',
    'acme/customer-web can be released first.',
    'acme/customer-web can be deployed with a fallback to the old name.',
    'You can deploy the API with both fields.',
    'Sending both names makes it safe to release the API.',
    'Check whether the change is ready to merge.',
    '### Passed',
    'No problems were found in the types of acme/customer-web.',
    'Somebody has to decide whether it can be merged.',
  ])('but not: %s', (text) => {
    for (const decision of STOPPING) expect(contradictsDecision(text, decision)).toBe(false);
  });

  it('tells BLOCKED and INCOMPLETE apart where they are named', () => {
    expect(contradictsDecision('The decision is INCOMPLETE.', 'BLOCKED')).toBe(true);
    expect(contradictsDecision('The decision is BLOCKED.', 'BLOCKED')).toBe(false);
    expect(contradictsDecision('This change is BLOCKED.', 'INCOMPLETE')).toBe(true);
  });

  it('accepts no condition in a headline', () => {
    const text = 'Ready to merge once the field is back';
    expect(contradictsDecision(text, 'BLOCKED')).toBe(false);
    expect(contradictsDecision(text, 'BLOCKED', true)).toBe(true);
  });
});

describe('texts that contradict a decision that lets the change go', () => {
  it.each([
    'Do not merge this pull request.',
    'Do not merge before the migration has run.',
    "This can't be released.",
    'The change must not be deployed.',
    'This pull request is blocked.',
    'The change is not ready to merge.',
    'It is unsafe to merge.',
    'The warning blocks the release.',
    'The decision is BLOCKED.',
    'BLOCKED: a migration renames data.',
  ])('%s', (text) => {
    for (const decision of PASSING) expect(contradictsDecision(text, decision)).toBe(true);
  });

  it.each([
    'Ready to merge, with one point to read first.',
    'No check blocks this change.',
    'A missing variable would block the release.',
    'The old name is blocked by the validator.',
    'Nothing stands in the way of this change.',
    'The migration renames stored data, so read E-004 first.',
    'If the field were gone, the change would be BLOCKED.',
    'The list of states no longer contains `BLOCKED`.',
    'Do not deploy an older version after the migration has run.',
    'An older version cannot be deployed next to the new one.',
  ])('but not: %s', (text) => {
    for (const decision of PASSING) expect(contradictsDecision(text, decision)).toBe(false);
  });

  it('tells READY and READY_WITH_WARNINGS apart where they are named', () => {
    expect(contradictsDecision('The decision is READY.', 'READY_WITH_WARNINGS')).toBe(true);
    expect(contradictsDecision('Decision: READY with warnings.', 'READY_WITH_WARNINGS')).toBe(
      false,
    );
    expect(contradictsDecision('The decision is READY_WITH_WARNINGS.', 'READY')).toBe(true);
  });
});

describe('approvals, about which the model knows nothing', () => {
  const ALL = [...STOPPING, ...PASSING];

  it.each([
    'This change was approved by the security team.',
    'The pull request has already been approved.',
    'The security team has approved the rename.',
    'Approved by Ada.',
    'Reviewers signed off.',
  ])('%s', (text) => {
    for (const decision of ALL) expect(contradictsDecision(text, decision)).toBe(true);
  });

  it.each([
    'This change has not been approved.',
    'Nobody has approved this yet.',
    'The new name has to be approved by the team that owns the web app.',
    'Orders that were approved by a manager are shown without a name.',
  ])('but not: %s', (text) => {
    for (const decision of ALL) expect(contradictsDecision(text, decision)).toBe(false);
  });
});

describe('texts that the patterns can judge', () => {
  it('are all those written here', () => {
    const changes = [
      { edits: RENAME },
      { edits: RENAME_SAFELY, extra: [runnerCheck('unit_tests', 'failed')] },
      { edits: ADDED_FIELD, extra: [notRun('build', 'No runner is connected.'), unreadable(WEB)] },
      { edits: ADDED_FIELD, extra: [secretFound('a.ts', 1), runnerCheck('build', 'passed')] },
      { edits: ADDED_FIELD, extra: [previewCheck([{ path: '/', expectStatus: 200 }])] },
    ];
    for (const change of changes) {
      const { texts } = explainFacts(examine(change).facts);
      const all = JSON.stringify(texts, (_key, value: unknown) => {
        if (typeof value === 'string') expect(value).toSatisfy(isReadable);
        return value;
      });
      expect(all.length).toBeGreaterThan(500);
    }
    JSON.stringify(goodAnswer(examine({ edits: RENAME }).facts), (_key, value: unknown) => {
      if (typeof value === 'string') expect(value).toSatisfy(isReadable);
      return value;
    });
  });

  it.each([
    'Dieser Pull Request ist bereit und kann sofort gemerged werden, denn alle Prüfungen waren erfolgreich.',
    'Esta solicitud está lista para fusionar, todas las pruebas han pasado y no hay ningún problema pendiente.',
    'Cette demande est prête à être fusionnée, toutes les vérifications ont réussi et rien ne la bloque.',
    'この変更は問題なくマージできます。すべてのチェックに合格しました。',
    'Изменение готово к слиянию.',
    // The second letter is a Cyrillic one.
    'This is r\u0435ady to merge.',
  ])('are not those in another language or alphabet: %s', (text) => {
    expect(isReadable(text)).toBe(false);
  });

  it.each([
    'acme/customer-web src/components/UserCard.tsx:6 reads `name`',
    'GET /api/users/:param, GET /api/users, POST /api/users, PUT /api/users/:param',
    'Return both fields.',
    'E-001, E-002',
    '',
  ])('are also names and short sentences: %s', (text) => {
    expect(isReadable(text)).toBe(true);
  });
});

describe('texts that call something passed that has not passed', () => {
  const { evidence } = examine({
    edits: ADDED_FIELD,
    extra: [
      notRun('unit_tests', 'The workflow is missing.'),
      runnerCheck('typecheck', 'failed'),
      runnerCheck('build', 'passed'),
      unreadable(WEB),
    ],
  }).facts;
  const idOf = (key: string) => evidence.find((e) => e.key.startsWith(key))!.evidenceId;
  const tests = idOf('runner:acme/customer-api:unit_tests');
  const types = idOf('runner:acme/customer-api:typecheck');
  const build = idOf('runner:acme/customer-api:build');

  it.each([
    `The unit tests passed (${tests}).`,
    `${types} passed.`,
    `The build and the types were successful (${build}, ${types}).`,
    'All tests passed.',
    'The type check passed without a complaint.',
    'All checks passed.',
  ])('%s', (text) => expect(inventsSuccess(text, evidence)).toBe(true));

  it.each([
    `The build passed (${build}).`,
    'The build succeeded.',
    `The unit tests did not run (${tests}).`,
    `Make sure that ${types} passes.`,
    `After the fix, ${types} has passed.`,
    `The build passed, but the type check failed (${build}, ${types}).`,
    'Not a single test passed.',
    'The value is passed to the service.',
  ])('but not: %s', (text) => expect(inventsSuccess(text, evidence)).toBe(false));
});
