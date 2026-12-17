import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { Job, type IPullRequest } from '../src/db/models';
import { upstreamError } from '../src/lib/errors';
import { FAKE_TOKEN, RENAME, createPull, createStage, storeResult } from './ai.fixtures';
import { comments, lastStatus, publish, readJob } from './githubPublish.support';
import { loadAllJobHandlers, resetDatabase, runJobsUntilIdle } from './helpers';
import { fakes, resetFakes } from './setup';

/** What happens when GitHub refuses, is slow or is down. */

let pull: IPullRequest;

beforeAll(loadAllJobHandlers);
beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  setConfigForTests({ GITHUB_TOKEN: 'a-token-for-tests' });
  ({ pull } = await storeResult(await createPull(await createStage()), { edits: RENAME }));
});

const refuses = (
  status: number | null,
  text = 'Resource not accessible by personal access token',
) => upstreamError('github', `the request failed (HTTP ${status}): ${text}`, { status });

/** Lets the job run again as if its pause were over. */
async function continueLater(): Promise<void> {
  await Job.updateMany({ status: 'queued' }, { $set: { runAt: new Date() } });
  await runJobsUntilIdle();
}

describe('a refusal that will not change', () => {
  it('ends at once and says which permission is missing', async () => {
    fakes.github.errors.upsertPullRequestComment = refuses(403);
    const job = await publish(pull);
    expect(job).toMatchObject({ status: 'dead', attempts: 1 });
    expect(job.lastError).toContain(
      'The comment on acme/customer-api#184 could not be written. The GitHub token may not do that. Give it write access to "Pull requests" of acme/customer-api.',
    );
    // The status can hold back a merge, so it must not depend on the comment.
    expect(lastStatus()!.state).toBe('failure');
  });

  it('still writes the comment when the status is refused', async () => {
    fakes.github.errors.setCommitStatus = refuses(403);
    const job = await publish(pull);
    expect(job.status).toBe('dead');
    expect(job.lastError).toContain('The commit status of acme/customer-api#184 could not be set.');
    expect(job.lastError).toContain('"Commit statuses"');
    expect(job.lastError).not.toContain('The comment on');
    expect(comments()).toHaveLength(1);
  });

  it.each([
    [401, 'Connect GitHub again under Integrations'],
    [404, 'GitHub does not show acme/customer-api or this commit to the token'],
    [410, 'GitHub does not show acme/customer-api or this commit to the token'],
    [422, 'GitHub did not accept the request'],
  ])('explains status %i', async (status, words) => {
    fakes.github.errors.setCommitStatus = refuses(status);
    fakes.github.errors.upsertPullRequestComment = refuses(status);
    const job = await publish(pull);
    expect(job).toMatchObject({ status: 'dead', attempts: 1 });
    expect(job.lastError).toContain(words);
    expect(job.lastError).toContain('The comment on acme/customer-api#184');
  });

  it('does not repeat a secret from the answer', async () => {
    fakes.github.errors.setCommitStatus = refuses(422, `bad credentials ${FAKE_TOKEN}`);
    const job = await publish(pull);
    expect(job.lastError).toContain('GitHub did not accept the request');
    expect(job.lastError).not.toContain(FAKE_TOKEN);
  });
});

describe('an outage', () => {
  it.each([
    ['GitHub is down', refuses(503, 'Service unavailable')],
    ['GitHub gives no answer', refuses(null, 'The operation was aborted due to timeout')],
    ['there were too many requests', refuses(429, 'Too many requests')],
    ['the request limit is used up', refuses(403, 'API rate limit exceeded for user')],
  ])('waits and tries again when %s', async (_name, error) => {
    fakes.github.errors.setCommitStatus = error;
    fakes.github.errors.upsertPullRequestComment = error;
    const job = await publish(pull);
    // It waits without using up one of its attempts.
    expect(job).toMatchObject({ status: 'queued', attempts: 0 });
    expect(job.runAt.getTime()).toBeGreaterThan(Date.now() + 2_000);

    fakes.github.errors = {};
    await continueLater();
    expect((await readJob(job._id)).status).toBe('succeeded');
    expect(lastStatus()!.state).toBe('failure');
    expect(comments()).toHaveLength(1);
  });

  it('waits longer the longer it takes, but never more than five minutes', async () => {
    fakes.github.errors.setCommitStatus = refuses(503);
    const { _id } = await publish(pull);
    const pauseAfter = async (minutes: number): Promise<number> => {
      const createdAt = new Date(Date.now() - minutes * 60_000);
      await Job.collection.updateOne({ _id }, { $set: { createdAt } });
      await continueLater();
      return ((await readJob(_id)).runAt.getTime() - Date.now()) / 60_000;
    };
    expect(await pauseAfter(2)).toBeCloseTo(2, 0);
    expect(await pauseAfter(40)).toBeCloseTo(5, 0);
  });

  it('gives up after an hour and leaves the reason with the job', async () => {
    fakes.github.errors.setCommitStatus = refuses(503, 'Service unavailable');
    const { _id } = await publish(pull);
    const createdAt = new Date(Date.now() - 61 * 60_000);
    await Job.collection.updateOne({ _id }, { $set: { createdAt } });
    for (let attempt = 0; attempt < 5; attempt++) await continueLater();
    const job = await readJob(_id);
    expect(job.status).toBe('dead');
    expect(job.lastError).toContain('GitHub could not be reached');
    expect(job.lastError).toContain('Service unavailable');
  });

  it('retries only the part that can still work', async () => {
    fakes.github.errors.setCommitStatus = refuses(403);
    fakes.github.errors.upsertPullRequestComment = refuses(503);
    const job = await publish(pull);
    expect(job.status).toBe('queued');
    delete fakes.github.errors.upsertPullRequestComment;
    await continueLater();
    expect(comments()).toHaveLength(1);
    const after = await readJob(job._id);
    expect(after.status).toBe('dead');
    expect(after.lastError).toContain('"Commit statuses"');
  });
});
