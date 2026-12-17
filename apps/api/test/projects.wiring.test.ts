import mongoose from 'mongoose';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assessRisk, type FileMap } from '@bifrost/engine';
import type {
  ComponentDTO,
  DecisionInputDTO,
  ProjectDTO,
  ProjectGraphDTO,
  PullRequestReportDTO,
  PullRequestSummaryDTO,
  RepositoryDTO,
  RiskPolicy,
  UpdatedProjectDTO,
} from '@bifrost/shared';
import { setConfigForTests } from '../src/config/env';
import { Job } from '../src/db/models';
import { clearModelCache } from '../src/modules/projects/repoModels';
import { passingResults } from './fakes';
import { API_FILES, CONSUMES, WEB_FILES, configFile } from './graph.support';
import {
  client,
  loadAllJobHandlers,
  loginAs,
  resetDatabase,
  runJobsUntilIdle,
  type TestSession,
} from './helpers';
import { auditEntries, connectGitHub } from './projects.support';
import { fakes, resetFakes } from './setup';

/**
 * Projects together with the real pipeline and job queue. The other tests of this area replace the
 * pipeline and look at what it is asked for; these show what people see in the end.
 */

const API = 'acme/api';
const WEB = 'acme/web';
const MAIN = 'a'.repeat(40);
const WEB_MAIN = 'b'.repeat(40);
const HEAD = 'c'.repeat(40);
const NUMBER = 7;

const API_MAIN: FileMap = {
  ...API_FILES,
  'bifrost.config.json': configFile([{ id: 'api', name: 'Public API', criticality: 'low' }], {
    checks: { typecheck: { command: 'npm run typecheck' } },
  }),
  'package.json': '{"name":"api","scripts":{"typecheck":"tsc --noEmit"}}',
};
/** The web page still reads `name`. */
const API_RENAMED: FileMap = {
  ...API_MAIN,
  'src/app.ts': API_MAIN['src/app.ts']!.replace("name: 'Ada'", "fullName: 'Ada'"),
};

let owner: TestSession;
let project: ProjectDTO;
let api: RepositoryDTO;
let web: RepositoryDTO;

