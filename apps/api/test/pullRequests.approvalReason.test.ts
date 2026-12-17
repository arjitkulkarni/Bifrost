import { beforeAll, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { DEFAULT_RISK_POLICY, type Role } from '@bifrost/shared';
import { Job, type IPullRequest } from '../src/db/models';
import { loadApprovalState } from '../src/modules/pullRequests/approvalState';
import type { TestSession } from './helpers';
import {
  BLOCKED,
  INCOMPLETE,
  READY,
  WARNINGS,
  contract,
  tests,
  type Check,
} from './pullRequests.fixtures';
import { Story, people, setTheStage } from './pullRequests.story';

/** The sentence that tells a person what stands between them and an approval. */

beforeAll(setTheStage);

describe('why somebody cannot approve right now', () => {
  const asking = async (pull: IPullRequest, role: Role, person?: TestSession) => {
    const { state } = await loadApprovalState(pull, {
      userId: String(person?.userId ?? new Types.ObjectId()),
      role,
    });
    expect(state.canApprove).toBe(state.reason === null);
    return state.reason;
  };

  it.each<[role: Role, checks: readonly Check[] | null, reason: string | null]>([
    ['reviewer', READY, null],
    ['admin', WARNINGS, null],
    ['viewer', READY, 'Your role is viewer. Approving takes the reviewer role or higher.'],
    ['developer', BLOCKED, 'Your role is developer. Approving takes the reviewer role or higher.'],
    [
      'owner',
      BLOCKED,
      'The decision is BLOCKED. Fix the cause, or ask an admin or owner to override it.',
    ],
    [
      'reviewer',
      INCOMPLETE,
      'Required evidence is missing. Run the missing checks, or ask an admin or owner to override it.',
    ],
    [
      'reviewer',
      null,
      'There is no decision for this commit yet. Run the analysis, or ask an admin or owner to override it.',
    ],
  ])('%s', async (role, checks, reason) => {
    const story = await Story.begin();
    if (checks) await story.run(checks);
    expect(await asking(story.pull, role)).toBe(reason);
  });

  it('says that the person has approved already, until they change their mind', async () => {
    const story = await Story.begin();
    await story.run(READY);
    await story.does('rea', 'approve');
    expect(await asking(story.pull, 'reviewer', people.rea)).toBe(
      'You already approved this commit.',
    );
    expect(await asking(story.pull, 'reviewer', people.sam)).toBeNull();
    await story.does('rea', 'request_changes');
    expect(await asking(story.pull, 'reviewer', people.rea)).toBeNull();
  });

  it('names an override that does not count any more', async () => {
    const story = await Story.begin();
    const reason = () => asking(story.pull, 'reviewer');
    const blocked =
      'The decision is BLOCKED. Fix the cause, or ask an admin or owner to override it.';
    const outdated = 'The override by ada does not cover what the checks say now.';
    await story.run(BLOCKED);
    await story.does('ada', 'override_approve');
    expect(await reason()).toBe(blocked);
    await story.run([contract('failed'), tests('failed')]);
    expect(await reason()).toBe(`${outdated} ${blocked}`);
    await story.run(INCOMPLETE);
    expect(await reason()).toBe(
      `${outdated} Required evidence is missing. Run the missing checks, or ask an admin or owner to override it.`,
    );
    // Once somebody has accepted that as well, the older one is nobody's concern.
    await story.does('olga', 'override_approve');
    expect(await reason()).toMatch(/^Required evidence is missing/);
    await story.run(READY);
    expect(await reason()).toBeNull();
  });

  it('puts the state of the pull request before the role', async () => {
    const story = await Story.begin();
    await story.run(READY);
    const closed = { ...story.pull, githubState: 'closed' as const };
    expect(await asking(closed, 'viewer')).toBe('This pull request is closed.');
    const validating = { ...story.pull, pipelineState: 'validating' as const };
    const wait = 'A validation run is in progress. Wait for its result.';
    expect(await asking(validating, 'viewer')).toBe(wait);
    expect(await asking(validating, 'owner')).toBe(wait);
  });

  it('takes a received commit for running only while its own analysis is queued', async () => {
    const queue = ({ _id, headSha }: IPullRequest) =>
      Job.create({
        type: 'pr.analyse',
        payload: { pullRequestId: String(_id), headSha },
        status: 'queued',
        runAt: new Date(),
      });
    const [story, another] = [await Story.begin(), await Story.begin()];
    await queue(another.pull);
    expect(await asking(story.pull, 'reviewer')).toMatch(/no decision/);
    await queue(story.pull);
    expect(await asking(story.pull, 'reviewer')).toMatch(/in progress/);
  });

  it('has an answer for a machine client', async () => {
    const story = await Story.begin();
    await story.run(READY);
    const { state } = await loadApprovalState(story.pull, null);
    expect(state).toMatchObject({
      canApprove: false,
      reason: 'Approving takes a signed-in person with the reviewer role or higher.',
    });
  });

  it('uses the default policy of one approval', () => {
    expect(DEFAULT_RISK_POLICY.approvalsRequired).toEqual({ READY: 1, READY_WITH_WARNINGS: 1 });
  });
});
