import { beforeAll, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import type { EvidenceRecordDTO, Paginated, PullRequestSummaryDTO } from '@bifrost/shared';
import { EvidenceRecord, PullRequest, type IPullRequest } from '../src/db/models';
import { client, resetDatabase } from './helpers';
import {
  BLOCKED,
  INCOMPLETE,
  READY,
  WARNINGS,
  apiKeyClient,
  contract,
  countQueries,
  createPull,
  createStage,
  join,
  reload,
  sha,
  storeRun,
  tests,
  type Stage,
} from './pullRequests.fixtures';

let stage: Stage;
let other: Stage;

beforeAll(async () => {
  await resetDatabase();
  stage = await createStage();
  other = await createStage({ fullName: 'rival/customer-api' });
});

const list = async (
  path: string,
  query: Record<string, string> = {},
  session = stage.owner,
): Promise<Paginated<PullRequestSummaryDTO>> => {
  const res = await client(session).get(`${path}?${new URLSearchParams(query).toString()}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as Paginated<PullRequestSummaryDTO>;
};

describe('GET /pull-requests', () => {
  const numbers = async (query: Record<string, string> = {}, session = stage.owner) =>
    (await list('/api/v1/pull-requests', query, session)).items.map((item) => item.number);

  let web: Stage;
  let scored: IPullRequest;

  beforeAll(async () => {
    web = await createStage({ owner: stage.owner, fullName: 'acme/customer-web' });
    const rows: Array<[Stage, Parameters<typeof createPull>[1], typeof READY | null]> = [
      [
        stage,
        {
          number: 184,
          title: 'Rename name to fullName',
          author: 'ada',
          headBranch: 'rename-field',
        },
        BLOCKED,
      ],
      [
        stage,
        { number: 18, title: 'Add a health check', author: 'grace', headBranch: 'ops/health' },
        READY,
      ],
      [
        stage,
        {
          number: 7,
          title: 'Größe der Änderung (a+)+$ [draft]',
          author: 'ödön',
          headBranch: 'docs.*',
          githubState: 'merged',
        },
        WARNINGS,
      ],
      [
        web,
        { number: 31, title: 'Use $title in the header', author: 'ada', headBranch: 'header' },
        INCOMPLETE,
      ],
      [
        web,
        {
          number: 32,
          title: 'Remove the old login',
          author: 'linus',
          headBranch: 'login',
          githubState: 'closed',
        },
        null,
      ],
    ];
    // Not the order of creation, nor that of any other column.
    const changedOn = [1, 3, 5, 2, 4];
    for (const [i, [where, overrides, checks]] of rows.entries()) {
      const pull = await createPull(where, {
        ...overrides,
        openedAt: new Date(Date.UTC(2026, 10, 20 - i)),
      });
      if (checks) await storeRun(pull, checks);
      await PullRequest.updateOne(
        { _id: pull._id },
        { $set: { updatedAt: new Date(Date.UTC(2026, 11, changedOn[i])) } },
        { timestamps: false },
      );
      if (i === 0) scored = await reload(pull);
    }
    await createPull(other, { number: 184, title: 'Rename name to fullName' });
  });

  it('gives the summary of the contract and nothing else', async () => {
    const page = await list('/api/v1/pull-requests', { q: '#184' });
    expect(page).toEqual({
      items: [
        {
          id: String(scored._id),
          projectId: String(stage.projectId),
          repositoryId: String(stage.repository._id),
          repoFullName: 'acme/customer-api',
          number: 184,
          title: 'Rename name to fullName',
          author: 'ada',
          htmlUrl: 'https://github.com/acme/customer-api/pull/184',
          baseBranch: 'main',
          headBranch: 'rename-field',
          headSha: sha('head-1'),
          githubState: 'open',
          pipelineState: 'reported',
          decision: 'BLOCKED',
          riskScore: scored.latest.riskScore,
          riskBand: scored.latest.riskBand,
          impactCoveragePercent: scored.latest.impactCoveragePercent,
          affectedComponents: 0,
          openedAt: '2026-11-20T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
          pipelineError: null,
        },
      ],
      page: 1,
      pageSize: 20,
      total: 1,
      totalPages: 1,
    });
    expect(scored.latest.riskScore).toBeGreaterThan(0);
  });

  it('shows the own organisation, most recently changed first', async () => {
    expect(await numbers()).toEqual([7, 32, 18, 31, 184]);
    expect(await numbers({}, other.owner)).toEqual([184]);
  });

  it.each<[query: Record<string, string>, numbers: number[]]>([
    [{ state: 'open' }, [18, 31, 184]],
    [{ state: 'merged' }, [7]],
    [{ decision: 'BLOCKED' }, [184]],
    [{ decision: 'READY_WITH_WARNINGS', state: 'open' }, []],
    // Words match anywhere and in any order, and all of them have to.
    [{ q: 'fullname RENAME' }, [184]],
    [{ q: 'ada' }, [31, 184]],
    [{ q: 'ada header' }, [31]],
    [{ q: 'customer-web' }, [32, 31]],
    [{ q: 'ops/health' }, [18]],
    [{ q: 'rename nothing' }, []],
    // A word does not run on from the title into the number.
    [{ q: 'fullName#184' }, []],
    [{ q: 'ada', state: 'open', decision: 'INCOMPLETE' }, [31]],
    // "#18" is the beginning of "#184", like in every search box.
    [{ q: '#18' }, [18, 184]],
    [{ q: '#184' }, [184]],
    [{ q: 'ÄNDERUNG ÖDÖN' }, [7]],
    [{ q: '   ' }, [7, 32, 18, 31, 184]],
  ])('filters %j', async (query, expected) => {
    expect(await numbers(query)).toEqual(expected);
  });

  it.each<[q: string, numbers: number[]]>([
    ['.*', [7]],
    ['(a+)+$', [7]],
    ['[draft]', [7]],
    ['[', [7]],
    ['\\', []],
    ['$title', [31]],
    ['$$ROOT', []],
    ['{"$gt":""}', []],
    ['^', []],
    ['ada\u0000header', [31]],
    ['\u0000', [7, 32, 18, 31, 184]],
  ])('takes %j for plain text', async (q, expected) => {
    expect(await numbers({ q })).toEqual(expected);
  });

  it('answers quickly for a text that would keep a careless pattern busy for ever', async () => {
    const evil = await createPull(web, { number: 99, title: 'a'.repeat(499) });
    const started = performance.now();
    expect(await numbers({ q: '(a+)+$' })).toEqual([7]);
    expect(performance.now() - started).toBeLessThan(2_000);
    await PullRequest.deleteOne({ _id: evil._id });
  });

  it('filters by project, and says so when the project is not there', async () => {
    expect(await numbers({ projectId: String(web.projectId) })).toEqual([32, 31]);
    const ask = (projectId: string) =>
      client(stage.owner).get(`/api/v1/pull-requests?projectId=${projectId}`);
    expect((await ask(String(other.projectId))).status).toBe(404);
    expect((await ask(String(new Types.ObjectId()))).status).toBe(404);
    expect((await ask('184')).status).toBe(400);
  });

  it('sorts by what the columns show', async () => {
    expect(await numbers({ sort: 'number', order: 'asc' })).toEqual([7, 18, 31, 32, 184]);
    expect(await numbers({ sort: 'number' })).toEqual([184, 32, 31, 18, 7]);
    expect(await numbers({ sort: 'openedAt' })).toEqual([184, 18, 7, 31, 32]);
    const scores = (
      await list('/api/v1/pull-requests', { sort: 'riskScore', order: 'desc' })
    ).items.map((item) => item.riskScore);
    expect(scores).toEqual(
      scores.toSorted((a, b) => (b ?? Number.NEGATIVE_INFINITY) - (a ?? Number.NEGATIVE_INFINITY)),
    );
    expect(scores.at(-1)).toBeNull();
  });

  it.each(['constructor', '__proto__', 'latest.decision', 'organizationId'])(
    'falls back to the usual order for the sort "%s"',
    async (sort) => {
      expect(await numbers({ sort })).toEqual([7, 32, 18, 31, 184]);
    },
  );

  it('pages, and gives the last page when there are fewer', async () => {
    const page = (n: number) =>
      list('/api/v1/pull-requests', { page: String(n), pageSize: '2', sort: 'number' });
    const summary = ({ items, ...rest }: Paginated<PullRequestSummaryDTO>) => ({
      ...rest,
      numbers: items.map((item) => item.number),
    });
    const common = { pageSize: 2, total: 5, totalPages: 3 };
    expect(summary(await page(1))).toEqual({ ...common, page: 1, numbers: [184, 32] });
    expect(summary(await page(3))).toEqual({ ...common, page: 3, numbers: [7] });
    expect(summary(await page(9))).toEqual({ ...common, page: 3, numbers: [7] });
    const absurd = await page(Number.MAX_SAFE_INTEGER);
    expect(summary(absurd)).toEqual({ ...common, page: 3, numbers: [7] });
    expect(await list('/api/v1/pull-requests', { q: 'nothing at all', page: '4' })).toEqual({
      items: [],
      page: 1,
      pageSize: 20,
      total: 0,
      totalPages: 1,
    });
  });

  it.each([
    'page=0',
    'pageSize=101',
    'order=up',
    'state=draft',
    'decision=MAYBE',
    `q=${'x'.repeat(101)}`,
  ])('refuses ?%s', async (query) => {
    expect((await client(stage.owner).get(`/api/v1/pull-requests?${query}`)).status).toBe(400);
  });

  it('is open to viewers and to keys with the scope', async () => {
    const viewer = await join(stage, 'viewer');
    expect(await numbers({ state: 'merged' }, viewer)).toEqual([7]);
    expect((await client(null).get('/api/v1/pull-requests')).status).toBe(401);

    const reader = await apiKeyClient(stage, ['pull_requests:read']);
    const answer = await reader.get('/api/v1/pull-requests?state=merged');
    expect([answer.status, answer.body.total]).toEqual([200, 1]);
    const stranger = await apiKeyClient(stage, ['analytics:read', 'jobs:sweep']);
    expect((await stranger.get('/api/v1/pull-requests')).status).toBe(403);
  });

  it('does not ask the database once per row', async () => {
    const few = await countQueries(() => list('/api/v1/pull-requests', { pageSize: '1' }));
    const many = await countQueries(() => list('/api/v1/pull-requests', { pageSize: '100' }));
    expect(few).toContain('pullrequests.find');
    expect(many).toEqual(few);
  });
});

describe('GET /pull-requests/:id/evidence', () => {
  let pull: IPullRequest;
  const keys = async (query: Record<string, string> = {}) => {
    const page = await list(`/api/v1/pull-requests/${String(pull._id)}/evidence`, query);
    return (page.items as unknown as EvidenceRecordDTO[]).map((e) => [e.evidenceId, e.status]);
  };

  beforeAll(async () => {
    pull = await createPull(stage, { number: 500 });
    await storeRun(pull, [
      contract('failed'),
      contract('passed', 'contract:other'),
      tests('not_run'),
    ]);
  });

  it('lists what the decision is based on, in the order of the evidence ids', async () => {
    expect(await keys()).toEqual([
      ['E-001', 'failed'],
      ['E-002', 'passed'],
      ['E-003', 'not_run'],
    ]);
    expect(await keys({ order: 'desc', pageSize: '2' })).toEqual([
      ['E-003', 'not_run'],
      ['E-002', 'passed'],
    ]);
  });

  it('orders E-1000 after E-999', async () => {
    const [first] = await EvidenceRecord.find({ pullRequestId: pull._id }).lean();
    const extra = [1000, 999].map((sequence) => ({
      ...first!,
      _id: new Types.ObjectId(),
      evidenceId: `E-${sequence}`,
      sequence,
      key: `contract:${sequence}`,
    }));
    await EvidenceRecord.insertMany(extra);
    expect((await keys()).slice(-2).map(([id]) => id)).toEqual(['E-999', 'E-1000']);
    await EvidenceRecord.deleteMany({ _id: { $in: extra.map((e) => e._id) } });
  });

  it('filters by status and category', async () => {
    expect(await keys({ status: 'passed' })).toEqual([['E-002', 'passed']]);
    expect(await keys({ category: 'tests' })).toEqual([['E-003', 'not_run']]);
    expect(await keys({ category: 'tests', status: 'failed' })).toEqual([]);
    const refused = await client(stage.owner).get(
      `/api/v1/pull-requests/${String(pull._id)}/evidence?status=green`,
    );
    expect(refused.status).toBe(400);
  });

  it('stays with the evidence of the result while a rerun collects new evidence', async () => {
    await storeRun(pull, [contract('passed')], { undecided: true });
    expect(await keys()).toHaveLength(3);
  });

  it('never shows the evidence of an earlier commit', async () => {
    const headSha = sha('head-2');
    await PullRequest.updateOne({ _id: pull._id }, { $set: { headSha } });
    expect(await keys()).toEqual([]);
    // As soon as the new commit has a run, its evidence can be read, also before the decision.
    await storeRun(pull, [tests('failed')], { undecided: true });
    expect(await keys()).toEqual([['E-001', 'failed']]);
    // And when that run was given up, the next one is the one to read.
    const at = new Date(Date.now() + 60_000);
    await storeRun(pull, [contract('passed'), tests('passed')], { undecided: true, at });
    expect(await keys()).toEqual([
      ['E-001', 'passed'],
      ['E-002', 'passed'],
    ]);
  });

  it('is a 404 for everybody else', async () => {
    const url = `/api/v1/pull-requests/${String(pull._id)}/evidence`;
    expect((await client(other.owner).get(url)).status).toBe(404);
    expect((await client(null).get(url)).status).toBe(401);
    const key = await apiKeyClient(other, ['pull_requests:read']);
    expect((await key.get(url)).status).toBe(404);
    const stranger = await apiKeyClient(stage, ['outcomes:write']);
    expect((await stranger.get(url)).status).toBe(403);
  });
});
