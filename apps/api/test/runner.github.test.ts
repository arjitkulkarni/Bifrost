import { beforeEach, describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type { RunnerRequest, RunnerResults } from '@bifrost/shared';
import { PermanentJobError } from '../src/jobs/types';
import { unprocessable, upstreamError } from '../src/lib/errors';
import { GitHubActionsRunner } from '../src/providers/runners/githubActionsRunner';
import type { RunnerDispatchInput, WorkflowRunInfo } from '../src/providers/types';
import type { Fakes } from './fakes';
import { requestFor } from './runner.helpers';
import { resetFakes } from './setup';

/** Nothing here talks to GitHub. What its API really answers is only known from its documentation. */

const HEAD = 'a'.repeat(40);
const MAIN = 'b'.repeat(40);
const CORRELATION = '6f1c0c6e-7d0b-4b5a-9d0e-0a51c8f2b7aa';
const FILE = 'bifrost-results.json';

const runner = new GitHubActionsRunner({ pauseMs: 1 });
let fakes: Fakes;
beforeEach(() => {
  fakes = resetFakes();
});

const request: RunnerRequest = requestFor(HEAD, [
  { kind: 'typecheck', command: 'npm run typecheck' },
  { kind: 'unit_tests', command: 'npm test', testFiles: ['tests/user.test.ts'] },
]);

function inputFor(change: Partial<RunnerDispatchInput> = {}): RunnerDispatchInput {
  return {
    runId: request.runId,
    correlationId: CORRELATION,
    headRef: 'feature/rename',
    headSha: HEAD,
    workflowFile: 'bifrost-validate.yml',
    request,
    repo: {
      provider: 'github',
      repoKey: 'acme/customer-api',
      fullName: 'acme/customer-api',
      owner: 'acme',
      name: 'customer-api',
      defaultBranch: 'main',
      token: 'token-of-a-test',
    },
    ...change,
  };
}

const workflowRun = (change: Partial<WorkflowRunInfo> = {}): WorkflowRunInfo => ({
  id: 71,
  name: 'Bifröst validation',
  displayTitle: `Bifröst validation ${CORRELATION}`,
  status: 'completed',
  conclusion: 'success',
  headSha: MAIN,
  htmlUrl: 'https://github.com/acme/customer-api/actions/runs/71',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...change,
});

const results = (change: Partial<RunnerResults> = {}): RunnerResults => ({
  protocolVersion: 1,
  runId: request.runId,
  repoKey: request.repoKey,
  headSha: HEAD,
  startedAt: '2026-01-01T00:00:10.000Z',
  finishedAt: '2026-01-01T00:00:20.000Z',
  environment: { runner: 'github-actions', runUrl: 'https://example.test/somewhere-else' },
  checks: [
    {
      checkId: 'check-1',
      kind: 'typecheck',
      category: 'typecheck',
      status: 'passed',
      summary: 'The type check finished without errors.',
    },
  ],
  ...change,
});

const archiveOf = (content: unknown, name = FILE) =>
  zipSync({ [name]: strToU8(typeof content === 'string' ? content : JSON.stringify(content)) });

/** A finished run with this artifact, and what polling makes of it. */
async function pollArchive(archive: Uint8Array) {
  fakes.github.workflowRuns = [workflowRun()];
  fakes.github.artifacts.set(71, archive);
  return runner.poll(inputFor());
}

/** An error as the gateway reports it. */
const answer = (status: number | undefined, text = 'request failed') =>
  upstreamError('github', `something failed: ${text}`, { status });

const callsOf = (method: string) => fakes.github.calls.filter((call) => call.method === method);

describe('starting the workflow', () => {
  it('starts the configured file on the default branch and passes the request on', async () => {
    expect(await runner.dispatch(inputFor())).toEqual({});
    expect(fakes.github.dispatches).toEqual([
      {
        owner: 'acme',
        name: 'customer-api',
        workflowFile: 'bifrost-validate.yml',
        ref: 'main',
        inputs: { request: JSON.stringify(request), correlationId: CORRELATION },
      },
    ]);
  });

  it('does not start a second run when the job is repeated', async () => {
    fakes.github.workflowRuns = [workflowRun({ status: 'in_progress', conclusion: null })];
    expect(await runner.dispatch(inputFor())).toEqual({
      externalRunId: '71',
      externalRunUrl: 'https://github.com/acme/customer-api/actions/runs/71',
    });
    expect(fakes.github.dispatches).toEqual([]);
  });

  it.each([undefined, 502])('finds the run when the answer got lost (%s)', async (status) => {
    let asked = 0;
    fakes.github.dispatchWorkflow = async () => {
      throw answer(status);
    };
    const find = fakes.github.findWorkflowRun.bind(fakes.github);
    fakes.github.findWorkflowRun = async (...args) => {
      // It takes GitHub a moment until a new run is in the list.
      if (++asked === 4) fakes.github.workflowRuns = [workflowRun({ status: 'queued' })];
      return find(...args);
    };
    expect(await runner.dispatch(inputFor())).toMatchObject({ externalRunId: '71' });
  });

  it('leaves a temporary failure to the job queue', async () => {
    fakes.github.errors.dispatchWorkflow = answer(503);
    const failure = runner.dispatch(inputFor());
    await expect(failure).rejects.toThrow(/request failed/);
    await expect(failure).rejects.not.toBeInstanceOf(PermanentJobError);
  });

  it('does not wait for a run that cannot exist', async () => {
    fakes.github.errors.dispatchWorkflow = answer(403, 'API rate limit exceeded');
    const failure = runner.dispatch(inputFor());
    await expect(failure).rejects.toThrow(/rate limit/);
    await expect(failure).rejects.not.toBeInstanceOf(PermanentJobError);
    expect(callsOf('findWorkflowRun')).toHaveLength(1);
  });

  it.each([
    [401, /did not accept the token .* Connect GitHub again/],
    [403, /Give it the permission "Actions: read and write" .* GitHub says: .*Unexpected inputs/],
    [404, /bifrost-validate\.yml was not found on main .* Copy it there/],
    [422, /refused to start .* GitHub says: .*Unexpected inputs/],
  ])('says what to change when GitHub answers with %s', async (status, text) => {
    for (const method of ['findWorkflowRun', 'dispatchWorkflow'] as const) {
      fakes.github.errors = { [method]: answer(status, 'Unexpected inputs provided') };
      const failure = runner.dispatch(inputFor());
      await expect(failure).rejects.toBeInstanceOf(PermanentJobError);
      await expect(failure).rejects.toThrow(text);
    }
  });

  it('keeps secrets out of what it repeats from GitHub', async () => {
    fakes.github.errors.dispatchWorkflow = answer(422, `bad input ghp_${'x'.repeat(36)}`);
    await expect(runner.dispatch(inputFor())).rejects.toThrow(/bad input \[REDACTED\]/);
  });

  it('needs a token and the name of a workflow file', async () => {
    const repo = { ...inputFor().repo, token: null };
    await expect(runner.dispatch(inputFor({ repo }))).rejects.toThrow(/Connect GitHub/);
    for (const workflowFile of ['../other/dispatch.yml', 'x.yml/../..', '', 'build.sh']) {
      const failure = runner.dispatch(inputFor({ workflowFile }));
      await expect(failure).rejects.toBeInstanceOf(PermanentJobError);
      await expect(failure).rejects.toThrow(/RUNNER_WORKFLOW_FILE/);
    }
    expect(fakes.github.calls).toEqual([]);
  });

  it('leaves out the test files when the request is too long for GitHub', async () => {
    const testFiles = Array.from(
      { length: 2_000 },
      (_, i) => `tests/some/folder/file-${i}.test.ts`,
    );
    const checks = request.checks.map((check) => ({ ...check, testFiles }));
    await runner.dispatch(inputFor({ request: { ...request, checks } }));
    const sent = JSON.parse(fakes.github.dispatches[0]!.inputs.request!) as RunnerRequest;
    expect(sent.checks).toEqual(request.checks.map(({ testFiles: _, ...check }) => check));
  });

  it('refuses commands that are too long for GitHub', async () => {
    const checks = [{ ...request.checks[0]!, command: `npm test ${'x'.repeat(70_000)}` }];
    const failure = runner.dispatch(inputFor({ request: { ...request, checks } }));
    await expect(failure).rejects.toBeInstanceOf(PermanentJobError);
    expect(fakes.github.dispatches).toEqual([]);
  });
});

describe('waiting for the run', () => {
  it('waits while the run has not appeared, is queued or at work', async () => {
    expect(await runner.poll(inputFor())).toEqual({ state: 'pending' });
    for (const status of ['queued', 'in_progress', 'waiting']) {
      fakes.github.workflowRuns = [workflowRun({ status, conclusion: null })];
      expect(await runner.poll(inputFor())).toEqual({
        state: 'pending',
        externalRunId: '71',
        externalRunUrl: 'https://github.com/acme/customer-api/actions/runs/71',
      });
    }
    expect(callsOf('downloadRunArtifact')).toEqual([]);
  });

  it('returns the results with the address that GitHub gives', async () => {
    expect(await pollArchive(archiveOf({ ...results(), complete: true }))).toEqual({
      state: 'completed',
      externalRunId: '71',
      externalRunUrl: 'https://github.com/acme/customer-api/actions/runs/71',
      results: {
        ...results(),
        environment: {
          runner: 'github-actions',
          runUrl: 'https://github.com/acme/customer-api/actions/runs/71',
        },
      },
    });
  });

  it('asks for a run by its id when that is known', async () => {
    fakes.github.workflowRuns = [workflowRun({ id: 70 }), workflowRun()];
    fakes.github.artifacts.set(71, archiveOf(results()));
    const result = await runner.poll({ ...inputFor(), externalRunId: '71' });
    expect(result).toMatchObject({ state: 'completed', externalRunId: '71' });
    expect(callsOf('findWorkflowRun')).toEqual([]);
  });

  it('refuses a run of another validation', async () => {
    fakes.github.workflowRuns = [workflowRun({ displayTitle: 'Bifröst validation other' })];
    fakes.github.artifacts.set(71, archiveOf(results()));
    expect(await runner.poll({ ...inputFor(), externalRunId: '71' })).toMatchObject({
      state: 'failed',
      error: expect.stringContaining('belongs to another validation'),
    });
  });

  it('refuses a run of the workflow on another branch, where it could have been changed', async () => {
    fakes.githubSource.setMergeBase('acme/customer-api', HEAD, 'main', MAIN);
    fakes.github.workflowRuns = [workflowRun({ headSha: HEAD })];
    fakes.github.artifacts.set(71, archiveOf(results()));
    expect(await runner.poll(inputFor())).toMatchObject({
      state: 'failed',
      error: expect.stringContaining('was not started from main'),
    });
    expect(callsOf('downloadRunArtifact')).toEqual([]);
  });

  it('takes an artifact that appears late', async () => {
    const download = fakes.github.downloadRunArtifact.bind(fakes.github);
    fakes.github.workflowRuns = [workflowRun()];
    fakes.github.downloadRunArtifact = async (...args) => {
      if (callsOf('downloadRunArtifact').length === 2) {
        fakes.github.artifacts.set(71, archiveOf(results()));
      }
      return download(...args);
    };
    expect(await runner.poll(inputFor())).toMatchObject({ state: 'completed' });
    expect(callsOf('downloadRunArtifact')).toHaveLength(3);
  });

  it('uses the results of a run that did not get to its end', async () => {
    fakes.github.workflowRuns = [workflowRun({ conclusion: 'cancelled' })];
    fakes.github.artifacts.set(71, archiveOf(results()));
    expect(await runner.poll(inputFor())).toMatchObject({ state: 'completed' });
  });

  it.each([
    ['success', /left no artifact bifrost-results\. Compare .*bifrost-validate\.yml on main/, 5],
    ['cancelled', /was cancelled before it handed over results/, 1],
    ['timed_out', /took too long .* before it handed over results/, 1],
    ['failure', /failed before it handed over results\. Open it on GitHub/, 1],
    ['something new', /ended before it handed over results/, 1],
  ])('says why a run (%s) has no results', async (conclusion, text, downloads) => {
    fakes.github.workflowRuns = [workflowRun({ conclusion })];
    expect(await runner.poll(inputFor())).toEqual({
      state: 'failed',
      error: expect.stringMatching(text) as string,
      externalRunId: '71',
      externalRunUrl: 'https://github.com/acme/customer-api/actions/runs/71',
    });
    expect(callsOf('downloadRunArtifact')).toHaveLength(downloads);
  });

  it('goes on waiting while GitHub does not answer', async () => {
    fakes.github.workflowRuns = [workflowRun()];
    for (const status of [undefined, 500, 503, 429]) {
      for (const method of ['findWorkflowRun', 'downloadRunArtifact'] as const) {
        fakes.github.errors = { [method]: answer(status) };
        expect(await runner.poll(inputFor())).toMatchObject({ state: 'pending' });
      }
    }
  });

  it('stops waiting when the answer will not change', async () => {
    const poll = (change = {}) => runner.poll({ ...inputFor(change), externalRunId: '71' });
    fakes.github.errors.getWorkflowRun = answer(401);
    expect(await poll()).toEqual({
      state: 'failed',
      error: expect.stringContaining('did not accept the token') as string,
      externalRunId: '71',
    });
    fakes.github.errors.getWorkflowRun = answer(404);
    expect(await poll()).toMatchObject({ error: expect.stringContaining('was deleted') });
    const repo = { ...inputFor().repo, token: null };
    expect(await poll({ repo })).toMatchObject({
      error: expect.stringContaining('No GitHub token'),
    });
  });

  it('ends with the link to the run when its artifact is too large to be loaded', async () => {
    fakes.github.workflowRuns = [workflowRun()];
    fakes.github.errors.downloadRunArtifact = unprocessable(
      'Artifact bifrost-results is too large',
    );
    expect(await runner.poll(inputFor())).toEqual({
      state: 'failed',
      error: 'Artifact bifrost-results is too large',
      externalRunId: '71',
      externalRunUrl: 'https://github.com/acme/customer-api/actions/runs/71',
    });
  });

  it('does not hide an error of the program itself', async () => {
    fakes.github.errors.findWorkflowRun = new TypeError('x is not a function');
    await expect(runner.poll(inputFor())).rejects.toThrow(TypeError);
  });
});

describe('what may be in the artifact', () => {
  /** Writes another unpacked size into the headers of an archive with one entry. */
  function claimSize(archive: Uint8Array, size: number): Uint8Array {
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
    const directory = view.getUint32(archive.byteLength - 6, true);
    view.setUint32(22, size, true);
    view.setUint32(directory + 24, size, true);
    return archive;
  }

  it.each<[string, () => Uint8Array, RegExp]>([
    ['nothing', () => zipSync({}), /does not contain exactly one file/],
    [
      'another file',
      () => archiveOf(results(), 'results.json'),
      /does not contain bifrost-results/,
    ],
    ['a path', () => archiveOf(results(), `../${FILE}`), /does not contain bifrost-results/],
    [
      'another file beside it',
      () => zipSync({ [FILE]: strToU8(JSON.stringify(results())), 'extra.txt': strToU8('x') }),
      /does not contain exactly one file/,
    ],
    ['no archive', () => strToU8('<html>not found</html>'), /is not a valid archive/],
    ['an empty file', () => new Uint8Array(), /is not a valid archive/],
    ['half an archive', () => archiveOf(results()).slice(0, 200), /is not a valid archive/],
    ['a huge archive', () => new Uint8Array(3 * 1024 * 1024), /far larger than results can be/],
    ['too much content', () => archiveOf(' '.repeat(6 * 1024 * 1024)), /its content is too large/],
    ['a bomb', () => archiveOf(' '.repeat(4 * 1024 * 1024)), /unpacks to far more than its size/],
    [
      'a bomb that claims to be small',
      () => claimSize(archiveOf(' '.repeat(50 * 1024 * 1024)), 400),
      /it is damaged/,
    ],
    ['a wrong size', () => claimSize(archiveOf(results()), 10), /it is damaged/],
    ['no text', () => zipSync({ [FILE]: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]) }), /is not text/],
    ['no JSON', () => archiveOf('{"runId": '), /are not valid JSON/],
    ['another form', () => archiveOf({ ...results(), checks: {} }), /first problem: checks/],
    ['no object', () => archiveOf('[]'), /do not have the expected form/],
    ['null', () => archiveOf('null'), /do not have the expected form/],
    ['another version', () => archiveOf({ ...results(), protocolVersion: 2 }), /protocolVersion/],
    [
      'a status that does not exist',
      () => archiveOf({ ...results(), checks: [{ ...results().checks[0], status: 'great' }] }),
      /first problem: checks\.0\.status/,
    ],
    [
      'a million checks',
      () => archiveOf({ ...results(), checks: Array(1_000_000).fill(0) }),
      /unpacks to far more|far more entries than expected/,
    ],
    [
      'many entries of nothing',
      () => archiveOf({ ...results(), checks: Array(5_000).fill(0) }),
      /far more entries than expected/,
    ],
    [
      'two answers for one check',
      () => archiveOf({ ...results(), checks: [results().checks[0], results().checks[0]] }),
      /two answers for the same check/,
    ],
    ['another run', () => archiveOf(results({ runId: 'run-0' })), /another run, because runId/],
    [
      'another repository',
      () => archiveOf(results({ repoKey: 'acme/customer-web' })),
      /another run, because repoKey/,
    ],
    ['another commit', () => archiveOf(results({ headSha: MAIN })), /another run, because headSha/],
  ])('refuses %s', async (_what, archive, text) => {
    const content = archive();
    const started = performance.now();
    expect(await pollArchive(content)).toEqual({
      state: 'failed',
      error: expect.stringMatching(text) as string,
      externalRunId: '71',
      externalRunUrl: 'https://github.com/acme/customer-api/actions/runs/71',
    });
    // While an archive is being unpacked, the API answers nobody.
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('reads an archive that is stored without compression', async () => {
    const archive = zipSync({ [FILE]: [strToU8(JSON.stringify(results())), { level: 0 }] });
    expect(await pollArchive(archive)).toMatchObject({ state: 'completed' });
  });

  it('reads long results that repeat themselves', async () => {
    const message = 'Expected values to be strictly equal:\n'.repeat(50);
    const failures = Array.from({ length: 50 }, (_, i) => ({ name: `test ${i}`, message }));
    const tests = { total: 50, passed: 0, failed: 50, skipped: 0, failures };
    const checks = request.checks.map((check) => ({
      ...results().checks[0]!,
      checkId: check.checkId,
      tests,
    }));
    const result = await pollArchive(archiveOf(results({ checks })));
    expect(result).toMatchObject({ state: 'completed', results: { checks } });
  });
});
