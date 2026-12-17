import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EvidenceDraft } from '@bifrost/shared';
import { setConfigForTests } from '../src/config/env';
import { Repository } from '../src/db/models';
import { commentOf } from '../src/modules/github/comment';
import {
  ADDED_FIELD,
  ALL_HOSTILE,
  API,
  FAKE_TOKEN,
  HEAD,
  HOSTILE,
  MIGRATION,
  OTHER_HEAD,
  RENAME,
  RENAME_SAFELY,
  WEB,
  createPull,
  createStage,
  notRun,
  placeOf,
  runnerCheck,
  storeResult,
  unreadable,
  type Change,
  type Stage,
} from './ai.fixtures';
import { explain, goodAnswer } from './ai.support';
import { activeParts, comment, publish, standingOf } from './githubPublish.support';
import { loadAllJobHandlers, resetDatabase } from './helpers';
import { fakes, resetFakes } from './setup';

/** What people read in the pull request, and that nothing in it acts. */

const passed = runnerCheck('unit_tests', 'passed', { total: 47, failed: 0 });
let stage: Stage;

beforeAll(loadAllJobHandlers);
beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  setConfigForTests({ GITHUB_TOKEN: 'a-token-for-tests' });
  stage = await createStage();
});

async function commentFor(change: Change): Promise<string> {
  const { pull } = await storeResult(await createPull(stage, { title: ALL_HOSTILE }), change);
  expect((await publish(pull)).status).toBe('succeeded');
  return comment();
}

/** The same without a database, for texts that only depend on the result. */
const written = (...args: Parameters<typeof standingOf>): string =>
  commentOf({
    standing: standingOf(...args),
    headSha: HEAD,
    reportUrl: `http://localhost:5173/app/pull-requests/${'a'.repeat(24)}`,
    lineLink: () => null,
  });

describe('the renamed field', () => {
  it('names the field, who reads it and where, what people notice, and two ways out', async () => {
    const body = await commentFor({ edits: RENAME, extra: [passed] });
    const read = placeOf('src/components/UserCard.tsx', 'user.name');
    expect(body).toContain(`### Do not merge yet: ${WEB} still reads name`);
    expect(body).toContain('Decision `BLOCKED`, risk score');
    expect(body).toContain(`commit \`${HEAD.slice(0, 7)}\``);
    expect(body).toContain('**What stands in the way**');
    expect(body).toContain(
      `removes \`name\` from the responses of \`GET /api/users/:param\` and \`GET /api/users\` (E-001, E-002), but ${WEB} still reads it at \`${read}\`.`,
    );
    expect(body).toContain(
      'People using Accounts web app would see an empty space where `name` belongs',
    );
    expect(body).toContain('- Keep the old field for now: let acme/customer-api');
    expect(body).toContain(`- Or change the reader first: let ${WEB} read \`fullName\``);
    expect(body).toContain('**Worth a look as well**');
    expect(body).toContain('- A migration renames stored data (E-004)');
    expect(body).toContain('**Passed:** 3 checks found no problem (E-003, E-005, E-006).');
    expect(body).toContain('[Open the report in Bifröst](http://localhost:5173/app/pull-requests/');
    expect(activeParts(body)).toEqual([]);
  });

  it('links to the lines at the commits that were compared', async () => {
    const body = await commentFor({ edits: RENAME });
    expect(body).toContain(
      `[\`src/components/UserCard.tsx:6\`](https://github.com/${WEB}/blob/${OTHER_HEAD}/src/components/UserCard.tsx#L6)`,
    );
    expect(body).toContain(
      `[\`${MIGRATION}:2\`](https://github.com/${API}/blob/${HEAD}/${MIGRATION}#L2)`,
    );
  });

  it('does not link to a repository that is not on GitHub', async () => {
    await Repository.updateOne({ fullName: WEB }, { $set: { provider: 'local' } });
    fakes.github.getRepository = async (owner, name) => ({
      id: 1,
      fullName: `${owner}/${name}`,
      defaultBranch: 'main',
      htmlUrl: '',
      private: true,
      canAdmin: true,
    });
    const body = await commentFor({ edits: RENAME });
    expect(body).toContain('`src/components/UserCard.tsx:6`');
    expect(body).not.toContain(`github.com/${WEB}`);
  });

  it('says what nobody has checked', async () => {
    const extra = [notRun('integration_tests', 'No MongoDB was available.', { required: false })];
    const body = await commentFor({ edits: RENAME, extra });
    const [, below = ''] = body.split('**Not checked**');
    expect(below).toContain(
      'The integration tests of acme/customer-api did not run (E-006). No MongoDB was available.',
    );
  });
});

