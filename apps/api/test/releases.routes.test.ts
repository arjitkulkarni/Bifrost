import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import type { Paginated, ReleaseDTO } from '@bifrost/shared';
import {
  AuditLog,
  Deployment,
  Job,
  OutboundWebhook,
  Release,
  type IDeployment,
  type IRelease,
} from '../src/db/models';
import { client, resetDatabase, type TestSession } from './helpers';
import {
  apiKeyClient,
  countQueries,
  createStage,
  join,
  sha,
  type Stage,
} from './pullRequests.fixtures';
import { resetFakes } from './setup';

/** Merged pull requests and how they turned out. The pipeline creates them, people judge them. */

let stage: Stage;
let other: Stage;
let reviewer: TestSession;
let viewer: TestSession;

beforeAll(async () => {
  await resetDatabase();
  stage = await createStage();
  other = await createStage({ fullName: 'rival/customer-api' });
  reviewer = await join(stage, 'reviewer', 'rea');
  viewer = await join(stage, 'viewer', 'vera');
});

const createRelease = async (
  { repository }: Stage,
  overrides: Partial<IRelease> = {},
): Promise<IRelease> => {
  const prNumber = overrides.prNumber ?? 184;
  const release = await Release.create({
    organizationId: repository.organizationId,
    projectId: repository.projectId,
    repositoryId: repository._id,
    pullRequestId: new Types.ObjectId(),
    prNumber,
    repoFullName: repository.fullName,
    title: 'Rename name to fullName',
    mergeSha: sha(`merge of ${prNumber}`),
    mergedAt: new Date('2026-12-01T10:00:00Z'),
    decisionAtMerge: 'READY_WITH_WARNINGS',
    riskScoreAtMerge: 31,
    riskBandAtMerge: 'moderate',
    approvedForRelease: true,
    approvals: 2,
    ...overrides,
  });
  return release.toObject();
};

const deploy = (release: IRelease, overrides: Partial<IDeployment> = {}) =>
  Deployment.create({
    organizationId: release.organizationId,
    projectId: release.projectId,
    repositoryId: release.repositoryId,
    releaseId: release._id,
    provider: 'vercel',
    environment: 'production',
    url: 'https://customer-api.example.com',
    state: 'success',
    sha: release.mergeSha,
    ...overrides,
  });

const pending = {
  outcome: 'pending',
  outcomeNote: '',
  incidentUrl: null,
  outcomeRecordedAt: null,
};

