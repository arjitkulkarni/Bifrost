import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Types, type Model } from 'mongoose';
import {
  AiAnalysis,
  Approval,
  AuditLog,
  ChangeAnalysis,
  Component,
  DependencyEdge,
  Deployment,
  EvidenceRecord,
  GraphNode,
  Job,
  Project,
  PullRequest,
  Release,
  Repository,
  RiskAssessment,
  ValidationRun,
  WebhookDelivery,
} from '../src/db/models';
import { backgroundTaskCount, drainBackground } from '../src/lib/background';
import { upstreamError } from '../src/lib/errors';
import { client, createProjectFixture, createRepositoryFixture, resetDatabase } from './helpers';
import { fakes, resetFakes } from './setup';
import { auditEntries, connectGitHub, createPullRequest, people } from './projects.support';

vi.mock('../src/modules/pipeline/service');

type Row = { organizationId: Types.ObjectId; projectId: Types.ObjectId };

/** Collections whose rows carry the project. Only the ids matter here. */
const OWNED: Record<string, { collection: Model<Row>['collection'] }> = {
  AiAnalysis,
  Approval,
  ChangeAnalysis,
  Component,
  DependencyEdge,
  Deployment,
  EvidenceRecord,
  GraphNode,
  PullRequest,
  Release,
  Repository,
  RiskAssessment,
  ValidationRun,
};

const countOwned = async (projectId: Types.ObjectId) => {
  const counts: Record<string, number> = {};
  for (const [name, { collection }] of Object.entries(OWNED)) {
    const count = await collection.countDocuments({ projectId });
    if (count > 0) counts[name] = count;
  }
  return counts;
};

/** A project with at least one row in every collection. */
async function createFullProject(
  session: Awaited<ReturnType<typeof people>>['owner'],
  name: string,
) {
  const project = await createProjectFixture(session, name);
  const { _id: projectId, organizationId } = project;
  const repository = await createRepositoryFixture(session, projectId, {
    fullName: 'acme/api',
    hookId: 70,
    webhookSecret: 'secret',
  });
  await createRepositoryFixture(session, projectId, { fullName: 'acme/web', hookId: 71 });
  await createRepositoryFixture(session, projectId, { fullName: 'acme/tool', provider: 'local' });
  const pull = await createPullRequest(session, repository);
  const refs = { organizationId, projectId, pullRequestId: pull._id };
  const [runId, assessmentId] = [new Types.ObjectId(), new Types.ObjectId()];
  for (const [model, { collection }] of Object.entries(OWNED)) {
    if (model === 'PullRequest' || model === 'Repository') continue;
    const _id =
      model === 'ValidationRun'
        ? runId
        : model === 'RiskAssessment'
          ? assessmentId
          : new Types.ObjectId();
    // Unique indexes need values of their own.
    const unique = { correlationId: String(_id), nodeId: String(_id), edgeId: String(_id) };
    await collection.insertOne({ _id, ...refs, ...unique, validationRunId: runId } as never);
  }
  await WebhookDelivery.create({
    deliveryId: `delivery-${String(projectId)}`,
    event: 'push',
    repositoryId: repository._id,
    organizationId,
    receivedAt: new Date(),
  });
  const payloads: [string, Record<string, unknown>][] = [
    ['graph.sync', { projectId: String(projectId) }],
    ['pr.analyse', { pullRequestId: String(pull._id), headSha: 'x' }],
    ['validation.poll', { validationRunId: String(runId) }],
    ['ai.explain', { assessmentId: String(assessmentId) }],
    ['outbound.deliver', { webhookId: String(new Types.ObjectId()), event: {} }],
  ];
  for (const [type, payload] of payloads) {
    await Job.create({ type, payload, runAt: new Date(), organizationId });
  }
  return { project, repository, pull };
}

beforeEach(async () => {
  resetFakes();
  await resetDatabase();
});