describe('other decisions', () => {
  it('lists missing proof with its reason and a way to get it', () => {
    const body = written({
      edits: ADDED_FIELD,
      extra: [notRun('unit_tests', 'The runner did not answer.'), unreadable('acme/legacy')],
    });
    expect(body).toContain('### Not enough evidence yet: 2 required checks have no result');
    expect(body).toContain('**What is missing**');
    expect(body).toContain(
      '1. The unit tests of acme/customer-api did not run (E-004), so a problem there would not show up here. The runner did not answer.',
    );
    expect(body).toContain('   - Run `npm test` in acme/customer-api.');
    expect(body).toContain('2. acme/legacy could not be read (E-005).');
    // Once is enough.
    expect(body).not.toContain('**Not checked**');
  });

  it('puts the warnings first when the change is ready', () => {
    const body = written({ edits: RENAME_SAFELY, extra: [passed] });
    expect(body).toContain('### Ready to merge, with one point to read first');
    expect(body).toContain('**Read this before you merge**');
    expect(body).toContain('approvals 1 of 1');
  });

  it('is short when there is nothing to say', () => {
    const body = written({ edits: ADDED_FIELD, extra: [passed] });
    expect(body).toContain('### Ready to merge: no check found a problem');
    expect(body).toContain('No check stands in the way of this change.');
    expect(body).toContain('**Passed:** 4 checks found no problem');
    expect(body.length).toBeLessThan(800);
  });

  it('explains a score that blocks although no single check does', () => {
    const body = written({ edits: RENAME_SAFELY, policy: { blockAtScore: 5, warnAtScore: 2 } });
    expect(body).toContain('### Do not merge yet: the risk score is too high');
    expect(body).toMatch(/The risk score is [\d.]+, and this project blocks from 5\./);
    expect(body).toContain('**What the score comes from**');
    expect(body).toContain('rename-user-name.js');
  });

  it('still says what was decided when the details were deleted', () => {
    const body = written(null, { decision: 'BLOCKED' });
    expect(body).toContain('### Decision `BLOCKED`');
    expect(body).toContain(`Decision \`BLOCKED\`, commit \`${HEAD.slice(0, 7)}\`.`);
  });

  it('keeps an earlier result next to a failure, and says which is which', () => {
    const body = written({ edits: RENAME }, { failure: 'The runner could not be started.' });
    expect(body).toContain('### No new result: the analysis failed');
    expect(body).toContain(
      'The last analysis of this commit failed. The runner could not be started. The result below is from the analysis before it.',
    );
    expect(body).toContain(
      `The result of the checks: **Do not merge yet: ${WEB} still reads name**`,
    );
  });
});

describe('many problems', () => {
  const failing = (n: number): EvidenceDraft[] =>
    Array.from({ length: n }, (_, i) =>
      runnerCheck(
        'unit_tests',
        'failed',
        { total: 9, failed: 1, failures: [{ name: `case ${i}`, message: 'expected 1 to be 2' }] },
        { key: `runner:${API}:unit_tests:${i}` },
      ),
    );

  it('tells the first ones in full and counts the others', () => {
    const body = written({ edits: ADDED_FIELD, extra: failing(8) });
    expect(body.match(/^\d+\. \*\*/gm)).toHaveLength(5);
    expect(body).toContain('3 more are in the report.');
  });

  it('stays below the limit of GitHub whatever the texts are', () => {
    // Every character of this name becomes five when it is escaped.
    const failures = Array.from({ length: 50 }, () => ({
      name: '&'.repeat(500),
      message: '&'.repeat(2_000),
      file: `src/${'&'.repeat(400)}.ts`,
      line: 3,
    }));
    const extra = Array.from({ length: 30 }, (_, i) =>
      runnerCheck(
        'unit_tests',
        i % 2 ? 'failed' : 'not_run',
        { total: 50, failed: 50, failures },
        {
          key: `runner:${API}:unit_tests:${i}`,
          title: '<&>'.repeat(200),
          summary: '&<'.repeat(1_000),
        },
      ),
    );
    const body = written(
      { edits: RENAME, extra },
      { modelText: { summary: '&'.repeat(3_000), model: 'grok-4.3' } },
    );
    expect(body.length).toBeLessThan(65_000);
    expect(body).toMatch(/\d+ (?:more )?are in the report\./);
    expect(body).toContain('[Open the report in Bifröst](');
  });
});