describe('GET /releases', () => {
  let web: Stage;
  const list = async (
    query: Record<string, string> = {},
    session = viewer,
  ): Promise<Paginated<ReleaseDTO>> => {
    const res = await client(session).get(`/api/v1/releases?${new URLSearchParams(query)}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Paginated<ReleaseDTO>;
  };
  const numbers = async (query: Record<string, string> = {}, session = viewer) =>
    (await list(query, session)).items.map((item) => item.prNumber);

  beforeAll(async () => {
    await Release.deleteMany({});
    web = await createStage({ owner: stage.owner, fullName: 'acme/customer-web' });
    const day = (n: number) => new Date(Date.UTC(2026, 11, n));
    const first = await createRelease(stage, { mergedAt: day(1) });
    await createRelease(stage, {
      prNumber: 18,
      title: 'Add a health check (a+)+$',
      mergedAt: day(4),
      riskScoreAtMerge: 2,
      outcome: 'healthy',
    });
    const header = await createRelease(web, {
      prNumber: 31,
      title: 'New header',
      mergedAt: day(3),
      riskScoreAtMerge: 77,
      outcome: 'rolled_back',
    });
    await createRelease(web, {
      prNumber: 32,
      title: 'Merged before anybody looked',
      mergedAt: day(2),
      decisionAtMerge: null,
      riskScoreAtMerge: null,
      riskBandAtMerge: null,
      approvedForRelease: false,
      approvals: 0,
    });
    await createRelease(other, { prNumber: 500 });
    await deploy(first, { environment: 'staging', createdAt: day(1) });
    await deploy(first, { state: 'failure', url: null, provider: 'github', createdAt: day(2) });
    await deploy(header, { createdAt: day(3) });
  });

  it('gives releases with their deployments, newest first, and nothing else', async () => {
    const stored = await Release.findOne({ prNumber: 184 }).lean<IRelease>();
    const deployments = await Deployment.find({ releaseId: stored!._id })
      .sort({ createdAt: -1 })
      .lean<IDeployment[]>();
    const { items, ...page } = await list({ q: '#184' });
    expect(page).toEqual({ page: 1, pageSize: 20, total: 1, totalPages: 1 });
    expect(items).toEqual([
      {
        id: String(stored!._id),
        projectId: String(stage.projectId),
        pullRequestId: String(stored!.pullRequestId),
        prNumber: 184,
        repoFullName: 'acme/customer-api',
        title: 'Rename name to fullName',
        mergeSha: sha('merge of 184'),
        mergedAt: '2026-12-01T00:00:00.000Z',
        decisionAtMerge: 'READY_WITH_WARNINGS',
        riskScoreAtMerge: 31,
        riskBandAtMerge: 'moderate',
        approvedForRelease: true,
        approvals: 2,
        ...pending,
        deployments: [
          {
            id: String(deployments[0]!._id),
            provider: 'github',
            environment: 'production',
            url: null,
            state: 'failure',
            sha: sha('merge of 184'),
            createdAt: '2026-12-02T00:00:00.000Z',
          },
          {
            id: String(deployments[1]!._id),
            provider: 'vercel',
            environment: 'staging',
            url: 'https://customer-api.example.com',
            state: 'success',
            sha: sha('merge of 184'),
            createdAt: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    ]);
  });

  it('gives every release of a page its own deployments', async () => {
    const { items } = await list();
    expect(items.map((item) => [item.prNumber, item.deployments.map((d) => d.sha)])).toEqual([
      [18, []],
      [31, [sha('merge of 31')]],
      [32, []],
      [184, [sha('merge of 184'), sha('merge of 184')]],
    ]);
  });

  it('shows the own organisation, most recently merged first', async () => {
    expect(await numbers()).toEqual([18, 31, 32, 184]);
    expect(await numbers({}, other.owner)).toEqual([500]);
  });

  it.each<[query: Record<string, string>, numbers: number[]]>([
    [{ outcome: 'pending' }, [32, 184]],
    [{ outcome: 'rolled_back' }, [31]],
    [{ q: 'HEADER customer-web' }, [31]],
    [{ q: '(a+)+$' }, [18]],
    [{ q: sha('merge of 31').slice(0, 10) }, [31]],
    [{ q: 'customer-web', outcome: 'pending' }, [32]],
    [{ q: 'nothing' }, []],
    [{ sort: 'number', order: 'asc' }, [18, 31, 32, 184]],
    [{ sort: 'riskScore' }, [31, 184, 18, 32]],
    [{ sort: 'constructor' }, [18, 31, 32, 184]],
    [{ pageSize: '3', page: '2' }, [184]],
    [{ pageSize: '3', page: '8' }, [184]],
  ])('filters and sorts %j', async (query, expected) => {
    expect(await numbers(query)).toEqual(expected);
  });

  it('filters by project, and says so when the project is not there', async () => {
    expect(await numbers({ projectId: String(web.projectId) })).toEqual([31, 32]);
    const ask = (projectId: string) =>
      client(viewer).get(`/api/v1/releases?projectId=${projectId}`);
    expect((await ask(String(other.projectId))).status).toBe(404);
    expect((await ask('x')).status).toBe(400);
    expect((await client(viewer).get('/api/v1/releases?outcome=fine')).status).toBe(400);
  });

  it('asks the database as often for one release as for many', async () => {
    const few = await countQueries(() => list({ pageSize: '1' }));
    const many = await countQueries(() => list({ pageSize: '100' }));
    expect(many).toEqual(few);
    expect(few.filter((query) => query.startsWith('deployments.'))).toHaveLength(1);
  });

  it('is for signed-in people', async () => {
    expect((await client(null).get('/api/v1/releases')).status).toBe(401);
    const key = await apiKeyClient(stage, ['outcomes:write', 'pull_requests:read']);
    expect((await key.get('/api/v1/releases')).status).toBe(403);
  });
});

describe('GET /releases/:id', () => {
  it('gives one release, like the list does', async () => {
    const release = await createRelease(stage, { prNumber: 900 });
    await deploy(release);
    const res = await client(viewer).get(`/api/v1/releases/${String(release._id)}`);
    const list = await client(viewer).get('/api/v1/releases?q=%23900');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(list.body.items[0]);
    expect(res.body.deployments).toHaveLength(1);
  });

  it('is a 404 for everybody else', async () => {
    const release = await createRelease(stage, { prNumber: 901 });
    const get = (id: string, session: TestSession | null = viewer) =>
      client(session).get(`/api/v1/releases/${id}`);
    expect((await get(String(release._id), other.owner)).status).toBe(404);
    expect((await get(String(new Types.ObjectId()))).status).toBe(404);
    expect((await get('901')).status).toBe(404);
    expect((await get(String(release._id), null)).status).toBe(401);
  });
});

describe('POST /releases/:id/outcome', () => {
  let release: IRelease;
  let number = 1_000;
  const NOW = new Date('2026-12-03T08:00:00Z');

  beforeEach(async () => {
    resetFakes().now = NOW;
    release = await createRelease(stage, { prNumber: ++number });
    await Job.deleteMany({});
  });

  const record = (body: object, session: TestSession | null = reviewer) =>
    client(session).post(`/api/v1/releases/${String(release._id)}/outcome`, body);
  const stored = () => Release.findById(release._id).lean<IRelease>();
  const audit = async () =>
    (
      await AuditLog.find({ 'target.id': String(release._id) })
        .sort({ seq: 1 })
        .lean()
    ).map(({ action, actor, target, metadata }) => ({ action, actor, target, metadata }));

  it('records how it went, with the time and the person', async () => {
    const res = await record({
      outcome: 'incident',
      note: '  The profile page was empty.  ',
      incidentUrl: 'https://status.example.com/incidents/7',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: String(release._id),
      outcome: 'incident',
      outcomeNote: 'The profile page was empty.',
      incidentUrl: 'https://status.example.com/incidents/7',
      outcomeRecordedAt: NOW.toISOString(),
      // What was true at the time of the merge stays as it is.
      decisionAtMerge: 'READY_WITH_WARNINGS',
      riskScoreAtMerge: 31,
    });
    expect((await stored())!.outcomeRecordedBy).toBe('rea');
    expect(await audit()).toEqual([
      {
        action: 'release.outcome_recorded',
        actor: { type: 'user', id: String(reviewer.userId), name: 'rea' },
        target: { type: 'release', id: String(release._id) },
        metadata: {
          repository: 'acme/customer-api',
          number: release.prNumber,
          outcome: 'incident',
          previous: 'pending',
        },
      },
    ]);
  });

  it('can be corrected, and the log keeps what it was before', async () => {
    await record({ outcome: 'incident', note: 'Looked bad', incidentUrl: 'https://example.com/7' });
    const corrected = await record({ outcome: 'healthy' });
    expect(corrected.body).toMatchObject({
      outcome: 'healthy',
      outcomeNote: '',
      incidentUrl: null,
    });
    expect((await audit()).map(({ metadata }) => [metadata.previous, metadata.outcome])).toEqual([
      ['pending', 'incident'],
      ['incident', 'healthy'],
    ]);
  });

  it('is one record when the same message arrives several times', async () => {
    const body = { outcome: 'degraded', note: 'Slow for an hour' };
    const answers = await Promise.all([record(body), record(body), record(body)]);
    resetFakes().now = new Date('2026-12-04T08:00:00Z');
    answers.push(await record(body));
    expect(answers.map((res) => [res.status, res.body.outcome])).toEqual(
      Array.from({ length: 4 }, () => [200, 'degraded']),
    );
    expect(await audit()).toHaveLength(1);
    expect((await stored())!.outcomeRecordedAt).toEqual(NOW);
    // Another note is a correction, also with the same outcome.
    await record({ ...body, note: 'Slow for two hours' });
    expect(await audit()).toHaveLength(2);
  });

  it('tells the automations that subscribed', async () => {
    await OutboundWebhook.create({
      organizationId: stage.owner.organizationId,
      name: 'Incidents',
      url: 'https://hooks.example.com/incidents',
      events: ['release.outcome_recorded'],
      secretEnc: 'not used here',
      createdBy: stage.owner.userId,
    });
    await record({ outcome: 'rolled_back', note: 'Reverted' });
    const jobs = await Job.find({ type: 'outbound.deliver' }).lean();
    expect(jobs.map((job) => job.payload.event)).toEqual([
      expect.objectContaining({
        type: 'release.outcome_recorded',
        organizationId: String(stage.owner.organizationId),
        projectId: String(stage.projectId),
        data: {
          releaseId: String(release._id),
          pullRequestId: String(release.pullRequestId),
          repository: 'acme/customer-api',
          number: release.prNumber,
          title: 'Rename name to fullName',
          mergeSha: release.mergeSha,
          outcome: 'rolled_back',
          previous: 'pending',
          incidentUrl: null,
          decisionAtMerge: 'READY_WITH_WARNINGS',
          riskScoreAtMerge: 31,
          riskBandAtMerge: 'moderate',
          by: 'rea',
          url: `http://localhost:5173/app/pull-requests/${String(release.pullRequestId)}`,
        },
      }),
    ]);
    await OutboundWebhook.deleteMany({});
  });

  it.each<[name: string, body: object, field: string]>([
    ['no outcome', {}, 'outcome'],
    ['an unknown outcome', { outcome: 'fine' }, 'outcome'],
    ['going back to pending', { outcome: 'pending' }, 'outcome'],
    [
      'a link that runs code',
      { outcome: 'incident', incidentUrl: 'javascript:alert(1)' },
      'incidentUrl',
    ],
    ['a link that is none', { outcome: 'incident', incidentUrl: 'incident 7' }, 'incidentUrl'],
    ['a novel', { outcome: 'healthy', note: 'x'.repeat(2_001) }, 'note'],
  ])('refuses %s', async (_name, body, field) => {
    const res = await record(body);
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].path).toBe(field);
    expect((await stored())!.outcome).toBe('pending');
    expect(await audit()).toEqual([]);
  });

  it('is for reviewers of the same organisation', async () => {
    const body = { outcome: 'healthy' };
    expect((await record(body, null)).status).toBe(401);
    expect((await record(body, viewer)).status).toBe(403);
    expect((await record(body, await join(stage, 'developer'))).status).toBe(403);
    expect((await record(body, other.owner)).status).toBe(404);
    expect((await stored())!.outcome).toBe('pending');
    expect(await audit()).toEqual([]);
  });

  it('can be reported by a key with the scope, which is then named as the author', async () => {
    const url = `/api/v1/releases/${String(release._id)}/outcome`;
    const stranger = await apiKeyClient(stage, ['pull_requests:read', 'analytics:read']);
    expect((await stranger.post(url, { outcome: 'healthy' })).status).toBe(403);
    const foreign = await apiKeyClient(other, ['outcomes:write']);
    expect((await foreign.post(url, { outcome: 'healthy' })).status).toBe(404);

    const key = await apiKeyClient(stage, ['outcomes:write']);
    const res = await key.post(url, { outcome: 'healthy' });
    expect([res.status, res.body.outcome]).toEqual([200, 'healthy']);
    expect((await stored())!.outcomeRecordedBy).toBe('n8n');
    expect((await audit())[0]!.actor).toMatchObject({ type: 'api_key', name: 'n8n' });
  });
});
