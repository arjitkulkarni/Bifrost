import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OUTBOUND_EVENT_TYPES, type OutboundEventEnvelope } from '@bifrost/shared';
import { setConfigForTests } from '../src/config/env';
import {
  AuditLog,
  EvidenceRecord,
  GraphNode,
  OutboundWebhook,
  PullRequest,
  Release,
  ValidationRun,
} from '../src/db/models';
import { encryptSecret } from '../src/lib/crypto';
import * as audit from '../src/modules/audit/service';
import { passingResults } from './fakes';
import { loadAllJobHandlers, resetDatabase, runJobsUntilIdle } from './helpers';
import { fakes, resetFakes } from './setup';
import {
  REPOSITORY,
  T,
  connect,
  deliver,
  pullRequestOf,
  pullRequestPayload,
  repositoryPayload,
  sha,
  type Connected,
  type PullInput,
} from './webhooks.helpers';

/**
 * From GitHub's request to what people see and receivers get, with the real pipeline in between.
 * The other webhook tests replace the pipeline and look at what it is asked for.
 */

const SERVER_SECRET = 'secret-of-the-server';
const RECEIVER = 'https://hooks.example.com/all';
const PREVIEW = 'https://customer-api-git-topic-acme.vercel.app';
const files = (source: string) => ({
  'bifrost.config.json': JSON.stringify({
    version: 1,
    components: [
      { id: 'api', name: 'Customer API', kind: 'backend', criticality: 'high', paths: ['src/**'] },
    ],
    checks: { typecheck: { command: 'npm run typecheck' }, test: { command: 'npm test' } },
    preview: { provider: 'vercel', routes: [{ path: '/health' }] },
  }),
  'package.json': '{"name":"customer-api","scripts":{"typecheck":"tsc --noEmit","test":"vitest"}}',
  'tsconfig.json': '{"compilerOptions":{"strict":true}}',
  'src/points.ts': source,
});

let acme: Connected;

beforeAll(loadAllJobHandlers);
beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  setConfigForTests({ GITHUB_TOKEN: 'not-a-real-token', GITHUB_WEBHOOK_SECRET: SERVER_SECRET });
  fakes.githubSource
    .addCommit(REPOSITORY.fullName, sha('b'), files('export const loyaltyPoints = 1;\n'), ['main'])
    .addCommit(REPOSITORY.fullName, sha('a'), files('export const points = 1;\n'))
    .addCommit(REPOSITORY.fullName, sha('c'), files('export const points = 2;\n'));
  fakes.githubRunner.resultFactory = passingResults;
  fakes.fetchRoutes = [
    { prefix: RECEIVER, status: 200, body: 'ok' },
    { prefix: PREVIEW, status: 200, body: { status: 'ok' } },
  ];
  acme = await connect();
});
afterEach(() => {
  vi.restoreAllMocks();
  setConfigForTests({ GITHUB_TOKEN: undefined, GITHUB_WEBHOOK_SECRET: undefined });
});

const auditOf = (action: string) => AuditLog.find({ action }).sort({ seq: 1 }).lean();

it('takes a pull request from its opening to the release', async () => {
  await OutboundWebhook.create({
    organizationId: acme.session.organizationId,
    name: 'Everything',
    url: RECEIVER,
    events: [...OUTBOUND_EVENT_TYPES],
    secretEnc: encryptSecret('whsec_all'),
    createdBy: acme.session.userId,
  });
  const send = async (event: string, payload: object) => {
    const res = await deliver({ event, payload });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ status: 'processed', reason: null });
    await runJobsUntilIdle();
    return (await pullRequestOf(acme))!;
  };
  const told = () =>
    fakes.fetchCalls
      .filter(({ url }) => url === RECEIVER)
      .map(({ init }) => JSON.parse(String(init!.body)) as OutboundEventEnvelope);

  // The commit is read, and the checks are handed to the workflow.
  const opened = await send('pull_request', pullRequestPayload('opened'));
  expect(opened).toMatchObject({ pipelineState: 'validating', headSha: sha('a') });
  const [dispatched] = fakes.githubRunner.dispatched;
  expect(dispatched).toMatchObject({ headSha: sha('a'), workflowFile: 'bifrost-validate.yml' });
  expect(told()).toEqual([]);

  // GitHub says that the workflow has ended, long before anybody would have asked.
  const ended = await send('workflow_run', {
    action: 'completed',
    workflow_run: {
      id: 30433642,
      name: 'Bifröst validation',
      path: '.github/workflows/bifrost-validate.yml',
      event: 'workflow_dispatch',
      head_branch: 'main',
      head_sha: sha('b'),
      display_title: `Bifröst validation ${dispatched!.correlationId}`,
      status: 'completed',
      conclusion: 'success',
      html_url: 'https://github.com/acme/customer-api/actions/runs/30433642',
    },
    repository: repositoryPayload(),
  });
  expect(ended).toMatchObject({ pipelineState: 'reported', latest: { headSha: sha('a') } });
  expect(await ValidationRun.findOne().lean()).toMatchObject({ status: 'completed' });
  const decided = told().filter(({ type }) => type === 'readiness.decided');
  expect(decided).toHaveLength(1);

  // The preview deployment answers the check that was still waiting for it.
  const preview = () => EvidenceRecord.findOne({ executor: 'preview' }).lean();
  expect(await preview()).toMatchObject({ status: 'not_run' });
  const deployment = {
    id: 145988746,
    sha: sha('a'),
    environment: 'Preview',
    creator: { login: 'vercel[bot]' },
  };
  for (const status of [
    { id: 2, state: 'success', environment_url: PREVIEW },
    // Reports overtake each other. This one is older.
    { id: 1, state: 'in_progress' },
  ]) {
    await send('deployment_status', {
      action: 'created',
      deployment_status: status,
      deployment,
      repository: repositoryPayload(),
    });
    expect(await preview()).toMatchObject({ status: 'passed' });
  }
  expect(fakes.fetchCalls.some(({ url }) => url === `${PREVIEW}/health`)).toBe(true);

  const merged = await send(
    'pull_request',
    pullRequestPayload('closed', { at: T(9), merged: true, mergeSha: sha('f') }),
  );
  expect(merged).toMatchObject({ githubState: 'merged', mergeSha: sha('f') });
  const release = (await Release.findOne().lean())!;
  expect(release).toMatchObject({ prNumber: 12, mergeSha: sha('f') });
  expect(release.decisionAtMerge).toBe(merged.latest.decision);
  expect(told().at(-1)).toMatchObject({
    type: 'release.created',
    projectId: acme.projectId,
    data: { releaseId: String(release._id), number: 12 },
  });
  const [closed] = await auditOf('pull_request.closed');
  expect(closed!.actor).toEqual({ type: 'webhook', id: null, name: 'github' });
});

