import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { setConfigForTests } from '../src/config/env';
import { Job, PullRequest } from '../src/db/models';
import { unprocessable, upstreamError } from '../src/lib/errors';
import {
  BLOCKED,
  apiKeyClient,
  createPull,
  join,
  reload,
  sha,
  storeRun,
} from './pullRequests.fixtures';
import {
  BASE,
  HEAD,
  NEXT,
  analyse,
  auditOf,
  fakes,
  finishAnalysis,
  github,
  local,
  localDev,
  onlyPull,
  setTheStage,
  startOver,
} from './pullRequests.analyse.helpers';

const pipeline = vi.hoisted(() => ({ requestAnalysis: vi.fn(), handlePullRequestClosed: vi.fn() }));
vi.mock('../src/modules/pipeline/service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/pipeline/service')>()),
  ...pipeline,
}));

beforeAll(setTheStage);
beforeEach(() => startOver(pipeline));

describe('POST /pull-requests/analyse for GitHub', () => {
  const onGithub = (overrides = {}) =>
    fakes.github.addPullRequest('acme/customer-api', {
      number: 184,
      headSha: HEAD,
      title: 'Rename name to fullName',
      body: 'Part of the profile clean-up.',
      author: 'ada',
      baseSha: BASE,
      headBranch: 'rename-field',
      createdAt: '2026-12-01T09:00:00Z',
      updatedAt: '2026-12-01T09:00:00Z',
      ...overrides,
    });

  it('reads everything but the number from GitHub and hands it to the pipeline', async () => {
    onGithub({ fromFork: true });
    const res = await analyse({ number: 184 });
    expect(res.status).toBe(202);
    const pull = await onlyPull();
    expect(res.body).toEqual({
      id: String(pull._id),
      projectId: String(github.projectId),
      repositoryId: String(github.repository._id),
      repoFullName: 'acme/customer-api',
      number: 184,
      title: 'Rename name to fullName',
      author: 'ada',
      htmlUrl: 'https://github.com/acme/customer-api/pull/184',
      baseBranch: 'main',
      headBranch: 'rename-field',
      headSha: HEAD,
      githubState: 'open',
      pipelineState: 'received',
      decision: null,
      riskScore: null,
      riskBand: null,
      impactCoveragePercent: null,
      affectedComponents: 0,
      openedAt: '2026-12-01T09:00:00.000Z',
      updatedAt: pull.updatedAt.toISOString(),
      pipelineError: null,
    });
    expect(pull).toMatchObject({ baseSha: BASE, fromFork: true });
    expect(fakes.github.calls).toEqual([
      { method: 'getPullRequest', args: ['acme', 'customer-api', 184] },
    ]);
    expect(pipeline.requestAnalysis.mock.calls).toEqual([
      [{ pullRequestId: String(pull._id), headSha: HEAD, trigger: 'manual' }],
    ]);
    expect(await auditOf(pull)).toEqual([
      {
        action: 'analysis.requested',
        by: 'dev',
        type: 'user',
        metadata: {
          repository: 'acme/customer-api',
          number: 184,
          headSha: HEAD,
          trigger: 'manual',
        },
      },
    ]);
  });

  it('refuses a second analysis of the same commit until the first one is done', async () => {
    onGithub();
    expect((await analyse({ number: 184 })).status).toBe(202);
    const impatient = await analyse({ number: 184 });
    expect(impatient.status).toBe(409);
    expect(impatient.body.error.message).toBe(
      `${HEAD.slice(0, 7)} is being analysed at the moment. Wait for the result before you start again.`,
    );
    const done = await finishAnalysis(await onlyPull());
    expect((await analyse({ number: 184 })).status).toBe(202);
    // The old result stays visible until there is a new one.
    expect((await onlyPull()).latest).toEqual(done.latest);
    expect(pipeline.requestAnalysis).toHaveBeenCalledTimes(2);
  });

  it('starts one analysis when two people ask at the same moment', async () => {
    onGithub();
    const answers = await Promise.all([analyse({ number: 184 }), analyse({ number: 184 })]);
    await onlyPull();
    expect(answers.map((res) => res.status).sort()[0]).toBe(202);
    expect(await Job.countDocuments({ type: 'pr.analyse' })).toBe(1);
  });

  it('notices a push that no webhook has reported', async () => {
    const pull = await createPull(github, { baseSha: BASE });
    await storeRun(pull, BLOCKED);
    onGithub({ headSha: NEXT, updatedAt: '2026-12-01T11:00:00Z' });
    const res = await analyse({ number: 184 });
    expect(res.body).toMatchObject({ headSha: NEXT, decision: null, pipelineState: 'received' });
    // Nobody here pushed the commit, so it is not attributed to the person who looked.
    expect((await auditOf(pull)).map((e) => [e.action, e.type, e.metadata.headSha])).toEqual([
      ['pull_request.synchronized', 'system', NEXT],
      ['analysis.requested', 'user', NEXT],
    ]);
  });

  it('analyses the newer commit when a push overtakes the reading', async () => {
    await createPull(github, { headSha: NEXT, lastEventAt: new Date('2026-12-01T12:00:00Z') });
    onGithub({ updatedAt: '2026-12-01T11:00:00Z' });
    const res = await analyse({ number: 184 });
    expect(res.body.headSha).toBe(NEXT);
    expect(pipeline.requestAnalysis.mock.calls[0]![0]).toMatchObject({ headSha: NEXT });
  });

  it('does not wait for the analysis of an earlier commit', async () => {
    onGithub();
    expect((await analyse({ number: 184 })).status).toBe(202);
    // Its job is still in the queue when the next commit turns up.
    onGithub({ headSha: NEXT, updatedAt: '2026-12-01T11:00:00Z' });
    const res = await analyse({ number: 184 });
    expect([res.status, res.body.headSha]).toEqual([202, NEXT]);
    expect(pipeline.requestAnalysis.mock.calls.map(([asked]) => asked.headSha)).toEqual([
      HEAD,
      NEXT,
    ]);
  });

  it.each(['closed', 'merged'] as const)(
    'leaves one alone that is %s by the time GitHub has answered',
    async (githubState) => {
      const end = new Date('2026-12-01T10:00:00Z');
      const pull = await createPull(github, { githubState, closedAt: end, lastEventAt: end });
      // What GitHub said a moment ago, when the pull request was still open.
      onGithub({ headSha: NEXT, updatedAt: '2026-12-01T09:59:00Z' });
      const res = await analyse({ number: 184 });
      expect(res.status).toBe(409);
      expect(res.body.error.message).toBe(
        `Pull request #184 is ${githubState}. Only open pull requests can change.`,
      );
      expect(await reload(pull)).toEqual(pull);
      expect(await auditOf(pull)).toEqual([]);
      expect(pipeline.requestAnalysis).not.toHaveBeenCalled();
    },
  );

  it('says where to connect GitHub when there is no access', async () => {
    onGithub();
    setConfigForTests({ GITHUB_TOKEN: undefined });
    const res = await analyse({ number: 184 });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe(
      'There is no access to GitHub, so acme/customer-api cannot be read. Connect GitHub under Settings, Integrations.',
    );
    expect(fakes.github.calls).toEqual([]);
  });

  it('does not invent a pull request that GitHub does not have', async () => {
    const res = await analyse({ number: 404 });
    expect(res.status).toBe(404);
    expect(res.body.error.message).toMatch(
      /^GitHub has no pull request #404 in acme\/customer-api/,
    );
    expect(await PullRequest.countDocuments()).toBe(0);
  });

  it.each(['closed', 'merged'] as const)('refuses one that is %s', async (state) => {
    onGithub({ state, closedAt: '2026-12-01T10:00:00Z' });
    const res = await analyse({ number: 184 });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain(`#184 is ${state} on GitHub`);
    expect(await PullRequest.countDocuments()).toBe(0);
    expect(pipeline.handlePullRequestClosed).not.toHaveBeenCalled();
  });

  it('repairs the row when the webhook about the end never arrived', async () => {
    const pull = await createPull(github);
    onGithub({
      state: 'merged',
      headSha: NEXT,
      updatedAt: '2026-12-01T10:00:05Z',
      closedAt: '2026-12-01T10:00:00Z',
      mergedAt: '2026-12-01T10:00:00Z',
      mergeSha: sha('merge'),
    });
    expect((await analyse({ number: 184 })).status).toBe(409);
    expect(pipeline.handlePullRequestClosed.mock.calls).toEqual([
      [
        {
          pullRequestId: String(pull._id),
          merged: true,
          mergeSha: sha('merge'),
          closedAt: new Date('2026-12-01T10:00:00Z'),
          actor: { type: 'system', id: null, name: null },
        },
      ],
    ]);
    // The last push was missed as well, and the decision of the older commit must not be merged.
    expect(await reload(pull)).toMatchObject({ headSha: NEXT, githubState: 'merged' });
    expect(pipeline.requestAnalysis).not.toHaveBeenCalled();
  });

  it('passes on what the provider says, and hides what nobody should read', async () => {
    fakes.github.errors.getPullRequest = upstreamError('github', 'get pull request failed (503)');
    const known = await analyse({ number: 184 });
    expect([known.status, known.body.error.message]).toEqual([
      502,
      'github: get pull request failed (503)',
    ]);
    const token = `ghp_${'a1B2'.repeat(9)}`;
    fakes.github.errors.getPullRequest = new Error(`socket closed, token ${token}`);
    const unknown = await analyse({ number: 184 });
    expect(unknown.status).toBe(502);
    expect(unknown.body.error.message).toBe('GitHub: socket closed, token [REDACTED]');
    // Not everything that is thrown is an Error.
    fakes.github.errors.getPullRequest = 'hung up' as unknown as Error;
    expect((await analyse({ number: 184 })).body.error.message).toBe('GitHub: hung up');
    expect(pipeline.requestAnalysis).not.toHaveBeenCalled();
  });

  it('needs the number, because the result is published there', async () => {
    const res = await analyse({ headRef: 'rename-field', title: 'Rename' });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/is on GitHub, so give the number of the pull request/);
  });
});

