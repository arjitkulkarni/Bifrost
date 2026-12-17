import { beforeAll, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import type { ApprovalAction, CreateApprovalInput, Role } from '@bifrost/shared';
import {
  Approval,
  AuditLog,
  Job,
  OutboundWebhook,
  PullRequest,
  RiskAssessment,
  type IPullRequest,
} from '../src/db/models';
import { client, resetDatabase, type TestSession } from './helpers';
import {
  BLOCKED,
  CONTRACT,
  INCOMPLETE,
  READY,
  WARNINGS,
  apiKeyClient,
  createPull,
  createStage,
  join,
  reload,
  sha,
  storeRun,
  type Check,
  type Stage,
} from './pullRequests.fixtures';

/** Recording what a person decided. What counts afterwards is in pullRequests.approvalState. */

let stage: Stage;
let pullNumber = 0;
const people = {} as Record<Role, TestSession>;

beforeAll(async () => {
  await resetDatabase();
  stage = await createStage();
  people.owner = stage.owner;
  for (const role of ['viewer', 'developer', 'reviewer', 'admin'] as const) {
    people[role] = await join(stage, role, `${role} one`);
  }
});

const pullWith = async (
  checks: readonly Check[] | null,
  on: Stage = stage,
): Promise<IPullRequest> => {
  const pull = await createPull(on, { number: ++pullNumber });
  if (checks) await storeRun(pull, checks);
  return reload(pull);
};

const url = (pull: Pick<IPullRequest, '_id'>) =>
  `/api/v1/pull-requests/${String(pull._id)}/approvals`;

const record = (
  who: TestSession | null,
  pull: IPullRequest,
  input: Partial<CreateApprovalInput> = {},
) =>
  client(who).post(url(pull), {
    action: 'approve',
    comment: 'Looked at every reader',
    headSha: pull.headSha,
    ...input,
  });

const countOf = (pull: IPullRequest) => Approval.countDocuments({ pullRequestId: pull._id });

describe('who may do what', () => {
  const decisions = [READY, WARNINGS, BLOCKED, INCOMPLETE, null];
  const rules: Array<[Role, ApprovalAction, statuses: number[]]> = [
    //                                READY WARNINGS BLOCKED INCOMPLETE no decision
    ['viewer', 'approve', [403, 403, 403, 403, 403]],
    ['viewer', 'request_changes', [403, 403, 403, 403, 403]],
    ['viewer', 'block', [403, 403, 403, 403, 403]],
    ['viewer', 'override_approve', [403, 403, 403, 403, 403]],
    ['developer', 'approve', [403, 403, 403, 403, 403]],
    ['developer', 'request_changes', [403, 403, 403, 403, 403]],
    ['developer', 'block', [403, 403, 403, 403, 403]],
    ['developer', 'override_approve', [403, 403, 403, 403, 403]],
    ['reviewer', 'approve', [201, 201, 409, 409, 409]],
    ['reviewer', 'request_changes', [201, 201, 201, 201, 201]],
    ['reviewer', 'block', [201, 201, 201, 201, 201]],
    ['reviewer', 'override_approve', [403, 403, 403, 403, 403]],
    ['admin', 'approve', [201, 201, 409, 409, 409]],
    ['admin', 'request_changes', [201, 201, 201, 201, 201]],
    ['admin', 'block', [201, 201, 201, 201, 201]],
    ['admin', 'override_approve', [409, 409, 201, 201, 201]],
    ['owner', 'approve', [201, 201, 409, 409, 409]],
    ['owner', 'request_changes', [201, 201, 201, 201, 201]],
    ['owner', 'block', [201, 201, 201, 201, 201]],
    ['owner', 'override_approve', [409, 409, 201, 201, 201]],
  ];
  const pulls: IPullRequest[] = [];
  beforeAll(async () => {
    for (const checks of decisions) pulls.push(await pullWith(checks));
  });

  it.each(rules)('%s: %s', async (role, action, statuses) => {
    const answers: number[] = [];
    for (const [i, pull] of pulls.entries()) {
      const before = await countOf(pull);
      const res = await record(people[role], pull, { action });
      answers.push(res.status);
      // A refused action must not leave anything behind that could count later.
      expect(await countOf(pull), JSON.stringify(res.body)).toBe(
        before + (statuses[i] === 201 ? 1 : 0),
      );
    }
    expect(answers).toEqual(statuses);
  });

  it('says what to do instead', async () => {
    const [ready, , blocked, incomplete, undecided] = pulls as [
      IPullRequest,
      IPullRequest,
      IPullRequest,
      IPullRequest,
      IPullRequest,
    ];
    const answer = async (...args: Parameters<typeof record>) =>
      (await record(...args)).body.error.message as string;
    const { admin, reviewer } = people;
    expect(await answer(reviewer, blocked)).toBe(
      'A BLOCKED pull request cannot be approved. Fix the cause, or have an admin or owner override it with a comment.',
    );
    expect(await answer(reviewer, incomplete)).toMatch(/^Required evidence is missing/);
    expect(await answer(reviewer, undecided)).toMatch(/^There is no decision for this commit yet/);
    expect(await answer(admin, ready, { action: 'override_approve' })).toBe(
      'The decision is READY, so a normal approval is enough.',
    );
    expect(await answer(reviewer, blocked, { action: 'override_approve' })).toBe(
      'Your role is reviewer. Overriding a decision takes the admin role or higher.',
    );
  });
});

describe('what is refused before anybody looks at the decision', () => {
  it.each<[name: string, input: Record<string, unknown>, field: string]>([
    ['an unknown action', { action: 'merge' }, 'action'],
    ['a block without a comment', { action: 'block', comment: '' }, 'comment'],
    [
      'a request for changes with two characters',
      { action: 'request_changes', comment: 'no' },
      'comment',
    ],
    [
      'an override with nothing but spaces',
      { action: 'override_approve', comment: '     ' },
      'comment',
    ],
    ['a comment of more than 2,000 characters', { comment: 'x'.repeat(2_001) }, 'comment'],
    ['a commit id that is too short to mean anything', { headSha: 'abc' }, 'headSha'],
    ['no commit id', { headSha: undefined }, 'headSha'],
  ])('%s is a 400', async (_name, input, field) => {
    const pull = await pullWith(BLOCKED);
    const res = await record(people.owner, pull, input as Partial<CreateApprovalInput>);
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual([
      expect.objectContaining({ path: field, message: expect.any(String) as string }),
    ]);
    expect(await countOf(pull)).toBe(0);
  });

  it('nobody without a session, and no API key whatever its scopes', async () => {
    const pull = await pullWith(READY);
    expect((await record(null, pull)).status).toBe(401);
    const key = await apiKeyClient(stage, [
      'pull_requests:read',
      'analytics:read',
      'jobs:sweep',
      'outcomes:write',
    ]);
    const res = await key.post(url(pull), { action: 'approve', headSha: pull.headSha });
    expect(res.status).toBe(403);
    expect(await countOf(pull)).toBe(0);
  });

  it('a pull request of another organisation is a 404, like one that does not exist', async () => {
    const pull = await pullWith(READY);
    const other = await createStage({ fullName: 'other/customer-api' });
    const foreign = await record(other.owner, pull);
    const missing = await record(other.owner, { ...pull, _id: new Types.ObjectId() });
    expect([foreign.status, missing.status]).toEqual([404, 404]);
    expect(foreign.body.error.message).toBe(missing.body.error.message);
    const malformed = await client(people.owner).post('/api/v1/pull-requests/184/approvals', {
      action: 'approve',
      headSha: pull.headSha,
    });
    expect(malformed.status).toBe(404);
    expect(await countOf(pull)).toBe(0);
  });
});

describe('what the state of the pull request does not allow', () => {
  it.each(['closed', 'merged'] as const)('nothing, once it is %s', async (githubState) => {
    const pull = await pullWith(READY);
    await PullRequest.updateOne({ _id: pull._id }, { $set: { githubState } });
    const res = await record(people.reviewer, pull, { action: 'block' });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe(
      `Pull request #${pull.number} is ${githubState}. Only open pull requests can change.`,
    );
  });

  it('a decision about a commit that is no longer the head', async () => {
    const pull = await pullWith(READY);
    const headSha = sha('a newer commit');
    await PullRequest.updateOne({ _id: pull._id }, { $set: { headSha } });
    const res = await record(people.reviewer, pull);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain(headSha.slice(0, 7));
    expect(res.body.error.details).toEqual({ headSha });
    expect(await countOf(pull)).toBe(0);
  });

  it('a commit id that is only the beginning of the head', async () => {
    const pull = await pullWith(READY);
    const res = await record(people.reviewer, pull, { headSha: pull.headSha.slice(0, 12) });
    expect(res.status).toBe(409);
  });

  it.each(['analysing', 'validating', 'assessing'] as const)(
    'a decision while the pipeline is %s, not even a block',
    async (pipelineState) => {
      const pull = await pullWith(READY);
      await PullRequest.updateOne({ _id: pull._id }, { $set: { pipelineState } });
      for (const action of ['approve', 'block'] as const) {
        const res = await record(people.reviewer, pull, { action });
        expect(res.status).toBe(409);
        expect(res.body.error.message).toBe(
          'A validation run is already in progress. Wait for it to finish.',
        );
      }
    },
  );

  it('a decision while the analysis is waiting in the queue', async () => {
    const pull = await pullWith(null);
    await Job.create({
      type: 'pr.analyse',
      payload: { pullRequestId: String(pull._id), headSha: pull.headSha },
      runAt: new Date(),
    });
    expect((await record(people.owner, pull, { action: 'override_approve' })).status).toBe(409);
    await Job.updateMany({ type: 'pr.analyse' }, { $set: { status: 'dead' } });
    expect((await record(people.owner, pull, { action: 'override_approve' })).status).toBe(201);
  });

  it('a plain approval after the analysis has failed, while an override is possible', async () => {
    const pull = await pullWith(null);
    await PullRequest.updateOne(
      { _id: pull._id },
      { $set: { pipelineState: 'failed', pipelineError: 'GitHub did not answer' } },
    );
    expect((await record(people.reviewer, pull)).status).toBe(409);
    expect((await record(people.admin, pull, { action: 'override_approve' })).status).toBe(201);
  });

  it('an override of problems that nobody can see any more', async () => {
    const pull = await pullWith(BLOCKED);
    await RiskAssessment.deleteMany({ pullRequestId: pull._id });
    const res = await record(people.admin, pull, { action: 'override_approve' });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/no longer stored\. Run the analysis again/);
    expect(await countOf(pull)).toBe(0);
  });
});

