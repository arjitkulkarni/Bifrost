import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { registerDefaultProviders, resetProviders } from '../src/context';
import { IntegrationConfig, Job, PullRequest, Repository } from '../src/db/models';
import { claimNextJob, enqueue, executeJob } from '../src/jobs/queue';
import { encryptSecret } from '../src/lib/crypto';
import {
  ADDED_FIELD,
  API,
  HEAD,
  OTHER_HEAD,
  RENAME,
  createPull,
  createStage,
  reload,
  runnerCheck,
  storeResult,
  type Stage,
} from './ai.fixtures';
import { providersFromFakes } from './fakes';
import { comment, comments, lastStatus, publish, readJob } from './githubPublish.support';
import { client, loadAllJobHandlers, loginAs, resetDatabase, runJobsUntilIdle } from './helpers';
import { fakes, resetFakes } from './setup';

/** The job github.publish: when it writes, what it leaves alone, and that there is one comment. */

const passed = runnerCheck('unit_tests', 'passed', { total: 47, failed: 0 });
let stage: Stage;

beforeAll(loadAllJobHandlers);
beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  setConfigForTests({ GITHUB_TOKEN: 'a-token-for-tests' });
  stage = await createStage();
});

const calls = () => fakes.github.calls.map((call) => call.method);
const nothingSent = () => {
  expect(fakes.github.statuses).toEqual([]);
  expect(comments()).toEqual([]);
};

