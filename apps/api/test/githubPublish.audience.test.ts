import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { Repository } from '../src/db/models';
import {
  RENAME,
  WEB,
  createPull,
  createStage,
  editWeb,
  runnerCheck,
  storeResult,
  unreadable,
  type Change,
  type Stage,
} from './ai.fixtures';
import { comment, lastStatus, publish } from './githubPublish.support';
import { loadAllJobHandlers, resetDatabase } from './helpers';
import { fakes, resetFakes } from './setup';

/** A public pull request must not tell the world about private repositories of the same project. */

const passed = runnerCheck('unit_tests', 'passed', { total: 47, failed: 0 });
let stage: Stage;

beforeAll(loadAllJobHandlers);
beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  setConfigForTests({ GITHUB_TOKEN: 'a-token-for-tests' });
  stage = await createStage();
});

/** Which repositories GitHub calls private. An error stands for one it does not show. */
function visibility(answers: Record<string, boolean | Error>) {
  const original = fakes.github.getRepository.bind(fakes.github);
  fakes.github.getRepository = async (owner, name) => {
    const answer = answers[name];
    if (answer instanceof Error) throw answer;
    return { ...(await original(owner, name)), private: answer ?? false };
  };
}

const published = async (change: Change): Promise<string> => {
  const { pull } = await storeResult(await createPull(stage), change);
  const job = await publish(pull);
  expect(job.status).toBe('succeeded');
  return `${lastStatus()!.description}\n${comment()}`;
};

const nothingAboutWeb = (text: string) => {
  expect(text).not.toContain('customer-web');
  expect(text).not.toContain('UserCard');
  expect(text).not.toContain('Accounts web app');
};

describe('a public pull request', () => {
  it('names a public repository of the project', async () => {
    visibility({ 'customer-web': false });
    const text = await published({ edits: RENAME });
    expect(text).toContain(`${WEB} still reads name`);
    expect(text).toContain(`https://github.com/${WEB}/blob/`);
  });

  it('keeps a private one out of the status and the comment', async () => {
    visibility({ 'customer-web': true });
    const text = await published({ edits: RENAME, extra: [passed] });
    nothingAboutWeb(text);
    // What was decided, the ids, and what the pull request itself does are still there.
    expect(lastStatus()!.state).toBe('failure');
    expect(lastStatus()!.description).toMatch(/^Do not merge yet: .*\(E-001\)$/);
    expect(text).toContain("removes 'name' from the response of 'GET /api/users/:param'");
    expect(text).toContain('That repository is not public, so it is not named here.');
    expect(text).toContain('(E-002)');
    expect(text).toContain('`migrations/20261212090000-rename-user-name.js:2`');
  });

  it('counts a repository as private when GitHub does not say', async () => {
    visibility({ 'customer-web': new Error('not found') });
    nothingAboutWeb(await published({ edits: RENAME }));
  });

  it('counts itself as public when GitHub does not say', async () => {
    visibility({ 'customer-api': new Error('timeout'), 'customer-web': true });
    nothingAboutWeb(await published({ edits: RENAME }));
  });

  it('never names a repository that only exists on this server', async () => {
    await Repository.updateOne({ fullName: WEB }, { $set: { provider: 'local' } });
    nothingAboutWeb(await published({ edits: RENAME }));
  });

  it('says that something could not be checked, but not where', async () => {
    visibility({ 'customer-web': true });
    const { pull } = await storeResult(await createPull(stage), {
      edits: RENAME,
      extra: [unreadable(WEB)],
    });
    await publish(pull);
    nothingAboutWeb(comment());
    expect(comment()).toContain(
      'Something in another repository of this project could not be checked',
    );
  });
});

describe('a private pull request', () => {
  it('names the private repositories of its project without asking for each of them', async () => {
    visibility({ 'customer-api': true, 'customer-web': true });
    expect(await published({ edits: RENAME })).toContain(`${WEB} still reads name`);
  });
});

describe('a change that needs a private repository', () => {
  it('does not name who should have answered', async () => {
    // Here the pull request belongs to the web app, and the API is the private one.
    await resetDatabase();
    const web = await createStage();
    const repository = (await Repository.findOne({
      organizationId: web.organizationId,
      fullName: WEB,
    }))!;
    visibility({ 'customer-api': true });
    const pull = await createPull(web, {
      repositoryId: repository._id,
      repoKey: WEB,
      repoFullName: WEB,
    });
    const { pull: reported } = await storeResult(pull, {
      in: WEB,
      edits: {
        ...editWeb('src/components/UserCard.tsx', ['user.email', 'user.phone']),
        ...editWeb('src/api/users.ts', ['  email: string;', '  phone: string;']),
      },
    });
    expect(reported.latest.decision).toBe('BLOCKED');
    await publish(reported);
    const text = `${lastStatus()!.description}\n${comment()}`;
    expect(text).not.toContain('customer-api');
    expect(text).not.toContain('userService');
    expect(text).toContain(
      'This change and another repository of this project do not fit together',
    );
  });
});
