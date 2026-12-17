import { beforeAll, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import type { ApprovalAction } from '@bifrost/shared';
import { Approval, EvidenceRecord, PullRequest, RiskAssessment } from '../src/db/models';
import { loadApprovalState } from '../src/modules/pullRequests/approvalState';
import {
  BLOCKED,
  INCOMPLETE,
  READY,
  TESTS,
  WARNINGS,
  contract,
  reload,
  sha,
  storeApproval,
  tests,
} from './pullRequests.fixtures';
import {
  Story,
  approvalsOf,
  does,
  needs,
  people,
  push,
  run,
  setTheStage,
  type Tale,
} from './pullRequests.story';

/** The rules of approval as a table. pullRequests.problems.test.ts has what an override covers. */

beforeAll(setTheStage);

const aReadyDecision: Tale[] = [
  ['waits for an approval', [run(READY)], { decision: 'READY', valid: 0, approved: false }],
  [
    'takes one approval by default',
    [run(READY), does('rea', 'approve')],
    { decision: 'READY', valid: 1, approved: true },
  ],
  [
    'can need two people, and one of them twice is still one',
    [needs(2), run(READY), does('rea', 'approve'), does('rea', 'approve')],
    { decision: 'READY', required: 2, valid: 1, approved: false },
  ],
  [
    'is approved when two people satisfy a policy of two',
    [needs(2), run(READY), does('rea', 'approve'), does('sam', 'approve')],
    { decision: 'READY', required: 2, valid: 2, approved: true },
  ],
  [
    'is approved by itself when the policy needs nobody',
    [needs(0), run(READY)],
    { decision: 'READY', required: 0, valid: 0, approved: true },
  ],
  [
    'is held back by a request for changes, also when the policy needs nobody',
    [needs(0), run(READY), does('rea', 'request_changes')],
    { decision: 'READY', required: 0, valid: 0, approved: false, heldBy: 'rea' },
  ],
  [
    'has its own number of approvals when there are warnings',
    [needs(1, 2), run(WARNINGS), does('rea', 'approve')],
    { decision: 'READY_WITH_WARNINGS', required: 2, valid: 1, approved: false },
  ],
  [
    'follows a stricter policy from the moment it is saved',
    [run(READY), does('rea', 'approve'), needs(2)],
    { decision: 'READY', required: 2, valid: 1, approved: false },
  ],
  [
    'is the only kind a policy of zero applies to',
    [needs(0), run(BLOCKED)],
    { decision: 'BLOCKED', valid: 0, approved: false },
  ],
  [
    'is the only kind a policy of zero applies to, and missing evidence is not ready either',
    [needs(0), run(INCOMPLETE)],
    { decision: 'INCOMPLETE', valid: 0, approved: false },
  ],
  [
    'is the only kind a policy of zero applies to, and no decision is not a ready one',
    [needs(0)],
    { decision: null, valid: 0, approved: false },
  ],
];

const severalPeople: Tale[] = [
  [
    'a request for changes holds back what others approved',
    [run(READY), does('rea', 'approve'), does('sam', 'request_changes')],
    { decision: 'READY', valid: 1, approved: false, heldBy: 'sam' },
  ],
  [
    'nobody else can lift a block, not even an owner',
    [run(READY), does('sam', 'block'), does('rea', 'approve'), does('olga', 'approve')],
    { decision: 'READY', valid: 2, approved: false, heldBy: 'sam' },
  ],
  [
    'the person who blocked can lift it by approving',
    [run(READY), does('sam', 'block'), does('sam', 'approve')],
    { decision: 'READY', valid: 1, approved: true },
  ],
  [
    'an approval is taken back by blocking',
    [run(READY), does('rea', 'approve'), does('rea', 'block')],
    { decision: 'READY', valid: 0, approved: false, heldBy: 'rea' },
  ],
  [
    'of two people who hold it back the newest is named',
    [run(READY), does('rea', 'block'), does('sam', 'request_changes')],
    { decision: 'READY', valid: 0, approved: false, heldBy: 'sam' },
  ],
  [
    'when that one gives in, the other one still holds',
    [run(READY), does('rea', 'block'), does('sam', 'request_changes'), does('sam', 'approve')],
    { decision: 'READY', valid: 1, approved: false, heldBy: 'rea' },
  ],
];

const changingCommits: Tale[] = [
  [
    'a new commit needs a new approval',
    [run(READY), does('rea', 'approve'), push, run(READY)],
    { decision: 'READY', valid: 0, approved: false },
  ],
  [
    'a new commit also ends a block',
    [run(READY), does('rea', 'block'), push, run(READY), does('sam', 'approve')],
    { decision: 'READY', valid: 1, approved: true },
  ],
  [
    'an override does not move on to the next commit, even with the same problem',
    [run(BLOCKED), does('ada', 'override_approve'), push, run(BLOCKED)],
    { decision: 'BLOCKED', valid: 0, approved: false },
  ],
  [
    'the old decision does not apply to a commit that was not assessed yet',
    [run(READY), does('rea', 'approve'), push],
    { decision: null, valid: 0, approved: false },
  ],
];

const changingDecisions: Tale[] = [
  [
    'a plain approval is worth nothing once a rerun says BLOCKED',
    [run(READY), does('rea', 'approve'), run(BLOCKED)],
    { decision: 'BLOCKED', valid: 0, approved: false },
  ],
  [
    'nor when required evidence goes missing',
    [run(READY), does('rea', 'approve'), run(INCOMPLETE)],
    { decision: 'INCOMPLETE', valid: 0, approved: false },
  ],
  [
    'it counts again when the next rerun is READY',
    [run(READY), does('rea', 'approve'), run(BLOCKED), run(READY)],
    { decision: 'READY', valid: 1, approved: true },
  ],
];

const overrides: Tale[] = [
  [
    'one releases a BLOCKED commit, whatever number the policy has',
    [needs(5), run(BLOCKED), does('ada', 'override_approve')],
    { decision: 'BLOCKED', valid: 1, approved: true, overriddenBy: 'ada' },
  ],
  [
    'one releases an INCOMPLETE commit',
    [run(INCOMPLETE), does('olga', 'override_approve')],
    { decision: 'INCOMPLETE', valid: 1, approved: true, overriddenBy: 'olga' },
  ],
  [
    'it survives a rerun that finds the same problem',
    [run(BLOCKED), does('ada', 'override_approve'), run(BLOCKED)],
    { decision: 'BLOCKED', valid: 1, approved: true, overriddenBy: 'ada' },
  ],
  [
    'it survives a rerun that numbers the checks differently',
    [
      run(BLOCKED),
      does('ada', 'override_approve'),
      run([tests('passed'), contract('passed', 'contract:other'), contract('failed')]),
    ],
    { decision: 'BLOCKED', valid: 1, approved: true, overriddenBy: 'ada' },
  ],
  [
    'it stops counting when another check fails as well',
    [run(BLOCKED), does('ada', 'override_approve'), run([contract('failed'), tests('failed')])],
    { decision: 'BLOCKED', valid: 0, approved: false },
  ],
  [
    'it stops counting when another failure takes the evidence id of the accepted one',
    [
      run([contract('failed'), tests('passed')]),
      does('ada', 'override_approve'),
      run([contract('failed', 'contract:another consumer'), tests('passed')]),
    ],
    { decision: 'BLOCKED', valid: 0, approved: false },
  ],
  [
    'it stops counting when required evidence goes missing on top',
    [run(BLOCKED), does('ada', 'override_approve'), run([contract('failed'), tests('not_run')])],
    { decision: 'BLOCKED', valid: 0, approved: false },
  ],
  [
    'accepting that the tests did not run is not accepting that they fail',
    [run(INCOMPLETE), does('ada', 'override_approve'), run([contract('passed'), tests('failed')])],
    { decision: 'BLOCKED', valid: 0, approved: false },
  ],
  [
    'also when the failure comes in late, within the same run',
    [
      run(INCOMPLETE),
      does('ada', 'override_approve'),
      (s) => s.assessAgain({ key: TESTS, status: 'failed' }),
    ],
    { decision: 'BLOCKED', valid: 0, approved: false },
  ],
  [
    'also next to a failure that was accepted',
    [
      run([contract('failed'), tests('not_run')]),
      does('ada', 'override_approve'),
      run([contract('failed'), tests('failed')]),
    ],
    { decision: 'BLOCKED', valid: 0, approved: false },
  ],
  [
    'a failure that was accepted may have no result the next time',
    [
      run([contract('passed'), tests('failed')]),
      does('ada', 'override_approve'),
      run([contract('passed'), tests('unknown')]),
    ],
    { decision: 'INCOMPLETE', valid: 1, approved: true, overriddenBy: 'ada' },
  ],
  [
    'fewer problems than were accepted are fine',
    [
      run([contract('failed'), tests('failed')]),
      does('ada', 'override_approve'),
      run([contract('failed'), tests('passed')]),
    ],
    { decision: 'BLOCKED', valid: 1, approved: true, overriddenBy: 'ada' },
  ],
  [
    'a new override accepts the new problem',
    [
      run(BLOCKED),
      does('ada', 'override_approve'),
      run([contract('failed'), tests('failed')]),
      does('olga', 'override_approve'),
    ],
    { decision: 'BLOCKED', valid: 1, approved: true, overriddenBy: 'olga' },
  ],
  [
    'on a ready decision an earlier one is an ordinary approval',
    [run(BLOCKED), does('ada', 'override_approve'), run(READY)],
    { decision: 'READY', valid: 1, approved: true },
  ],
  [
    'a block beats it',
    [run(BLOCKED), does('ada', 'override_approve'), does('rea', 'block')],
    { decision: 'BLOCKED', valid: 1, approved: false, heldBy: 'rea' },
  ],
  [
    'the admin who gave it can change their mind',
    [run(BLOCKED), does('ada', 'override_approve'), does('ada', 'request_changes')],
    { decision: 'BLOCKED', valid: 0, approved: false, heldBy: 'ada' },
  ],
];

const overridesBeforeADecision: Tale[] = [
  [
    'one is possible',
    [does('ada', 'override_approve')],
    { decision: null, valid: 1, approved: true, overriddenBy: 'ada' },
  ],
  [
    'it accepted nothing, so the first failure ends it',
    [does('ada', 'override_approve'), run(BLOCKED)],
    { decision: 'BLOCKED', valid: 0, approved: false },
  ],
  [
    'so does missing evidence',
    [does('ada', 'override_approve'), run(INCOMPLETE)],
    { decision: 'INCOMPLETE', valid: 0, approved: false },
  ],
  [
    'on a ready decision it is an approval like any other',
    [does('ada', 'override_approve'), run(READY)],
    { decision: 'READY', valid: 1, approved: true },
  ],
];

const chapters = {
  'a ready decision': aReadyDecision,
  'several people and changed minds': severalPeople,
  'new commits': changingCommits,
  'another decision for the same commit': changingDecisions,
  'an override': overrides,
  'an override before there is a decision': overridesBeforeADecision,
};

describe.each(Object.entries(chapters))('%s', (_chapter, tales) => {
  it.each(tales)('%s', async (_name, steps, outcome) => {
    const story = await Story.begin();
    for (const step of steps) await step(story);

    const { state, overriddenBy } = await approvalsOf(story.pull);
    expect({
      decision: story.pull.latest.decision,
      required: state.required,
      valid: state.validApprovals,
      approved: state.approvedForRelease,
      heldBy: state.blockedBy?.user.name ?? null,
      overriddenBy,
    }).toEqual({ required: 1, heldBy: null, overriddenBy: null, ...outcome });
  });
});

describe('states that only the database can show', () => {
  it('keeps the policy a merged pull request was decided under', async () => {
    const story = await Story.begin();
    await story.run(READY);
    await story.does('rea', 'approve');
    await PullRequest.updateOne(
      { _id: story.pull._id },
      { $set: { githubState: 'merged', mergedAt: new Date() } },
    );
    await story.needs(3);
    const { state } = await approvalsOf(await reload(story.pull));
    expect(state).toMatchObject({ required: 1, validApprovals: 1, approvedForRelease: true });
  });

  it('after the retention period, an override stands for the assessment it was given on', async () => {
    const story = await Story.begin();
    await story.run(BLOCKED);
    await story.does('ada', 'override_approve');
    await PullRequest.updateOne({ _id: story.pull._id }, { $set: { githubState: 'merged' } });
    await RiskAssessment.deleteMany({ pullRequestId: story.pull._id });
    await EvidenceRecord.deleteMany({ pullRequestId: story.pull._id });
    expect((await approvalsOf(await reload(story.pull))).overriddenBy).toBe('ada');

    await Approval.updateMany(
      { pullRequestId: story.pull._id },
      { $set: { assessmentId: new Types.ObjectId() } },
    );
    const { state, overriddenBy } = await approvalsOf(await reload(story.pull));
    expect({ overriddenBy, approved: state.approvedForRelease }).toEqual({
      overriddenBy: null,
      approved: false,
    });
  });

  it('keeps the result of a commit and its approvals when a rerun fails', async () => {
    const story = await Story.begin();
    await story.run(READY);
    await story.does('rea', 'approve');
    await PullRequest.updateOne(
      { _id: story.pull._id },
      { $set: { pipelineState: 'failed', pipelineError: 'GitHub did not answer' } },
    );
    const { state } = await approvalsOf(await reload(story.pull));
    expect(state).toMatchObject({ required: 1, validApprovals: 1, approvedForRelease: true });
  });

  it('never counts a result that belongs to another commit', async () => {
    const story = await Story.begin();
    await story.run(READY);
    await story.does('rea', 'approve');
    await story.does('ada', 'approve');
    // A row as no code should write it: the head has moved and the result stayed.
    await PullRequest.updateOne({ _id: story.pull._id }, { $set: { headSha: sha('moved') } });
    await storeApproval(await reload(story.pull), people.sam, 'approve');
    const { state } = await approvalsOf(await reload(story.pull));
    expect(state).toMatchObject({ required: 1, validApprovals: 0, approvedForRelease: false });
  });

  it('decides by the later action when two of one person have the same time', async () => {
    const createdAt = new Date();
    const order = async (first: ApprovalAction, second: ApprovalAction) => {
      const story = await Story.begin();
      await story.run(READY);
      await storeApproval(story.pull, people.rea, first, { createdAt });
      await storeApproval(story.pull, people.rea, second, { createdAt });
      return (await approvalsOf(story.pull)).state.approvedForRelease;
    };
    expect(await order('block', 'approve')).toBe(true);
    expect(await order('approve', 'block')).toBe(false);
  });

  it('refuses to guess when there is no policy', async () => {
    const story = await Story.begin();
    await expect(
      loadApprovalState({ ...story.pull, projectId: new Types.ObjectId() }),
    ).rejects.toThrow(/No risk policy/);
  });

  it('lists every action, newest first, and marks those for earlier commits', async () => {
    const story = await Story.begin();
    await story.run(READY);
    await story.does('rea', 'request_changes');
    await story.push();
    await story.run(READY);
    await story.does('rea', 'approve');
    const { approvals } = await approvalsOf(story.pull);
    expect(approvals.map((a) => [a.action, a.stale])).toEqual([
      ['approve', false],
      ['request_changes', true],
    ]);
  });
});