describe('what is written', () => {
  it('sets one status for the commit and writes one comment', async () => {
    const { pull } = await storeResult(await createPull(stage), { edits: RENAME });
    const job = await publish(pull);

    expect(job.status).toBe('succeeded');
    expect(fakes.github.statuses).toEqual([
      {
        owner: 'acme',
        name: 'customer-api',
        sha: HEAD,
        state: 'failure',
        context: 'bifrost/readiness',
        description: 'Do not merge yet: acme/customer-web still reads name (E-001, E-002)',
        targetUrl: `http://localhost:5173/app/pull-requests/${String(pull._id)}`,
      },
    ]);
    expect([...fakes.github.comments.keys()]).toEqual([`${API}#184`]);
    expect(comment()).toMatch(/^<!-- bifrost:readiness:[0-9a-f]{24} -->\n### Do not merge yet/);
  });

  it('only shows "pending" while the checks run', async () => {
    const pull = await createPull(stage);
    for (const pipelineState of ['received', 'analysing', 'validating', 'assessing'] as const) {
      await PullRequest.updateOne({ _id: pull._id }, { $set: { pipelineState } });
      await publish(pull);
      expect(lastStatus()).toMatchObject({ state: 'pending', sha: HEAD });
    }
    expect(comments()).toEqual([]);
  });

  it('leaves the last result in the comment while the same commit is checked again', async () => {
    const { pull } = await storeResult(await createPull(stage), { edits: RENAME });
    await publish(pull);
    const before = comment();
    await PullRequest.updateOne({ _id: pull._id }, { $set: { pipelineState: 'validating' } });
    await publish(pull);
    expect(lastStatus()!.state).toBe('pending');
    expect(comment()).toBe(before);
  });

  it('updates the same comment when the result changes', async () => {
    const first = await storeResult(await createPull(stage), { edits: RENAME });
    await publish(first.pull);
    const { commentId } = comments()[0]!;
    const marker = comment().split('\n')[0]!;

    await storeResult(first.pull, { edits: ADDED_FIELD, extra: [passed] });
    await publish(first.pull);
    expect(lastStatus()!.state).toBe('success');
    expect(comments()).toHaveLength(1);
    expect(comments()[0]!.commentId).toBe(commentId);
    expect(comment()).toMatch(/^[^\n]+\n### Ready to merge/);
    expect(comment().split('\n')[0]).toBe(marker);
  });

  it('finds the comment with a mark that nobody else can work out', async () => {
    const { pull } = await storeResult(await createPull(stage), { edits: RENAME });
    await publish(pull);
    const marker = comment().split('\n')[0]!;
    expect(marker).not.toContain(String(pull._id));

    // The same pull request number in another organisation has its own mark.
    const other = await createStage();
    const theirs = await storeResult(await createPull(other), { edits: RENAME });
    fakes.github.comments.clear();
    await publish(theirs.pull);
    expect(comment().split('\n')[0]).not.toBe(marker);
  });

  it('says why when the analysis failed', async () => {
    const pull = await createPull(stage, {
      pipelineState: 'failed',
      pipelineError: 'The base commit cannot be read. When that is solved, run the analysis again.',
    });
    await publish(pull);
    expect(lastStatus()).toMatchObject({
      state: 'error',
      description: expect.stringContaining('The base commit cannot be read.'),
    });
    expect(comment()).toContain('### No result: the analysis failed');
    expect(comment()).toContain(
      'The analysis of this commit failed. The base commit cannot be read. When that is solved, run the analysis again.',
    );
  });

  it('only ends the status of a pull request that was closed', async () => {
    const pull = await createPull(stage, {
      githubState: 'closed',
      closedAt: new Date(),
      pipelineState: 'failed',
      pipelineError: 'The pull request was closed before its analysis had finished.',
    });
    await publish(pull);
    expect(lastStatus()!.state).toBe('error');
    expect(comments()).toEqual([]);
  });

  it('uses the token of the organisation and not that of the server', async () => {
    const tokens: string[] = [];
    resetProviders();
    registerDefaultProviders({
      ...providersFromFakes(fakes),
      github: (token) => {
        tokens.push(token);
        return fakes.github;
      },
    });
    await IntegrationConfig.create({
      organizationId: stage.organizationId,
      provider: 'github',
      status: 'connected',
      tokenEnc: encryptSecret('token-of-the-organisation'),
      tokenLast4: 'tion',
      settings: {},
      connectedBy: stage.owner.userId,
      connectedAt: new Date(),
    });
    const { pull } = await storeResult(await createPull(stage), { edits: RENAME });
    await publish(pull);
    expect(tokens).toEqual(['token-of-the-organisation']);
  });
});

describe('what people decided', () => {
  const decide = async (
    pull: { _id: unknown },
    role: 'admin' | 'reviewer',
    name: string,
    action: string,
  ) => {
    const person = await loginAs(role, { organizationId: stage.organizationId, name });
    const response = await client(person).post(
      `/api/v1/pull-requests/${String(pull._id)}/approvals`,
      { action, comment: 'The web app ships the same change today.', headSha: HEAD },
    );
    expect(response.status).toBe(201);
    await runJobsUntilIdle();
    return person;
  };

  it('is green after an override, and says who did it', async () => {
    const { pull } = await storeResult(await createPull(stage), { edits: RENAME });
    await decide(pull, 'admin', 'Ada Lovelace', 'override_approve');
    expect(lastStatus()).toMatchObject({
      state: 'success',
      description: 'Overridden by Ada Lovelace',
    });
    expect(comment()).toContain('### Overridden by Ada Lovelace');
    // The decision itself stays what it was.
    expect(comment()).toContain('Decision `BLOCKED`');
    expect(comment()).toContain('**Do not merge yet: acme/customer-web still reads name**');
    // Why somebody overrides a result is written for the team and not for GitHub.
    expect(comment()).not.toContain('ships the same change today');
  });

  it('is red while somebody holds a ready commit back', async () => {
    const { pull } = await storeResult(await createPull(stage), {
      edits: ADDED_FIELD,
      extra: [passed],
    });
    await decide(pull, 'reviewer', 'Grace Hopper', 'request_changes');
    expect(lastStatus()).toMatchObject({
      state: 'failure',
      description: 'Changes requested by Grace Hopper',
    });
    expect(comment()).toContain('### Changes requested by Grace Hopper');
    expect(comment()).toContain('**Ready to merge: no check found a problem**');
  });

  it('counts approvals of a ready commit', async () => {
    const { pull } = await storeResult(await createPull(stage), {
      edits: ADDED_FIELD,
      extra: [passed],
    });
    await publish(pull);
    expect(comment()).toContain('approvals 0 of 1');
    await decide(pull, 'reviewer', 'Grace Hopper', 'approve');
    expect(lastStatus()!.description).toBe('Ready to merge: no check found a problem');
    expect(comment()).toContain('approvals 1 of 1');
  });

  it('drops an override when the next result has a new problem', async () => {
    const { pull } = await storeResult(await createPull(stage), { edits: RENAME });
    await decide(pull, 'admin', 'Ada Lovelace', 'override_approve');
    const failures = [{ name: 'keeps the id', message: 'expected 1 to be 2' }];
    const extra = [runnerCheck('unit_tests', 'failed', { total: 47, failed: 1, failures })];
    await storeResult(pull, { edits: RENAME, extra });
    await publish(pull);
    expect(lastStatus()!.state).toBe('failure');
    expect(lastStatus()!.description).not.toContain('Overridden');
  });
});

describe('when there is nothing to do', () => {
  it('ignores a commit that is no longer the head', async () => {
    const { pull } = await storeResult(await createPull(stage), { edits: RENAME });
    const job = await publish(pull, OTHER_HEAD);
    expect(job).toMatchObject({ status: 'succeeded', result: { skipped: expect.any(String) } });
    nothingSent();
  });

  it('does not show an older result on a newer commit', async () => {
    const { pull } = await storeResult(await createPull(stage), { edits: RENAME });
    await PullRequest.updateOne(
      { _id: pull._id },
      { $set: { headSha: OTHER_HEAD, pipelineState: 'received' } },
    );
    await publish(await reload(pull));
    expect(fakes.github.statuses).toMatchObject([{ sha: OTHER_HEAD, state: 'pending' }]);
    expect(comments()).toEqual([]);
  });

  it('ignores a pull request or a repository that is gone', async () => {
    const { pull } = await storeResult(await createPull(stage), { edits: RENAME });
    await Repository.deleteOne({ _id: stage.repositoryId });
    expect((await publish(pull)).result).toEqual({
      skipped: 'The repository is no longer connected.',
    });
    await PullRequest.deleteOne({ _id: pull._id });
    expect((await publish(pull)).result).toEqual({ skipped: 'The pull request was deleted.' });
    nothingSent();
  });

  it('has nowhere to publish for a local repository', async () => {
    const local = await createStage({ provider: 'local' });
    const { pull } = await storeResult(await createPull(local), { edits: RENAME });
    expect((await publish(pull)).status).toBe('succeeded');
    nothingSent();
  });

  it('does nothing without a token', async () => {
    const { pull } = await storeResult(await createPull(stage), { edits: RENAME });
    setConfigForTests({ GITHUB_TOKEN: undefined });
    expect((await publish(pull)).result).toEqual({ skipped: 'GitHub is not connected.' });
    nothingSent();
  });
});

describe('several jobs for one pull request', () => {
  it('lets the second one wait, so that the last write has the last state', async () => {
    const { pull } = await storeResult(await createPull(stage), { edits: RENAME });
    const atWork: string[] = [];
    const original = fakes.github.setCommitStatus.bind(fakes.github);
    vi.spyOn(fakes.github, 'setCommitStatus').mockImplementation(async (...args) => {
      atWork.push('start');
      await new Promise((resolve) => setTimeout(resolve, 150));
      await original(...args);
      atWork.push('end');
    });

    const payload = { pullRequestId: String(pull._id), headSha: HEAD };
    const [a, b] = [
      await enqueue('github.publish', payload),
      await enqueue('github.publish', payload),
    ];
    const first = (await claimNextJob())!;
    const second = (await claimNextJob(new Date(Date.now() + 1)))!;
    await Promise.all([executeJob(first), executeJob(second)]);

    const states = [await readJob(a!._id), await readJob(b!._id)].map((job) => job.status).sort();
    expect(states).toEqual(['queued', 'succeeded']);
    expect(atWork).toEqual(['start', 'end']);

    await Job.updateMany({ status: 'queued' }, { $set: { runAt: new Date() } });
    await runJobsUntilIdle();
    expect(atWork).toEqual(['start', 'end', 'start', 'end']);
    expect(comments()).toHaveLength(1);
  });

  it('asks GitHub about visibility only when another repository is named', async () => {
    const { pull } = await storeResult(await createPull(stage), {
      edits: { 'README.md': 'A new text.\n' },
      extra: [passed],
    });
    await publish(pull);
    expect(calls()).toEqual(['setCommitStatus', 'upsertPullRequestComment']);
  });
});
