import { readFile, readdir } from 'node:fs/promises';
import { join as joinPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnalyticsOverviewDTO, PullRequestReportDTO, ReleaseDTO } from '@bifrost/shared';
import { setConfigForTests } from '../src/config/env';
import { AuditLog, Job } from '../src/db/models';
import { verifyAuditChain } from '../src/modules/audit/service';
import type { RunnerDispatchInput } from '../src/providers/types';
import { passingResults, type FakeSourceProvider, type Fakes } from './fakes';
import {
  client,
  createRepositoryFixture,
  loadAllJobHandlers,
  resetDatabase,
  runJobsUntilIdle,
  type TestSession,
} from './helpers';
import { createStage, join, sha, type Stage } from './pullRequests.fixtures';
import { resetFakes } from './setup';

/**
 * Whole stories about the demo repositories, with the real pipeline, engine and job queue. Only git,
 * GitHub and the runner are replaced. The other tests of this area play the part of the pipeline,
 * and these show that it really does what they assume.
 */

const API = 'acme/customer-api';
const WEB = 'acme/customer-web';
const BRANCH = 'rename-full-name';
const EXAMPLES = fileURLToPath(new URL('../../../examples/', import.meta.url));
const NOT_SOURCE = new Set(['node_modules', 'dist', 'README.md']);
const PULLS = '/api/v1/pull-requests';

type Files = Record<string, string>;

async function filesOf(folder: string): Promise<Files> {
  const files: Files = {};
  for (const entry of await readdir(joinPath(EXAMPLES, folder), { withFileTypes: true })) {
    if (NOT_SOURCE.has(entry.name)) continue;
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      for (const [name, text] of Object.entries(await filesOf(path))) {
        files[`${entry.name}/${name}`] = text;
      }
    } else files[entry.name] = await readFile(joinPath(EXAMPLES, path), 'utf8');
  }
  return files;
}

/** The same files without some lines, each of which has to be there exactly once. */
function without(files: Files, lines: Record<string, string[]>): Files {
  const changed = { ...files };
  for (const [path, unwanted] of Object.entries(lines)) {
    const all = files[path]!.split('\n');
    const kept = all.filter((line) => !unwanted.includes(line.trim()));
    expect(all.length - kept.length, path).toBe(unwanted.length);
    changed[path] = kept.join('\n');
  }
  return changed;
}

let code: Record<'api' | 'web' | 'breaking' | 'fixed', Files>;
let fakes: Fakes;
let source: FakeSourceProvider;
let stage: Stage;
let people: Record<'ada' | 'rea' | 'dev', TestSession>;

beforeAll(async () => {
  await loadAllJobHandlers();
  const [api, web, breaking, fix] = await Promise.all([
    filesOf('demo-api'),
    filesOf('demo-web'),
    filesOf('scenarios/rename-fullname/breaking'),
    filesOf('scenarios/rename-fullname/fix'),
  ]);
  code = { api, web, breaking: { ...api, ...breaking }, fixed: { ...api, ...breaking, ...fix } };
});

/** An empty workspace with both repositories, and a branch of the API that renames a field. */
async function connect(provider: 'local' | 'github'): Promise<void> {
  await resetDatabase();
  fakes = resetFakes();
  stage = await createStage({ provider, fullName: API });
  await createRepositoryFixture(stage.owner, stage.projectId, {
    fullName: WEB,
    provider,
    localPath: provider === 'local' ? 'C:/repos/customer-web' : undefined,
  });
  people = {
    ada: await join(stage, 'admin', 'ada'),
    rea: await join(stage, 'reviewer', 'rea'),
    dev: await join(stage, 'developer', 'dev'),
  };
  fakes.localRunner.resultFactory = passingResults;
  fakes.githubRunner.resultFactory = passingResults;
  source = provider === 'local' ? fakes.localSource : fakes.githubSource;
  source
    .addCommit(API, sha('main'), code.api, ['main'])
    .addCommit(WEB, sha('web'), code.web, ['main'])
    .addCommit(API, sha('breaking'), code.breaking, [BRANCH]);
}