it('finishes a merge that failed halfway when GitHub delivers it again', async () => {
  const event = 'pull_request';
  await deliver({ event, payload: pullRequestPayload('opened') });
  await runJobsUntilIdle();
  const payload = pullRequestPayload('closed', { at: T(9), merged: true, mergeSha: sha('f') });
  const merge = () => deliver({ event, payload, deliveryId: 'the-merge' });

  vi.spyOn(Release, 'create').mockRejectedValueOnce(new Error('no connection'));
  expect((await merge()).status).toBe(500);
  expect(await pullRequestOf(acme)).toMatchObject({ githubState: 'merged' });
  expect(await Release.countDocuments()).toBe(0);

  expect((await merge()).body.status).toBe('processed');
  expect((await merge()).body.status).toBe('duplicate');
  expect(await Release.find().lean()).toEqual([
    expect.objectContaining({ prNumber: 12, mergeSha: sha('f') }),
  ]);
  expect(await auditOf('pull_request.closed')).toHaveLength(1);
  expect(await auditOf('release.created')).toHaveLength(1);
});

it('builds the dependency graph again after a push to the default branch', async () => {
  vi.spyOn(fakes.github, 'getRepository').mockResolvedValue({
    id: REPOSITORY.id,
    fullName: REPOSITORY.fullName,
    defaultBranch: 'main',
    htmlUrl: `https://github.com/${REPOSITORY.fullName}`,
    private: true,
    canAdmin: true,
  });
  const push = (ref: string) =>
    deliver({ event: 'push', payload: { ref, deleted: false, repository: repositoryPayload() } });
  const component = { projectId: acme.projectId, label: 'Customer API' };

  expect((await push('refs/heads/topic')).body.status).toBe('ignored');
  await runJobsUntilIdle();
  expect(await GraphNode.exists(component)).toBeNull();

  expect((await push('refs/heads/main')).body.status).toBe('processed');
  await runJobsUntilIdle();
  expect(await GraphNode.exists(component)).not.toBeNull();
});

describe('at the same moment', () => {
  // The time between a change and its audit entry is when a second request could get in the way.
  beforeEach(() => {
    const { recordAudit } = audit;
    vi.spyOn(audit, 'recordAudit').mockImplementation(async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return recordAudit(input);
    });
  });

  it('the same event through two webhooks counts once', async () => {
    // One of the repository and one of the whole GitHub organisation, both with the secret of the
    // server. GitHub names the event and not the request, so both have the same delivery id.
    const { repositoryId } = await connect({ secret: null, hookId: null });
    const twice = async (action: string, input: PullInput = {}) => {
      const event = 'pull_request';
      const payload = pullRequestPayload(action, input);
      const answers = await Promise.all(
        [1001, 1002].map((hookId) =>
          deliver({ event, payload, hookId, secret: SERVER_SECRET, deliveryId: action }),
        ),
      );
      expect(answers.map((res) => res.body.status).sort()).toEqual(['duplicate', 'processed']);
    };
    await twice('opened');
    await twice('synchronize', { headSha: sha('c'), at: T(1) });
    await twice('closed', { headSha: sha('c'), at: T(2), merged: true });
    expect(await PullRequest.countDocuments({ repositoryId })).toBe(1);
    for (const action of ['pull_request.synchronized', 'pull_request.closed', 'release.created']) {
      expect(await auditOf(action), action).toHaveLength(1);
    }
    expect(await auditOf('validation.started')).toHaveLength(2);
    expect(await Release.countDocuments()).toBe(1);
  });

  it('two events about the same new commit record and analyse it once', async () => {
    const send = async (action: string, input: PullInput) => {
      const payload = pullRequestPayload(action, input);
      expect((await deliver({ event: 'pull_request', payload })).status).toBe(202);
    };
    for (let number = 1; number <= 5; number++) {
      await send('opened', { number });
      const push = { number, headSha: sha('c'), at: T(1), title: 'Bump the points library' };
      // Either of them can be the first to bring the commit.
      const actions = number % 2 ? ['edited', 'synchronize'] : ['synchronize', 'edited'];
      await Promise.all(actions.map((action) => send(action, push)));
    }
    expect(await auditOf('pull_request.synchronized')).toHaveLength(5);
    expect(await auditOf('validation.started')).toHaveLength(10);
  });
});