describe('POST /pull-requests/analyse for a local repository', () => {
  const branch = { headRef: 'rename-field', title: 'Rename name to fullName' };

  it('makes a pull request out of a branch', async () => {
    const res = await analyse({ ...branch, body: 'Clean-up.' }, localDev);
    expect(res.status).toBe(202);
    const pull = await onlyPull();
    expect(res.body).toMatchObject({
      id: String(pull._id),
      number: 1,
      author: 'lou',
      htmlUrl: null,
      baseBranch: 'main',
      headBranch: 'rename-field',
      headSha: HEAD,
    });
    expect(pull).toMatchObject({ baseSha: BASE, body: 'Clean-up.', fromFork: false });
    expect(pipeline.requestAnalysis.mock.calls).toEqual([
      [{ pullRequestId: String(pull._id), headSha: HEAD, trigger: 'manual' }],
    ]);
    // Its first commit is not a push.
    expect((await auditOf(pull)).map((e) => e.action)).toEqual(['analysis.requested']);
  });

  it('compares with another branch when one is given', async () => {
    fakes.localSource.addCommit('local/customer-api', sha('release'), {}, ['release']);
    const res = await analyse({ ...branch, baseRef: 'release' }, localDev);
    expect(res.body.baseBranch).toBe('release');
    expect((await onlyPull()).baseSha).toBe(sha('release'));
  });

  it('takes a new commit of the same branch for the same pull request', async () => {
    await analyse({ ...branch, body: 'Clean-up.' }, localDev);
    const before = await finishAnalysis(await onlyPull());
    fakes.localSource.addCommit('local/customer-api', NEXT, {}, ['rename-field']);
    // Whoever looks at the branch next has not written it.
    const colleague = await join(local, 'developer', 'kim');
    const repositoryId = String(local.repository._id);
    const res = await analyse({ ...branch, repositoryId, title: 'Keep name as well' }, colleague);
    expect(res.status).toBe(202);
    expect(await onlyPull()).toMatchObject({
      _id: before._id,
      number: 1,
      headSha: NEXT,
      title: 'Keep name as well',
      body: 'Clean-up.',
      author: 'lou',
      latest: { decision: null },
    });
  });

  it('is refused while the same commit is still being worked on', async () => {
    await analyse(branch, localDev);
    expect((await analyse(branch, localDev)).status).toBe(409);
    await finishAnalysis(await onlyPull());
    expect((await analyse(branch, localDev)).status).toBe(202);
  });

  it('has nothing to compare when the base contains the branch', async () => {
    fakes.localSource.setMergeBase('local/customer-api', BASE, HEAD, HEAD);
    const res = await analyse(branch, localDev);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(
      /"main" already contains every commit of "rename-field"/,
    );
    expect(await PullRequest.countDocuments()).toBe(0);
  });

  it('passes on why the repository cannot be read', async () => {
    const reason = 'local/customer-api has no branch, tag or commit "nowhere"';
    fakes.localSource.unavailable.set('local/customer-api', unprocessable(reason));
    const res = await analyse({ ...branch, headRef: 'nowhere' }, localDev);
    expect([res.status, res.body.error.message]).toEqual([422, reason]);
    expect(await PullRequest.countDocuments()).toBe(0);
  });

  it.each([{ number: 1 }, { number: 1, title: 'Rename' }])('cannot use %j', async (input) => {
    const res = await analyse(input, localDev);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(
      /is a local repository and has no numbered pull requests/,
    );
  });
});

