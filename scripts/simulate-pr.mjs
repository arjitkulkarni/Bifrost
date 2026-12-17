#!/usr/bin/env node
/**
 * The life of one pull request, from blocked to released, through the REST API.
 *
 *   npm run dev:demo            in one terminal
 *   npm run demo:simulate       in another one
 *
 * It creates an account and two repositories of its own, renames a field that the other repository
 * reads, pushes a compatible version, approves it, reports the merge and records the outcome.
 * Nothing is prepared or faked: every line printed is an answer of the API. It ends with an error
 * when a decision is not the expected one, so it also serves as an end-to-end test.
 *
 * Options: --api <url> (default http://localhost:4000), --web <url> for the links it prints.
 */
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createClient, until } from './lib/client.mjs';
import { applyDemoFix, createDemoRepositories } from './lib/demo.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BRANCH = 'rename-full-name';
const { values } = parseArgs({
  options: {
    api: { type: 'string', default: 'http://localhost:4000' },
    web: { type: 'string', default: 'http://localhost:5173' },
  },
});

const step = (title) => console.log(`\n${title}`);
const say = (line) => console.log(`  ${line}`);

main().catch((error) => {
  console.error(`\n${explain(error)}`);
  process.exitCode = 1;
});

async function main() {
  const request = createClient(values.api);
  const { features } = await request('GET /meta');
  if (!features.localRepositories)
    throw new Error('This API does not read local repositories. Start it with "npm run dev:demo".');

  step('Creating an account and two repositories');
  const run = randomBytes(3).toString('hex');
  const account = {
    email: `demo-${run}@example.com`,
    password: `Demo-${randomBytes(9).toString('base64url')}1`,
  };
  await request('POST /auth/register', {
    ...account,
    name: 'Robin Vance',
    organizationName: `Acme ${run}`,
  });
  const folder = path.join(ROOT, '.demo', `simulation-${run}`);
  const repositories = createDemoRepositories(folder);
  repositories.forEach(({ fullName, localPath }) => say(`${fullName} in ${localPath}`));

  step('Connecting them');
  const project = await request('POST /projects', { name: 'Customer platform' });
  const list = `/projects/${project.id}/repositories`;
  for (const { fullName, localPath } of repositories)
    await request(`POST ${list}`, { provider: 'local', fullName, localPath });
  const graph = await until(() => readGraph(request, project.id), {
    what: 'the repositories were not read',
  });
  say(`${graph.stats.nodes} parts and ${graph.stats.edges} dependencies found`);

  step(`Analysing the branch ${BRANCH}`);
  const api = (await request(`GET ${list}`)).find((r) => r.fullName === 'acme/customer-api');
  const branch = (await request(`GET ${list}/${api.id}/candidates`)).find(
    (candidate) => candidate.headRef === BRANCH,
  );
  const { id } = await request('POST /pull-requests/analyse', {
    repositoryId: api.id,
    headRef: branch.headRef,
    title: branch.title,
  });
  const blocked = await decision(request, id, branch.headSha);
  print(blocked);
  expect(blocked, ['BLOCKED']);

  step('Pushing a version that keeps the old field, and checking again');
  const fixed = applyDemoFix(folder);
  await request(`POST /pull-requests/${id}/rerun`);
  const ready = await decision(request, id, fixed);
  print(ready);
  expect(ready, ['READY', 'READY_WITH_WARNINGS']);

  step('Approving it');
  await request(`POST /pull-requests/${id}/approvals`, {
    action: 'approve',
    comment: 'The old field stays until the web app has moved.',
    headSha: ready.pullRequest.headSha,
  });
  const { approvalState } = await request(`GET /pull-requests/${id}`);
  say(
    approvalState.approvedForRelease
      ? 'Approved for release'
      : `Not approved for release: ${approvalState.reason}`,
  );

  step('Merging it and recording how the release went');
  await request(`POST /pull-requests/${id}/close`, { merged: true, mergeRef: BRANCH });
  const release = await until(
    async () =>
      (await request(`GET /releases?projectId=${project.id}`)).items.find(
        (r) => r.pullRequestId === id,
      ),
    { what: 'the merge did not create a release', seconds: 60 },
  );
  const recorded = await request(`POST /releases/${release.id}/outcome`, {
    outcome: 'healthy',
    note: 'No errors in the web app after the release.',
  });
  say(`Released as ${release.mergeSha.slice(0, 7)}, outcome: ${recorded.outcome}`);

  step('Checking the audit log');
  const audit = await request('GET /audit/verify');
  say(audit.valid ? `All ${audit.checked} entries are unchanged` : 'The log was changed');
  if (!audit.valid) throw new Error('The audit log does not verify.');

  console.log(`
Look at it in the web app: ${values.web}/app/pull-requests/${id}
  sign in with ${account.email} and ${account.password}`);
}

async function readGraph(request, projectId) {
  const repositories = await request(`GET /projects/${projectId}/repositories`);
  const failed = repositories.find((r) => r.syncError);
  if (failed) throw new Error(`${failed.fullName}: ${failed.syncError}`);
  const graph = await request(`GET /projects/${projectId}/graph`);
  return repositories.every((r) => r.lastSyncedAt) && graph.generatedAt ? graph : null;
}

/** The finished report of exactly this commit. */
function decision(request, id, sha) {
  return until(
    async () => {
      const report = await request(`GET /pull-requests/${id}`);
      const { pipelineState, pipelineError } = report.pullRequest;
      if (pipelineState === 'failed') throw new Error(`The analysis failed: ${pipelineError}`);
      return pipelineState === 'reported' && report.risk?.headSha === sha ? report : null;
    },
    { what: 'there is no decision' },
  );
}

const MARKS = { passed: 'ok', failed: 'FAILED', warning: 'warning', not_run: 'not run' };

function print({ risk, evidence }) {
  say(`${risk.decision}, risk ${risk.score} of 100`);
  for (const { status, title, summary } of evidence) {
    say(`  ${(MARKS[status] ?? status).padEnd(8)} ${title}`);
    if (status === 'failed') say(`           ${summary}`);
  }
}

function expect({ risk }, decisions) {
  if (!decisions.includes(risk.decision))
    throw new Error(`Expected ${decisions.join(' or ')}, but the decision is ${risk.decision}.`);
}

/** Node only says "fetch failed" when nobody listens at the address. */
function explain(error) {
  return error.cause?.code === 'ECONNREFUSED' || error.message === 'fetch failed'
    ? `There is no API at ${values.api}. Start one with "npm run dev:demo".`
    : error.message;
}