/** Runs everything that waits, including what would only be due later. */
async function work(): Promise<void> {
  for (let round = 0; round < 20; round++) {
    await Job.updateMany({ status: 'queued' }, { $set: { runAt: new Date(0) } });
    if ((await runJobsUntilIdle()) === 0) break;
  }
  const unfinished = await Job.find({ status: { $ne: 'succeeded' } }).lean();
  expect(unfinished.map(({ type, status, lastError }) => [type, status, lastError])).toEqual([]);
}

async function post(who: TestSession, path: string, body: object, status: number) {
  const res = await client(who).post(path, body);
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

async function get<T>(path: string): Promise<T> {
  const res = await client(people.rea).get(path);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as T;
}

const reportOf = (id: string) => get<PullRequestReportDTO>(`${PULLS}/${id}`);

async function analyse(input: object): Promise<string> {
  const repositoryId = String(stage.repository._id);
  const summary = await post(people.dev, `${PULLS}/analyse`, { repositoryId, ...input }, 202);
  expect(summary).toMatchObject({ pipelineState: 'received', githubState: 'open' });
  await work();
  return summary.id;
}

async function rerun(id: string): Promise<PullRequestReportDTO> {
  await post(people.dev, `${PULLS}/${id}/rerun`, {}, 202);
  await work();
  return reportOf(id);
}

async function override(id: string, headSha: string): Promise<void> {
  const comment = 'The web app follows within the hour';
  const body = { action: 'override_approve', comment, headSha };
  await post(people.ada, `${PULLS}/${id}/approvals`, body, 201);
  expect((await reportOf(id)).approvalState.approvedForRelease).toBe(true);
}

const failed = ({ evidence }: PullRequestReportDTO) =>
  evidence.filter((e) => e.status === 'failed');

describe('a branch of a local repository', () => {
  const BY_BRANCH = { headRef: BRANCH, title: 'Rename name to fullName' };

  it('goes from a broken contract to a release with an outcome', async () => {
    await connect('local');
    const id = await analyse(BY_BRANCH);

    // All checks of the API itself pass, and it is blocked because of the other repository.
    const broken = await reportOf(id);
    expect(broken.pullRequest).toMatchObject({
      number: 1,
      author: 'dev',
      pipelineState: 'reported',
    });
    expect(broken.risk?.decision).toBe('BLOCKED');
    const ran = broken.evidence.filter((e) => e.executor === 'runner');
    expect(ran.length).toBeGreaterThan(0);
    expect(ran.filter((e) => e.status !== 'passed')).toEqual([]);
    expect(failed(broken).map((e) => e.key)).toEqual([
      `contract:GET /api/users/:param:${WEB}/src/api/users.ts`,
      `contract:GET /api/users:${WEB}/src/api/users.ts`,
    ]);
    // Both sides are cited: where the field is renamed, and where it is still read.
    const [contract] = failed(broken);
    expect(contract!.source).toMatchObject({ repoKey: API, file: 'src/services/userService.ts' });
    expect(JSON.stringify(contract!.details.findings)).toContain('src/components/UserCard.tsx');
    expect(broken.comparedWith).toMatchObject([{ repoFullName: WEB, sha: sha('web') }]);

    const approval = { action: 'approve', headSha: sha('breaking') };
    await post(people.rea, `${PULLS}/${id}/approvals`, approval, 409);

    // The author pushes a version that keeps the old field as well.
    source.addCommit(API, sha('fixed'), code.fixed, [BRANCH]);
    const fixed = await rerun(id);
    expect(fixed.pullRequest.headSha).toBe(sha('fixed'));
    expect(fixed.risk?.decision).toBe('READY_WITH_WARNINGS');
    expect(failed(fixed)).toEqual([]);
    expect(fixed.earlierDecision).toMatchObject({
      decision: 'BLOCKED',
      headSha: sha('breaking'),
      score: broken.risk!.score,
    });
    expect(fixed.approvalState).toMatchObject({ canApprove: true, approvedForRelease: false });
    await post(people.rea, `${PULLS}/${id}/approvals`, approval, 409);
    await post(people.rea, `${PULLS}/${id}/approvals`, { ...approval, headSha: sha('fixed') }, 201);

    source.addCommit(API, sha('merged'), code.fixed, ['main']);
    const closed = await post(people.dev, `${PULLS}/${id}/close`, { merged: true }, 200);
    expect(closed.githubState).toBe('merged');
    await work();

    const releases = await get<{ items: ReleaseDTO[] }>('/api/v1/releases');
    expect(releases.items).toHaveLength(1);
    const [release] = releases.items;
    expect(release).toMatchObject({
      pullRequestId: id,
      mergeSha: sha('merged'),
      decisionAtMerge: 'READY_WITH_WARNINGS',
      riskScoreAtMerge: fixed.risk!.score,
      riskBandAtMerge: fixed.risk!.band,
      approvedForRelease: true,
      approvals: 1,
    });
    const outcome = { outcome: 'incident', note: 'Old sessions showed no name' };
    await post(people.rea, `/api/v1/releases/${release!.id}/outcome`, outcome, 200);

    const final = await reportOf(id);
    expect(final.timeline.map((event) => [event.type, event.actor ?? null])).toEqual([
      ['opened', 'dev'],
      ['analysis', null],
      ['validation_started', null],
      ['validation_finished', null],
      ['decision', null],
      ['commit', null],
      ['analysis', null],
      ['validation_started', null],
      ['validation_finished', null],
      ['decision', null],
      ['approval', 'rea'],
      ['merged', 'dev'],
      ['outcome', 'rea'],
    ]);

    const overview = await get<AnalyticsOverviewDTO>('/api/v1/analytics/overview?days=7');
    expect(overview.totals).toEqual({
      pullRequests: 1,
      analysed: 1,
      ready: 0,
      readyWithWarnings: 1,
      blocked: 0,
      incomplete: 0,
      approvals: 1,
      releases: 1,
      contractBreaksCaught: 1,
      evidenceRecords: fixed.evidence.length,
    });
    expect(overview.riskCalibration.filter((row) => row.releases > 0)).toEqual([
      { band: fixed.risk!.band, releases: 1, withOutcome: 1, incidents: 1, incidentRate: 100 },
    ]);

    const { organizationId } = stage.owner;
    const log = await AuditLog.find({ organizationId }).sort({ seq: 1 }).lean();
    const ofPeople = log.filter((entry) => entry.actor.type === 'user');
    expect(ofPeople.map((entry) => [entry.action, entry.actor.name])).toEqual([
      ['analysis.requested', 'dev'],
      ['analysis.requested', 'dev'],
      ['approval.recorded', 'rea'],
      ['pull_request.closed', 'dev'],
      ['release.created', 'dev'],
      ['release.outcome_recorded', 'rea'],
    ]);
    expect(await verifyAuditChain(organizationId)).toMatchObject({ valid: true });
  });

  it('loses its override when the other repository starts to read another removed field', async () => {
    await connect('local');
    // The branch also drops the plan, which the web app does not show yet.
    const PLAN = "plan: 'free' | 'pro';";
    source
      .addCommit(
        API,
        sha('breaking'),
        without(code.breaking, {
          'src/services/userService.ts': [PLAN, 'plan: normalizePlan(doc.plan),'],
        }),
        [BRANCH],
      )
      .addCommit(
        WEB,
        sha('web'),
        without(code.web, {
          'src/api/users.ts': [PLAN],
          'src/components/UserCard.tsx': [
            "<p>{user.plan === 'pro' ? 'Pro plan' : 'Free plan'}</p>",
          ],
        }),
        ['main'],
      );
    const id = await analyse(BY_BRANCH);
    const known = failed(await reportOf(id)).map((e) => e.key);
    expect(known).toHaveLength(2);
    await override(id, sha('breaking'));

    // Nothing has changed, so the same problems are found again, and they have been accepted.
    expect((await rerun(id)).approvalState).toMatchObject({
      validApprovals: 1,
      approvedForRelease: true,
    });

    source.addCommit(WEB, sha('web with plans'), code.web, ['main']);
    const now = await rerun(id);
    expect(failed(now).map((e) => e.key)).toEqual(known);
    expect(JSON.stringify(failed(now)[0]!.details.findings)).toContain('"field":"plan"');
    expect(now.approvalState).toMatchObject({ validApprovals: 0, approvedForRelease: false });
    expect(now.approvalState.reason).toMatch(/^The override by ada does not cover/);
  });

  it('loses its override when another test fails', async () => {
    await connect('local');
    source.addCommit(API, sha('fixed'), code.fixed, [BRANCH]);
    const failing =
      (...names: string[]) =>
      (input: RunnerDispatchInput) => {
        const results = passingResults(input);
        const unitTests = results.checks.find((check) => check.kind === 'unit_tests')!;
        const failures = names.map((name) => ({ file: 'test/users.test.ts', name, message: 'No' }));
        Object.assign(unitTests, {
          status: 'failed',
          exitCode: 1,
          tests: { total: 3, passed: 3 - names.length, failed: names.length, skipped: 0, failures },
        });
        return results;
      };
    fakes.localRunner.resultFactory = failing('sorts by name');
    const id = await analyse(BY_BRANCH);
    expect((await reportOf(id)).risk?.decision).toBe('BLOCKED');
    await override(id, sha('fixed'));
    expect((await rerun(id)).approvalState.approvedForRelease).toBe(true);

    fakes.localRunner.resultFactory = failing('sorts by name', 'limits the list');
    const worse = await rerun(id);
    expect(failed(worse).map((e) => e.key)).toEqual([`runner:${API}:unit_tests`]);
    expect(worse.approvalState.approvedForRelease).toBe(false);

    fakes.localRunner.resultFactory = passingResults;
    const good = await rerun(id);
    expect(good.risk?.decision).toBe('READY_WITH_WARNINGS');
    expect(good.approvalState).toMatchObject({ validApprovals: 1, approvedForRelease: true });
  });
});

describe('a pull request on GitHub', () => {
  afterAll(() => setConfigForTests({ GITHUB_TOKEN: undefined }));

  it('gets its release although the webhook about the merge never arrived', async () => {
    await connect('github');
    setConfigForTests({ GITHUB_TOKEN: 'not-a-real-token' });
    source.addCommit(API, sha('fixed'), code.fixed, [BRANCH]);
    const onGithub = {
      number: 184,
      title: 'Rename name to fullName',
      headSha: sha('fixed'),
      headBranch: BRANCH,
      baseSha: sha('main'),
      createdAt: new Date(Date.now() - 3_600_000).toISOString(),
      updatedAt: new Date(Date.now() - 1_800_000).toISOString(),
    };
    fakes.github.addPullRequest(API, onGithub);
    const id = await analyse({ number: 184 });
    expect((await reportOf(id)).risk?.decision).toBe('READY_WITH_WARNINGS');
    const approval = { action: 'approve', headSha: sha('fixed') };
    await post(people.rea, `${PULLS}/${id}/approvals`, approval, 201);
    await work();

    const mergedAt = new Date(Date.now() - 60_000).toISOString();
    fakes.github.addPullRequest(API, {
      ...onGithub,
      state: 'merged',
      updatedAt: mergedAt,
      closedAt: mergedAt,
      mergedAt,
      mergeSha: sha('merged'),
    });
    source.addCommit(API, sha('merged'), code.fixed, ['main']);
    const refusal = await post(people.dev, `${PULLS}/${id}/rerun`, {}, 409);
    expect(refusal.error.message).toMatch(/merged/);
    await work();

    const { items } = await get<{ items: ReleaseDTO[] }>('/api/v1/releases');
    expect(items).toMatchObject([
      {
        pullRequestId: id,
        mergeSha: sha('merged'),
        mergedAt,
        decisionAtMerge: 'READY_WITH_WARNINGS',
        approvedForRelease: true,
      },
    ]);
    const closing = await AuditLog.findOne({ action: 'pull_request.closed' }).lean();
    expect(closing!.actor.type).toBe('system');
  });
});