describe('what an approval leaves behind', () => {
  it('answers with the approval and nothing else', async () => {
    const pull = await pullWith(READY);
    const res = await record(people.reviewer, pull, { comment: '  Looks right.  ' });
    expect(res.status).toBe(201);
    const [stored] = await Approval.find({ pullRequestId: pull._id }).lean();
    expect(res.body).toEqual({
      id: String(stored!._id),
      pullRequestId: String(pull._id),
      headSha: pull.headSha,
      action: 'approve',
      comment: 'Looks right.',
      user: { id: String(people.reviewer.userId), name: 'reviewer one' },
      role: 'reviewer',
      decisionAtTime: 'READY',
      stale: false,
      createdAt: stored!.createdAt.toISOString(),
    });
    expect(stored!.organizationId).toEqual(stage.owner.organizationId);
  });

  it('keeps the known problems with an override and with nothing else', async () => {
    const pull = await pullWith(BLOCKED);
    await record(people.reviewer, pull, { action: 'block' });
    await record(people.reviewer, pull, { action: 'request_changes' });
    await record(people.admin, pull, { action: 'override_approve' });
    const stored = await Approval.find({ pullRequestId: pull._id }).sort({ _id: 1 }).lean();
    expect(stored.map((a) => [a.action, a.acceptedProblems])).toEqual([
      ['block', []],
      ['request_changes', []],
      ['override_approve', [CONTRACT]],
    ]);
  });

  it('writes who did it into the audit log, and the comment only when there is one', async () => {
    const pull = await pullWith(READY);
    await record(people.reviewer, pull, { comment: '' });
    await record(people.admin, pull, {
      action: 'request_changes',
      comment: 'Check the mobile app',
    });
    const entries = await AuditLog.find({ 'target.id': String(pull._id) })
      .sort({ seq: 1 })
      .lean();
    const common = { repository: 'acme/customer-api', number: pull.number, headSha: pull.headSha };
    expect(
      entries.map(({ action, actor, target, metadata }) => ({ action, actor, target, metadata })),
    ).toEqual([
      {
        action: 'approval.recorded',
        actor: { type: 'user', id: String(people.reviewer.userId), name: 'reviewer one' },
        target: { type: 'pull_request', id: String(pull._id) },
        metadata: { ...common, action: 'approve', decision: 'READY', role: 'reviewer' },
      },
      {
        action: 'approval.recorded',
        actor: { type: 'user', id: String(people.admin.userId), name: 'admin one' },
        target: { type: 'pull_request', id: String(pull._id) },
        metadata: {
          ...common,
          action: 'request_changes',
          decision: 'READY',
          role: 'admin',
          comment: 'Check the mobile app',
        },
      },
    ]);
  });

  it('tells the automations that subscribed, with the state after the action', async () => {
    const hook = await OutboundWebhook.create({
      organizationId: stage.owner.organizationId,
      name: 'Release channel',
      url: 'https://hooks.example.com/release',
      events: ['approval.recorded'],
      secretEnc: 'not used here',
      createdBy: stage.owner.userId,
    });
    const pull = await pullWith(READY);
    await record(people.reviewer, pull);
    await record(people.admin, pull, { action: 'block' });

    const jobs = await Job.find({ type: 'outbound.deliver' }).sort({ createdAt: 1, _id: 1 }).lean();
    const events = jobs.map((job) => {
      expect(job.payload.webhookId).toBe(String(hook._id));
      return job.payload.event as Record<string, unknown>;
    });
    const data = {
      pullRequestId: String(pull._id),
      repository: 'acme/customer-api',
      number: pull.number,
      title: pull.title,
      headSha: pull.headSha,
      decision: 'READY',
      url: `http://localhost:5173/app/pull-requests/${String(pull._id)}`,
    };
    expect(events).toEqual([
      expect.objectContaining({
        type: 'approval.recorded',
        organizationId: String(stage.owner.organizationId),
        projectId: String(stage.projectId),
        data: {
          ...data,
          action: 'approve',
          role: 'reviewer',
          by: 'reviewer one',
          approvedForRelease: true,
        },
      }),
      expect.objectContaining({
        data: {
          ...data,
          action: 'block',
          role: 'admin',
          by: 'admin one',
          approvedForRelease: false,
        },
      }),
    ]);
    await OutboundWebhook.deleteMany({});
  });

  it('has the status on GitHub written again, once per approval', async () => {
    const pull = await pullWith(READY);
    const published = () =>
      Job.find({ type: 'github.publish', 'payload.pullRequestId': String(pull._id) }).lean();
    await record(people.reviewer, pull);
    // The first job can be running already and would then not see the second approval.
    await record(people.admin, pull, { action: 'block' });
    const jobs = await published();
    expect(jobs.map((job) => [job.payload, job.organizationId])).toEqual([
      [{ pullRequestId: String(pull._id), headSha: pull.headSha }, stage.owner.organizationId],
      [{ pullRequestId: String(pull._id), headSha: pull.headSha }, stage.owner.organizationId],
    ]);
    expect(new Set(jobs.map((job) => job.dedupeKey)).size).toBe(2);
  });

  it('publishes nothing for a local repository', async () => {
    const local = await createStage({ provider: 'local', fullName: 'local/customer-api' });
    const pull = await pullWith(READY, local);
    const res = await record(local.owner, pull);
    expect(res.status).toBe(201);
    expect(await Job.countDocuments({ 'payload.pullRequestId': String(pull._id) })).toBe(0);
  });

  it('moves the pull request to the top of the list', async () => {
    const pull = await pullWith(READY);
    await PullRequest.updateOne(
      { _id: pull._id },
      { $set: { updatedAt: new Date('2026-12-02T00:00:00Z') } },
      { timestamps: false },
    );
    const before = Date.now();
    await record(people.reviewer, pull);
    expect((await reload(pull)).updatedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('keeps both of two people who decide at the same moment', async () => {
    const pull = await pullWith(READY);
    const [approved, blocked] = await Promise.all([
      record(people.reviewer, pull),
      record(people.admin, pull, { action: 'block' }),
    ]);
    expect([approved.status, blocked.status]).toEqual([201, 201]);
    const report = await client(people.viewer).get(`/api/v1/pull-requests/${String(pull._id)}`);
    expect(report.body.approvalState).toMatchObject({
      validApprovals: 1,
      approvedForRelease: false,
      blockedBy: { user: { name: 'admin one' } },
    });
  });
});
