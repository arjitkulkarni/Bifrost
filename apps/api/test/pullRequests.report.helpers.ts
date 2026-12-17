import { expect } from 'vitest';
import type { PullRequestReportDTO } from '@bifrost/shared';
import { AiAnalysis, PullRequest, type IPullRequest, type IRiskAssessment } from '../src/db/models';
import { client, resetDatabase, type TestSession } from './helpers';
import {
  createPull,
  createStage,
  join,
  reload,
  sha,
  storeRun,
  type Check,
  type RunOptions,
  type Stage,
  type StoredRun,
} from './pullRequests.fixtures';

/** Two repositories, the people who read reports, and pull requests to report about. */

export const at = (time: string) => new Date(`2026-12-01T${time}Z`);
export const API = 'component:acme/customer-api:api';
export const WEB = 'component:acme/customer-web:web';

export let stage: Stage;
export let web: Stage;
export let viewer: TestSession;
export let reviewer: TestSession;
let pullNumber = 1_000;

/** For `beforeAll`. */
export async function setTheStage(): Promise<void> {
  await resetDatabase();
  stage = await createStage();
  web = await createStage({ owner: stage.owner, fullName: 'acme/customer-web' });
  viewer = await join(stage, 'viewer', 'vera');
  reviewer = await join(stage, 'reviewer', 'rea');
}

export const reportPath = (pull: Pick<IPullRequest, '_id'>) =>
  `/api/v1/pull-requests/${String(pull._id)}`;

export async function reportOf(
  pull: Pick<IPullRequest, '_id'>,
  session: TestSession = stage.owner,
): Promise<PullRequestReportDTO> {
  const res = await client(session).get(reportPath(pull));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as PullRequestReportDTO;
}

export const pullWith = async (
  checks: readonly Check[] | null,
  opts: RunOptions = {},
): Promise<{ pull: IPullRequest; stored: StoredRun | null }> => {
  const pull = await createPull(stage, { number: ++pullNumber });
  const stored = checks ? await storeRun(pull, checks, opts) : null;
  return { pull: await reload(pull), stored };
};

export async function push(pull: IPullRequest, name: string): Promise<IPullRequest> {
  await PullRequest.updateOne(
    { _id: pull._id },
    { $set: { headSha: sha(name), pipelineState: 'received' } },
  );
  return reload(pull);
}

/** An explanation, stored the way the AI module stores it. */
export async function explain(
  pull: IPullRequest,
  { run }: StoredRun,
  assessment: IRiskAssessment,
): Promise<void> {
  const explanation = await AiAnalysis.create({
    organizationId: pull.organizationId,
    projectId: pull.projectId,
    pullRequestId: pull._id,
    validationRunId: run._id,
    assessmentId: assessment._id,
    headSha: run.headSha,
    inputHash: 'x',
    source: 'grok',
    model: 'grok-4',
    promptVersion: 'test@1',
    decisionAtGeneration: assessment.decision,
    headline: 'customer-web still reads user.name',
    summary: 'The profile page reads a field that this change removes.',
    overallSeverity: 'high',
    validation: { schemaValid: true, demotedFindings: 0, rejectedEvidenceIds: [], notes: [] },
  });
  await PullRequest.updateOne(
    { _id: pull._id },
    { $set: { 'latest.aiAnalysisId': explanation._id } },
  );
}
