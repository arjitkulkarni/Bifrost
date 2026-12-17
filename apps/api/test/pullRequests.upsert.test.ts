import { beforeEach, describe, expect, it } from 'vitest';
import { PullRequest, type IPullRequest } from '../src/db/models';
import { recordAudit } from '../src/modules/audit/service';
import { upsertLocalPullRequest } from '../src/modules/pullRequests/local';
import { upsertPullRequest, type UpsertPullRequestInput } from '../src/modules/pullRequests/upsert';
import { resetDatabase } from './helpers';
import {
  BLOCKED,
  READY,
  createStage,
  reload,
  sha,
  storeRun,
  type Stage,
} from './pullRequests.fixtures';

/** GitHub delivers late, twice and in any order. Whatever happens, the newest state has to win. */

let stage: Stage;

beforeEach(async () => {
  await resetDatabase();
  stage = await createStage();
});

const at = (time: string) => new Date(`2026-12-01T${time}Z`);

const input = (overrides: Partial<UpsertPullRequestInput> = {}): UpsertPullRequestInput => ({
  repository: stage.repository,
  number: 184,
  title: 'Rename name to fullName',
  body: 'Part of the profile clean-up.',
  author: 'ada',
  htmlUrl: 'https://github.com/acme/customer-api/pull/184',
  baseBranch: 'main',
  baseSha: sha('base'),
  headBranch: 'rename-full-name',
  headSha: sha('A'),
  fromFork: false,
  openedAt: at('09:00:00'),
  eventAt: at('09:00:00'),
  ...overrides,
});

const stored = async (): Promise<IPullRequest> => {
  const rows = await PullRequest.find().lean<IPullRequest[]>();
  expect(rows).toHaveLength(1);
  return rows[0]!;
};

describe('a new pull request', () => {
  it('is stored for its repository, project and organisation, without a result', async () => {
    const result = await upsertPullRequest(input({ fromFork: true }));
    expect(result).toMatchObject({ created: true, headChanged: false, stale: false });
    const row = await stored();
    expect(result.pullRequest).toMatchObject({ _id: row._id, headSha: sha('A') });
    expect(row).toMatchObject({
      organizationId: stage.repository.organizationId,
      projectId: stage.projectId,
      repositoryId: stage.repository._id,
      repoKey: 'acme/customer-api',
      repoFullName: 'acme/customer-api',
      number: 184,
      title: 'Rename name to fullName',
      body: 'Part of the profile clean-up.',
      author: 'ada',
      htmlUrl: 'https://github.com/acme/customer-api/pull/184',
      baseBranch: 'main',
      baseSha: sha('base'),
      headBranch: 'rename-full-name',
      fromFork: true,
      githubState: 'open',
      pipelineState: 'received',
      pipelineError: null,
      openedAt: at('09:00:00'),
      lastEventAt: at('09:00:00'),
      latest: { headSha: null, decision: null, affectedComponents: 0 },
    });
  });

  it('is stored once when twenty deliveries arrive together', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => upsertPullRequest(input())));
    await stored();
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(results.some((r) => r.stale || r.headChanged)).toBe(false);
  });

  it('is another one in another organisation, also for the same GitHub repository', async () => {
    const other = await createStage();
    await upsertPullRequest(input());
    const second = await upsertPullRequest(input({ repository: other.repository }));
    expect(second.created).toBe(true);
    expect(await PullRequest.countDocuments()).toBe(2);
  });

  it('keeps text from outside within its limits and says where it was cut', async () => {
    const fits = { title: 'x'.repeat(500), body: 'y'.repeat(65_536) };
    await upsertPullRequest(input(fits));
    expect(await stored()).toMatchObject(fits);

    const tooLong = { title: 'x'.repeat(501), body: 'y'.repeat(65_537), author: '  ' };
    await upsertPullRequest(input({ ...tooLong, eventAt: at('09:01:00') }));
    const row = await stored();
    expect(row.title).toHaveLength(500);
    expect(row.title.endsWith('…')).toBe(true);
    expect(row.body).toHaveLength(65_536);
    expect(row.body.endsWith('[The description is longer and was cut here.]')).toBe(true);
    expect(row.author).toBe('unknown');
  });

  it('has a title even when the source has none, and no link but a web address', async () => {
    await upsertPullRequest(input({ title: '   ', htmlUrl: 'javascript:alert(1)' }));
    expect(await stored()).toMatchObject({ title: 'Pull request #184', htmlUrl: null });
  });

  it('says why a row cannot be stored, and does not mistake that for a taken number', async () => {
    await expect(upsertPullRequest(input({ headSha: '' }))).rejects.toThrow(/headSha/);
    expect(await PullRequest.countDocuments()).toBe(0);
  });
});