describe('deleting a project', () => {
  it('removes everything below it, the webhooks on GitHub included, and nothing else', async () => {
    const { owner, stranger } = await people();
    await connectGitHub(owner);
    const { project } = await createFullProject(owner, 'Doomed');
    const kept = await createFullProject(owner, 'Kept');
    const theirs = await createFullProject(stranger, 'Theirs');
    const before = await countOwned(kept.project._id);
    expect(Object.keys(before)).toHaveLength(Object.keys(OWNED).length);

    const res = await client(owner).delete(`/api/v1/projects/${String(project._id)}`);

    expect([res.status, res.text]).toEqual([204, '']);
    expect(await countOwned(project._id)).toEqual({});
    expect(await Project.exists({ _id: project._id })).toBeNull();
    expect(await countOwned(kept.project._id)).toEqual(before);
    expect(await countOwned(theirs.project._id)).toEqual(before);
    expect(await WebhookDelivery.countDocuments()).toBe(2);
    const deleted = fakes.github.calls.filter((c) => c.method === 'deleteWebhook');
    expect(deleted.map((c) => c.args)).toEqual([
      ['acme', 'api', 70],
      ['acme', 'web', 71],
    ]);
    // What has happened is still delivered to other systems; nothing else waits for this project.
    const jobs = await Job.find({ organizationId: owner.organizationId }).lean();
    expect(jobs.filter((j) => j.type === 'outbound.deliver')).toHaveLength(2);
    expect(jobs).toHaveLength(6);

    const entries = await auditEntries(owner);
    expect(entries.map((e) => [e.action, e.target, e.metadata])).toEqual([
      ['project.deleted', { type: 'project', id: String(project._id) }, { name: 'Doomed' }],
    ]);
    expect((await client(owner).delete(`/api/v1/projects/${String(project._id)}`)).status).toBe(
      404,
    );
  });

  it.each([
    ['ends', { status: 'succeeded', lockedUntil: null }],
    ['dies with its process', { lockedUntil: new Date(0) }],
  ])('removes what a job still writes before it %s', async (_how, end) => {
    const { owner } = await people();
    const { project, pull } = await createFullProject(owner, 'Doomed');
    const { organizationId } = owner;
    const ref = { organizationId, projectId: project._id };
    const job = await Job.create({
      type: 'pr.analyse',
      payload: { pullRequestId: String(pull._id), headSha: 'x' },
      organizationId,
      status: 'running',
      lockedUntil: new Date(Date.now() + 60_000),
      runAt: new Date(),
    });
    await client(owner)
      .delete(`/api/v1/projects/${String(project._id)}`)
      .expect(204);
    expect(await countOwned(project._id)).toEqual({});

    await ChangeAnalysis.collection.insertOne({ _id: new Types.ObjectId(), ...ref } as never);
    expect(backgroundTaskCount()).toBe(1);
    await Job.updateOne({ _id: job._id }, { $set: end });
    await drainBackground(5_000);
    expect(backgroundTaskCount()).toBe(0);
    expect(await countOwned(project._id)).toEqual({});
  });

  it('keeps the audit entries of the project', async () => {
    const { owner } = await people();
    const created = await client(owner).post('/api/v1/projects', { name: 'Short-lived' });
    await client(owner).delete(`/api/v1/projects/${created.body.id}`).expect(204);
    const entries = await auditEntries(owner);
    expect(entries.map((e) => e.action)).toEqual(['project.created', 'project.deleted']);
    expect(await AuditLog.countDocuments({ 'target.id': created.body.id })).toBe(2);
  });

  it('does not depend on GitHub and names the webhooks that are left', async () => {
    const { owner } = await people();
    await connectGitHub(owner);
    const { project } = await createFullProject(owner, 'Doomed');
    fakes.github.errors.deleteWebhook = upstreamError('github', 'unreachable');
    await client(owner)
      .delete(`/api/v1/projects/${String(project._id)}`)
      .expect(204);
    expect(await countOwned(project._id)).toEqual({});
    const [entry] = await auditEntries(owner);
    expect(entry?.metadata).toEqual({
      name: 'Doomed',
      webhooksLeftOnGitHub: ['acme/api', 'acme/web'],
    });
  });

  it('ends the checks that GitHub shows as pending', async () => {
    const { owner } = await people();
    await connectGitHub(owner);
    const { project, repository } = await createFullProject(owner, 'Doomed');
    const headSha = 'e'.repeat(40);
    await createPullRequest(owner, repository, { headSha, pipelineState: 'validating' });
    await client(owner)
      .delete(`/api/v1/projects/${String(project._id)}`)
      .expect(204);
    expect(fakes.github.statuses.map(({ sha, state }) => [sha, state])).toEqual([
      [headSha, 'error'],
    ]);
    const [entry] = await auditEntries(owner);
    expect(entry?.metadata).toEqual({ name: 'Doomed' });
  });

  it('works without a GitHub token', async () => {
    const { owner } = await people();
    const { project } = await createFullProject(owner, 'Doomed');
    await client(owner)
      .delete(`/api/v1/projects/${String(project._id)}`)
      .expect(204);
    expect(fakes.github.calls).toEqual([]);
    const [entry] = await auditEntries(owner);
    expect(entry?.metadata.webhooksLeftOnGitHub).toEqual(['acme/api', 'acme/web']);
  });

  it('can be finished after a failure in the middle', async () => {
    const { owner } = await people();
    await connectGitHub(owner);
    const { project } = await createFullProject(owner, 'Doomed');
    const url = `/api/v1/projects/${String(project._id)}`;
    const failing = vi.spyOn(PullRequest, 'deleteMany').mockImplementationOnce(() => {
      throw new Error('connection lost');
    });
    expect((await client(owner).delete(url)).status).toBe(500);
    failing.mockRestore();
    expect(await Project.exists({ _id: project._id })).not.toBeNull();
    expect(await auditEntries(owner)).toEqual([]);

    expect((await client(owner).delete(url)).status).toBe(204);
    expect(await countOwned(project._id)).toEqual({});
    expect(await auditEntries(owner)).toHaveLength(1);
  });

  it('is recorded once when it is asked for twice at the same time', async () => {
    const { owner } = await people();
    const { project } = await createFullProject(owner, 'Doomed');
    const url = `/api/v1/projects/${String(project._id)}`;
    const answers = await Promise.all([client(owner).delete(url), client(owner).delete(url)]);
    for (const { status } of answers) expect([204, 404]).toContain(status);
    expect(await auditEntries(owner)).toHaveLength(1);
  });
});