const get = async <T>(path: string): Promise<T> => {
  const res = await client(owner).get(`/api/v1${path}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as T;
};
const send = async <T>(
  method: 'post' | 'patch',
  path: string,
  body: object,
  status: number,
): Promise<T> => {
  const res = await client(owner)[method](`/api/v1${path}`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body as T;
};

/** Runs everything that waits, including what would only be due later. */
async function runJobs(): Promise<void> {
  for (let round = 0; round < 20; round++) {
    await Job.updateMany({ status: 'queued' }, { $set: { runAt: new Date(0) } });
    if ((await runJobsUntilIdle()) === 0) break;
  }
}

/** The same, and nothing may fail. */
async function work(): Promise<void> {
  await runJobs();
  const open = await Job.find({ status: { $ne: 'succeeded' } }).lean();
  expect(open.map(({ type, status, lastError }) => ({ type, status, lastError }))).toEqual([]);
}

type Stage = 'waiting' | 'being read' | 'being checked' | 'decided';

/** Brings the analysis to this point. Returns what goes on after something has been removed. */
async function reach(stage: Stage): Promise<() => Promise<void>> {
  if (stage === 'decided') await work();
  if (stage === 'being checked') {
    fakes.githubRunner.pendingPolls = 1_000;
    await runJobsUntilIdle();
    expect(fakes.github.statuses.at(-1)).toMatchObject({ sha: HEAD, state: 'pending' });
  }
  if (stage !== 'being read') return work;

  const read = fakes.githubSource.getSnapshot.bind(fakes.githubSource);
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let working = Promise.resolve();
  // Only the new commit is read here. The default branches are still known from the graph. The job
  // may fail afterwards, because it does not find its repository any more.
  await new Promise<void>((resolve) => {
    fakes.githubSource.getSnapshot = async (...args) => {
      resolve();
      await released;
      return read(...args);
    };
    working = runJobs();
  });
  return () => {
    release();
    return working;
  };
}

const projectPath = (rest = '') => `/projects/${project.id}${rest}`;
const remove = async (rest = '') =>
  expect((await client(owner).delete(`/api/v1${projectPath(rest)}`)).status).toBe(204);
const reportOf = (id: string) => get<PullRequestReportDTO>(`/pull-requests/${id}`);
const inputs = () => get<DecisionInputDTO[]>(projectPath('/decision-inputs'));
const analyse = () =>
  send<PullRequestSummaryDTO>(
    'post',
    '/pull-requests/analyse',
    { repositoryId: api.id, number: NUMBER },
    202,
  );

/** What the web app works out while somebody moves a weight. */
function calculate({ evidence, impact, componentCriticality }: DecisionInputDTO, p: RiskPolicy) {
  const { decision, score } = assessRisk({ evidence, impact, componentCriticality, policy: p });
  return { decision, score };
}

beforeAll(loadAllJobHandlers);

beforeEach(async () => {
  await resetDatabase();
  resetFakes();
  clearModelCache();
  setConfigForTests({ PUBLIC_API_URL: 'https://bifrost.example.com' });
  // The fake derives the id from the length of the name, and both names have the same.
  const ids: Record<string, number> = { api: 501, web: 502 };
  const getRepository = fakes.github.getRepository.bind(fakes.github);
  fakes.github.getRepository = async (ownerName, name) => ({
    ...(await getRepository(ownerName, name)),
    id: ids[name]!,
  });
  fakes.githubSource
    .addCommit(API, MAIN, API_MAIN, ['main'])
    .addCommit(API, HEAD, API_RENAMED, ['rename'])
    .addCommit(WEB, WEB_MAIN, WEB_FILES, ['main']);
  fakes.github.addPullRequest(API, {
    number: NUMBER,
    title: 'Rename name to fullName',
    headBranch: 'rename',
    headSha: HEAD,
    baseSha: MAIN,
  });
  fakes.githubRunner.resultFactory = passingResults;

  owner = await loginAs('owner');
  await connectGitHub(owner);
  project = await send('post', '/projects', { name: 'Customer platform' }, 201);
  const connect = (fullName: string) =>
    send<RepositoryDTO>(
      'post',
      projectPath('/repositories'),
      { provider: 'github', fullName },
      201,
    );
  api = await connect(API);
  web = await connect(WEB);
  await work();
});
afterEach(() => setConfigForTests({ PUBLIC_API_URL: 'http://localhost:4000' }));

it('connected repositories are read, and the graph connects them', async () => {
  const { graph, limitations, snapshots } = await get<ProjectGraphDTO>(projectPath('/graph'));
  expect(graph.edges.map((edge) => edge.id)).toContain(CONSUMES);
  expect(limitations).toEqual([]);
  expect(snapshots).toEqual({ [API]: MAIN, [WEB]: WEB_MAIN });

  const repositories = await get<RepositoryDTO[]>(projectPath('/repositories'));
  expect(repositories).toHaveLength(2);
  for (const repository of repositories) {
    expect(repository).toMatchObject({
      configStatus: 'valid',
      configIssues: [],
      componentCount: 1,
      lastSyncedAt: expect.any(String),
      syncError: null,
      webhookStatus: 'active',
      runnerStatus: 'github_actions',
      runnerNote: null,
    });
  }
  const components = await get<ComponentDTO[]>(projectPath('/components'));
  expect(components.map((c) => [c.nodeId, c.criticality, c.source])).toEqual([
    ['component:acme/api:api', 'low', 'config'],
    ['component:acme/web:web', 'medium', 'config'],
  ]);
});

describe('with an open pull request that breaks the web app', () => {
  let id: string;
  beforeEach(async () => {
    id = (await analyse()).id;
  });

  it('a new policy changes the decision as it was announced', async () => {
    await work();
    const before = await reportOf(id);
    expect(before.risk).toMatchObject({ decision: 'BLOCKED' });
    expect(before.pullRequest).toMatchObject({ pipelineState: 'reported', number: NUMBER });
    const { policy } = await get<ProjectDTO>(projectPath());
    const [known] = await inputs();
    expect(calculate(known!, policy)).toEqual({
      decision: before.risk!.decision,
      score: before.risk!.score,
    });

    const lenient: RiskPolicy = {
      ...policy,
      blockAtScore: 100,
      gates: policy.gates.map((gate) => ({ ...gate, enabled: gate.id !== 'breaking-contract' })),
    };
    const expected = calculate(known!, lenient);
    expect(expected.decision).not.toBe('BLOCKED');
    const change = {
      pullRequestId: id,
      number: NUMBER,
      title: 'Rename name to fullName',
      repoFullName: API,
      from: 'BLOCKED',
      to: expected.decision,
      fromScore: before.risk!.score,
      toScore: expected.score,
    };
    const preview = await send('post', projectPath('/policy/preview'), { policy: lenient }, 200);
    expect(preview).toEqual({ changes: [change], assessed: 1 });

    const saved = await send<UpdatedProjectDTO>('patch', projectPath(), { policy: lenient }, 200);
    expect(saved.policyImpact).toEqual(preview);
    await work();
    const after = await reportOf(id);
    expect(after.risk).toMatchObject({ ...expected, policyVersion: saved.policy.version });
    expect((await get<ProjectDTO>(projectPath())).lastDecision).toBe(expected.decision);
    const [entry] = await auditEntries(owner, 'policy.updated');
    expect(entry!.metadata).toMatchObject({ decisionsChanged: [NUMBER] });
  });

  it('a web app that matters more raises the score, also after the next synchronisation', async () => {
    await work();
    const { policy } = await get<ProjectDTO>(projectPath());
    const before = (await reportOf(id)).risk!;
    const component = (await get<ComponentDTO[]>(projectPath('/components'))).find(
      ({ repoKey }) => repoKey === WEB,
    )!;
    await send(
      'patch',
      projectPath(`/components/${component.id}`),
      { criticality: 'critical' },
      200,
    );
    await work();
    const after = (await reportOf(id)).risk!;
    expect(after.score).toBeGreaterThan(before.score);
    const [known] = await inputs();
    expect(known!.componentCriticality[component.nodeId]).toBe('critical');
    expect(calculate(known!, policy)).toEqual({ decision: after.decision, score: after.score });

    await send('post', projectPath('/graph/sync'), {}, 202);
    await work();
    const components = await get<ComponentDTO[]>(projectPath('/components'));
    expect(components).toContainEqual({ ...component, criticality: 'critical' });
    expect((await reportOf(id)).risk).toEqual(after);
  });

  it('the config file of the web app counts from the next synchronisation on', async () => {
    await work();
    const before = (await reportOf(id)).risk!;
    const file = configFile([{ id: 'web', kind: 'frontend', criticality: 'critical' }]);
    const changed = { ...WEB_FILES, 'bifrost.config.json': file };
    fakes.githubSource.addCommit(WEB, 'd'.repeat(40), changed, ['main']);
    await send('post', projectPath(`/repositories/${web.id}/sync`), {}, 202);
    await work();

    const report = await reportOf(id);
    expect(report.risk!.score).toBeGreaterThan(before.score);
    // The result still describes the commit it was worked out against.
    expect(report.comparedWith).toMatchObject([
      { repoFullName: WEB, sha: WEB_MAIN, movedOn: true },
    ]);
  });

  it.each<Stage>(['waiting', 'being read', 'being checked'])(
    'disconnecting its repository while it is %s ends the analysis here and on GitHub',
    async (stage) => {
      const goOn = await reach(stage);
      await remove(`/repositories/${api.id}`);
      await goOn();

      expect(fakes.github.statuses.at(-1)).toMatchObject({ sha: HEAD, state: 'error' });
      const report = await reportOf(id);
      expect(report.pullRequest).toMatchObject({ githubState: 'closed', pipelineState: 'failed' });
      const runs = stage === 'being checked' ? ['cancelled'] : [];
      expect(report.validationRuns.map((run) => run.status)).toEqual(runs);

      const { graph, snapshots } = await get<ProjectGraphDTO>(projectPath('/graph'));
      expect(graph.nodes.filter((node) => node.repoKey === API)).toEqual([]);
      expect(graph.nodes.length).toBeGreaterThan(0);
      expect(snapshots).toEqual({ [WEB]: WEB_MAIN });
      const repositories = await get<RepositoryDTO[]>(projectPath('/repositories'));
      expect(repositories.map((repository) => repository.id)).toEqual([web.id]);
    },
  );

  it('disconnecting the repository that it breaks leaves nobody to break', async () => {
    await work();
    expect((await reportOf(id)).risk!.decision).toBe('BLOCKED');
    await remove(`/repositories/${web.id}`);
    await work();
    // The decision is a record of what was checked. It only changes when somebody checks again.
    expect((await reportOf(id)).risk!.decision).toBe('BLOCKED');

    await send('post', `/pull-requests/${id}/rerun`, {}, 202);
    await work();
    const report = await reportOf(id);
    expect(report.evidence.filter((item) => item.status === 'failed')).toEqual([]);
    expect(report.risk!.decision).not.toBe('BLOCKED');
    expect(report.comparedWith).toEqual([]);
  });

  it.each<Stage>(['waiting', 'being read', 'being checked', 'decided'])(
    'deleting the project while it is %s leaves nothing behind',
    async (stage) => {
      const goOn = await reach(stage);
      await remove();
      await goOn();

      const callsOf = (method: string) =>
        fakes.github.calls.filter((call) => call.method === method);
      expect(callsOf('deleteWebhook')).toHaveLength(callsOf('createWebhook').length);
      expect(fakes.github.statuses.at(-1)?.state).not.toBe('pending');
      expect(await collectionsThatMention([project.id, api.id, web.id, id])).toEqual([
        // What has been done stays on record, and finished jobs are swept later.
        'auditlogs',
        'jobs',
      ]);
    },
  );
});

/** Looks at every row of the database, so that a collection that is added later is not forgotten. */
async function collectionsThatMention(ids: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const collection of await mongoose.connection.db!.collections()) {
    const text = JSON.stringify(await collection.find().toArray());
    if (ids.some((value) => text.includes(value))) found.push(collection.collectionName);
  }
  return found.sort();
}