describe('a later event', () => {
  it('that says the same again changes nothing, not even the time', async () => {
    const { pullRequest } = await upsertPullRequest(input());
    const again = await upsertPullRequest(input());
    expect(again).toEqual({ pullRequest, created: false, headChanged: false, stale: false });
    expect((await stored()).updatedAt).toEqual(pullRequest.updatedAt);
  });

  it('with the same commit updates the text and keeps the result', async () => {
    const { pullRequest } = await upsertPullRequest(input());
    await storeRun(pullRequest, READY);
    const before = await stored();
    const edited = await upsertPullRequest(input({ title: 'Rename it', eventAt: at('09:05:00') }));
    expect(edited).toMatchObject({ created: false, headChanged: false, stale: false });
    expect(await stored()).toMatchObject({
      title: 'Rename it',
      lastEventAt: at('09:05:00'),
      pipelineState: 'reported',
      latest: before.latest,
    });
  });

  it('with a new commit throws away the result and the error of the old one', async () => {
    const { pullRequest } = await upsertPullRequest(input());
    await storeRun(pullRequest, BLOCKED);
    await PullRequest.updateOne(
      { _id: pullRequest._id },
      { $set: { pipelineState: 'failed', pipelineError: 'The runner did not answer' } },
    );
    const pushed = await upsertPullRequest(input({ headSha: sha('B'), eventAt: at('09:05:00') }));
    expect(pushed).toMatchObject({ created: false, headChanged: true, stale: false });
    const row = await stored();
    expect(row).toMatchObject({
      headSha: sha('B'),
      pipelineState: 'received',
      pipelineError: null,
    });
    expect(row.latest).toEqual({
      headSha: null,
      analysisId: null,
      validationRunId: null,
      assessmentId: null,
      aiAnalysisId: null,
      decision: null,
      riskScore: null,
      riskBand: null,
      impactCoveragePercent: null,
      affectedComponents: 0,
      decidedAt: null,
    });
  });

  it('that is older than the stored state is stale, whatever it says', async () => {
    await upsertPullRequest(input({ headSha: sha('B'), eventAt: at('09:05:00') }));
    const before = await stored();
    const late = await upsertPullRequest(input({ headSha: sha('A'), title: 'Old title' }));
    expect(late).toMatchObject({ created: false, headChanged: false, stale: true });
    expect(late.pullRequest.headSha).toBe(sha('B'));
    expect(await stored()).toEqual(before);
  });

  it('wins when it is newer, in whatever order thirty of them arrive', async () => {
    const pushes = Array.from({ length: 30 }, (_, i) =>
      input({ headSha: sha(`push ${i}`), eventAt: at(`10:00:${String(i).padStart(2, '0')}`) }),
    );
    const shuffled = pushes
      .map((push, i) => ({ push, rank: (i * 7) % 30 }))
      .sort((a, b) => a.rank - b.rank)
      .map(({ push }) => push);
    const results = await Promise.all(shuffled.map((push) => upsertPullRequest(push)));
    expect(await stored()).toMatchObject({ headSha: sha('push 29'), lastEventAt: at('10:00:29') });
    expect(results.filter((r) => r.created)).toHaveLength(1);
  });
});

/** GitHub's times have a resolution of one second, and a script can push twice in one second. */
describe('two commits in the same second', () => {
  const remember = (pull: IPullRequest) =>
    recordAudit({
      organizationId: pull.organizationId,
      action: 'validation.started',
      actor: { type: 'webhook', id: null, name: 'github' },
      target: { type: 'pull_request', id: String(pull._id) },
      metadata: { repository: pull.repoFullName, number: pull.number, headSha: pull.headSha },
    });

  it('the one nobody has seen yet is the newer one', async () => {
    const { pullRequest } = await upsertPullRequest(input());
    await remember(pullRequest);
    const second = await upsertPullRequest(input({ headSha: sha('B') }));
    expect(second).toMatchObject({ headChanged: true, stale: false });
    await remember(second.pullRequest);

    // The first delivery again: it would move the pull request back to the older commit.
    const again = await upsertPullRequest(input());
    expect(again).toMatchObject({ headChanged: false, stale: true });
    expect((await stored()).headSha).toBe(sha('B'));
  });

  it('what is known about another pull request of the same branch does not matter', async () => {
    const sibling = await upsertPullRequest(
      input({ number: 185, baseBranch: 'release', headSha: sha('B') }),
    );
    await remember(sibling.pullRequest);
    await upsertPullRequest(input());
    expect(await upsertPullRequest(input({ headSha: sha('B') }))).toMatchObject({
      headChanged: true,
      stale: false,
    });
  });

  it('what another organisation has written down does not matter, whatever it names', async () => {
    const other = await createStage();
    const { pullRequest } = await upsertPullRequest(input());
    const { organizationId } = other.repository;
    await remember({ ...pullRequest, organizationId, headSha: sha('B') });
    expect(await upsertPullRequest(input({ headSha: sha('B') }))).toMatchObject({
      headChanged: true,
      stale: false,
    });
  });
});