describe('who may start an analysis, and with what', () => {
  it.each<[name: string, input: object]>([
    ['neither a number nor a branch', {}],
    ['both of them', { number: 1, headRef: 'x', title: 'x' }],
    ['a branch without a title', { headRef: 'x' }],
    ['number 0', { number: 0 }],
    ['a number with a fraction', { number: 1.5 }],
    ['a number as text', { number: '184' }],
    ['a branch that looks like an option', { headRef: '--upload-pack=calc', title: 'x' }],
    ['a range instead of a branch', { headRef: 'main..other', title: 'x' }],
    ['a base that names a file', { headRef: 'x', title: 'x', baseRef: 'main:secrets.txt' }],
    ['a repository id that is none', { repositoryId: 'x', number: 1 }],
  ])('refuses %s', async (_name, input) => {
    expect((await analyse(input)).status).toBe(400);
    expect(pipeline.requestAnalysis).not.toHaveBeenCalled();
  });

  it('is for developers and up, and not for keys', async () => {
    fakes.github.addPullRequest('acme/customer-api', { number: 184, headSha: HEAD });
    expect((await analyse({ number: 184 }, null)).status).toBe(401);
    expect((await analyse({ number: 184 }, await join(github, 'viewer'))).status).toBe(403);
    const key = await apiKeyClient(github, ['pull_requests:read', 'jobs:sweep']);
    const body = { repositoryId: String(github.repository._id), number: 184 };
    expect((await key.post('/api/v1/pull-requests/analyse', body)).status).toBe(403);
    expect(fakes.github.calls).toEqual([]);
    expect((await analyse({ number: 184 }, await join(github, 'reviewer'))).status).toBe(202);
  });

  it('never reaches a repository of another organisation', async () => {
    const foreign = { repositoryId: String(local.repository._id) };
    const res = await analyse({ ...foreign, headRef: 'rename-field', title: 'x' });
    expect(res.status).toBe(404);
    const missing = await analyse({ repositoryId: String(new Types.ObjectId()), number: 1 });
    expect(missing.body.error.message).toBe(res.body.error.message);
  });
});
