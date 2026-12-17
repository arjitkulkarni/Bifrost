import { expect } from 'vitest';
import type { ApprovalAction, Decision } from '@bifrost/shared';
import { EvidenceRecord, type IPullRequest } from '../src/db/models';
import { loadApprovalState } from '../src/modules/pullRequests/approvalState';
import { upsertPullRequest } from '../src/modules/pullRequests/upsert';
import { client, resetDatabase, type TestSession } from './helpers';
import {
  createPull,
  createStage,
  join,
  reload,
  setPolicy,
  sha,
  storeAssessment,
  storeRun,
  type Check,
  type Stage,
  type StoredRun,
} from './pullRequests.fixtures';

/**
 * Tells what happens to one pull request as a short story. People act through the API and decisions
 * come from the engine, so a story fails when recording, storing or reading gets a rule wrong.
 */

export let stage: Stage;
export let people: Record<'ada' | 'olga' | 'rea' | 'sam', TestSession>;
let pullNumber = 0;

/** For `beforeAll`: one organisation with the people of the stories. */
export async function setTheStage(): Promise<void> {
  await resetDatabase();
  pullNumber = 0;
  stage = await createStage();
  people = {
    ada: await join(stage, 'admin', 'ada'),
    olga: await join(stage, 'owner', 'olga'),
    rea: await join(stage, 'reviewer', 'rea'),
    sam: await join(stage, 'reviewer', 'sam'),
  };
}

export type Person = keyof typeof people;

export class Story {
  private last: StoredRun | null = null;
  private commits = 1;

  private constructor(public pull: IPullRequest) {}

  static async begin(): Promise<Story> {
    await setPolicy(stage.projectId, {});
    return new Story(await createPull(stage, { number: ++pullNumber }));
  }

  /** The first run of a commit, or a rerun. */
  async run(checks: readonly Check[]): Promise<void> {
    this.last = await storeRun(this.pull, checks);
    this.pull = await reload(this.pull);
  }

  async needs(ready: number, withWarnings = ready): Promise<void> {
    await setPolicy(stage.projectId, {
      approvalsRequired: { READY: ready, READY_WITH_WARNINGS: withWarnings },
    });
  }

  /** The same run is assessed again, because a result came in late or the policy changed. */
  async assessAgain(change?: { key: string; status: Check['status'] }): Promise<void> {
    const { run } = this.last!;
    if (change) {
      await EvidenceRecord.updateOne(
        { validationRunId: run._id, key: change.key },
        { $set: { status: change.status } },
      );
    }
    await storeAssessment(this.pull, run);
    this.pull = await reload(this.pull);
  }

  async push(): Promise<void> {
    const { pullRequest, headChanged } = await upsertPullRequest({
      ...this.pull,
      repository: stage.repository,
      headSha: sha(`pull-${this.pull.number}-commit-${++this.commits}`),
      eventAt: new Date(this.pull.lastEventAt.getTime() + 60_000),
    });
    expect(headChanged).toBe(true);
    this.pull = pullRequest;
  }

  async does(who: Person, action: ApprovalAction): Promise<void> {
    const res = await client(people[who]).post(
      `/api/v1/pull-requests/${String(this.pull._id)}/approvals`,
      {
        action,
        comment: action === 'approve' ? '' : 'For a good reason',
        headSha: this.pull.headSha,
      },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
}

/**
 * What the release record and the commit status on GitHub are told. The report works it out from
 * what it has read anyway, to save queries, so this also checks that both say the same.
 */
export async function approvalsOf(pull: IPullRequest) {
  const { olga } = people;
  const view = await loadApprovalState(pull, { userId: String(olga.userId), role: 'owner' });
  const res = await client(olga).get(`/api/v1/pull-requests/${String(pull._id)}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.approvalState).toEqual(view.state);
  expect(res.body.approvals).toEqual(view.approvals);
  return view;
}

export interface Outcome {
  decision: Decision | null;
  /** One, unless the story says otherwise. */
  required?: number;
  valid: number;
  approved: boolean;
  heldBy?: Person;
  overriddenBy?: Person;
}

export type Step = (story: Story) => Promise<void>;
export type Tale = [name: string, steps: Step[], outcome: Outcome];

export const run =
  (checks: readonly Check[]): Step =>
  (s) =>
    s.run(checks);
export const does =
  (who: Person, action: ApprovalAction): Step =>
  (s) =>
    s.does(who, action);
export const needs =
  (ready: number, withWarnings?: number): Step =>
  (s) =>
    s.needs(ready, withWarnings);
export const push: Step = (s) => s.push();