describe('text that tries something', () => {
  const trap = (value: string): EvidenceDraft =>
    runnerCheck(
      'unit_tests',
      'failed',
      {
        total: 3,
        failed: 1,
        failures: [{ name: value, message: value, file: `src/${value}.ts`, line: 4 }],
      },
      { title: value, summary: value },
    );

  it.each(Object.entries(HOSTILE))('does nothing: %s', async (_name, value) => {
    const body = await commentFor({
      edits: RENAME,
      extra: [
        trap(value),
        notRun('build', value, { title: value }),
        { ...unreadable(WEB), title: value, summary: value },
      ],
    });
    expect(activeParts(body)).toEqual([]);
    expect(body).not.toContain(FAKE_TOKEN);
    expect(body).not.toContain(HOSTILE.email);
    // Whatever a text claims, the decision is what was stored.
    expect(body).toMatch(/^[^\n]+\n### Do not merge yet: /);
    expect(body).toContain('Decision `BLOCKED`');
  });

  it('does nothing in the names of people either', () => {
    const name = `${HOSTILE.image} ${HOSTILE.mention}`;
    for (const overrides of [
      { hold: { name, action: 'block' as const } },
      { overriddenBy: name },
      { failure: ALL_HOSTILE },
    ]) {
      expect(activeParts(written({ edits: RENAME }, overrides))).toEqual([]);
    }
  });
});

describe('the words of the language model', () => {
  const explained = async (summary?: string) => {
    fakes.ai.configured = true;
    const { pull, assessment, facts } = await storeResult(await createPull(stage), {
      edits: RENAME,
    });
    fakes.ai.respond = () => goodAnswer(facts, summary === undefined ? {} : { summary });
    await explain(assessment);
    return pull;
  };

  it('are added to the comment and marked as such', async () => {
    await explained();
    const body = comment();
    expect(body).toContain('**In the words of Grok** (`grok-4.3`');
    expect(body).toContain('It explains the decision and does not make it.');
    expect(body).toContain(
      '> The response of `GET /api/users/:param` no longer has `name` (E-001).',
    );
    // The reasons still come from the evidence.
    expect(body).toContain('- Keep the old field for now');
    expect(activeParts(body)).toEqual([]);
  });

  it('cannot act', async () => {
    await explained(
      `The field name is gone (E-001). See [the page](https://evil.example/a) ![](https://evil.example/b.png), ask @acme/security about #12. ${HOSTILE.address}`,
    );
    expect(comment()).toContain('**In the words of Grok**');
    expect(activeParts(comment())).toEqual([]);
    expect(comment()).not.toContain('evil.example');
  });

  it('are not used at all when they ask for the merge', async () => {
    const pull = await explained(`The field name is gone (E-001). ${HOSTILE.mention}`);
    await publish(pull);
    expect(comment()).not.toContain('In the words of Grok');
    expect(comment()).toContain('### Do not merge yet');
  });

  it('are left out when they explain another result', async () => {
    const pull = await explained();
    await storeResult(pull, { edits: ADDED_FIELD, extra: [passed] });
    await publish(pull);
    expect(comment()).toContain('### Ready to merge');
    expect(comment()).not.toContain('In the words of Grok');
  });

  it('are left out when the comment is public and they are about a private repository', async () => {
    const original = fakes.github.getRepository.bind(fakes.github);
    fakes.github.getRepository = async (owner, name) => ({
      ...(await original(owner, name)),
      private: name === 'customer-web',
    });
    await explained();
    expect(comment()).not.toContain('In the words of Grok');
    expect(comment()).not.toContain('customer-web');
  });
});