describe('a finished pull request', () => {
  const finish = async (githubState: 'closed' | 'merged') => {
    const { pullRequest } = await upsertPullRequest(input());
    await storeRun(pullRequest, READY);
    await PullRequest.updateOne(
      { _id: pullRequest._id },
      {
        $set: {
          githubState,
          closedAt: at('10:00:00'),
          ...(githubState === 'merged' ? { mergedAt: at('10:00:00'), mergeSha: sha('M') } : {}),
        },
      },
    );
    return reload(pullRequest);
  };

  it('is not opened again by an event from before the end', async () => {
    const before = await finish('closed');
    const late = await upsertPullRequest(input({ title: 'Edited', eventAt: at('09:59:00') }));
    expect(late.stale).toBe(true);
    const sameSecond = await upsertPullRequest(input({ title: 'Edited', eventAt: at('10:00:00') }));
    expect(sameSecond.stale).toBe(true);
    expect(await stored()).toEqual(before);
  });

  it('is open again after it was reopened, and the result for the same commit still holds', async () => {
    const before = await finish('closed');
    const reopened = await upsertPullRequest(input({ eventAt: at('10:30:00') }));
    expect(reopened).toMatchObject({ created: false, headChanged: false, stale: false });
    expect(await stored()).toMatchObject({
      githubState: 'open',
      closedAt: null,
      latest: before.latest,
    });
  });

  it('stays merged for ever, because GitHub cannot reopen it', async () => {
    const before = await finish('merged');
    const late = await upsertPullRequest(input({ headSha: sha('B'), eventAt: at('12:00:00') }));
    expect(late).toMatchObject({ headChanged: false, stale: true });
    expect(await stored()).toEqual(before);
  });
});

describe('a branch of a local repository', () => {
  const branch = (headBranch: string, overrides: Partial<UpsertPullRequestInput> = {}) => {
    const { number: _number, ...rest } = input({ headBranch, htmlUrl: null, ...overrides });
    return rest;
  };
  const numbers = async () =>
    (await PullRequest.find().sort({ number: 1 }).lean()).map((p) => [p.number, p.headBranch]);

  beforeEach(async () => {
    await resetDatabase();
    stage = await createStage({ provider: 'local', fullName: 'local/customer-api' });
  });

  it('gets the next free number, counted per repository', async () => {
    const first = await upsertLocalPullRequest(branch('first'));
    expect(first).toMatchObject({ created: true, headChanged: false, stale: false });
    await upsertLocalPullRequest(branch('second'));
    const other = await createStage({ provider: 'local', fullName: 'local/customer-web' });
    const elsewhere = await upsertLocalPullRequest(
      branch('first', { repository: other.repository }),
    );
    expect(elsewhere.pullRequest.number).toBe(1);
    expect(await numbers()).toEqual([
      [1, 'first'],
      [1, 'first'],
      [2, 'second'],
    ]);
  });

  it('is the same pull request while it is open, with its author and description', async () => {
    await upsertLocalPullRequest(branch('first'));
    const again = await upsertLocalPullRequest(
      branch('first', {
        headSha: sha('B'),
        title: 'Better title',
        body: '',
        author: 'grace',
        eventAt: at('09:10:00'),
      }),
    );
    expect(again).toMatchObject({ created: false, headChanged: true });
    expect(again.pullRequest).toMatchObject({
      number: 1,
      headSha: sha('B'),
      title: 'Better title',
      body: 'Part of the profile clean-up.',
      author: 'ada',
    });
  });

  it('is a new one after the old one was closed', async () => {
    const first = await upsertLocalPullRequest(branch('first'));
    await PullRequest.updateOne(
      { _id: first.pullRequest._id },
      { $set: { githubState: 'merged', closedAt: at('09:30:00') } },
    );
    const second = await upsertLocalPullRequest(branch('first', { eventAt: at('10:00:00') }));
    expect(second).toMatchObject({ created: true, pullRequest: { number: 2 } });
  });

  it('is stored once when many people ask for it together', async () => {
    const results = await Promise.all(
      Array.from({ length: 15 }, () => upsertLocalPullRequest(branch('first'))),
    );
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await numbers()).toEqual([[1, 'first']]);
  });

  it('does not take the number of another branch that is stored at the same time', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `branch-${i}`);
    await Promise.all(
      names.flatMap((name) => [branch(name), branch(name)]).map(upsertLocalPullRequest),
    );
    const rows = await numbers();
    expect(rows.map(([number]) => number)).toEqual(names.map((_, i) => i + 1));
    expect(rows.map(([, name]) => name).sort()).toEqual([...names].sort());
  });
});
