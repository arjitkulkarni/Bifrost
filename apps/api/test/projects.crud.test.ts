import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { DEFAULT_RISK_POLICY } from '@bifrost/shared';
import { Project } from '../src/db/models';
import { requestReassessment } from '../src/modules/pipeline/service';
import {
  client,
  createProjectFixture,
  createRepositoryFixture,
  loginAs,
  resetDatabase,
} from './helpers';
import { resetFakes } from './setup';
import {
  auditEntries,
  createComponentRow,
  createPullRequest,
  people,
  projectDto,
  updatedProjectDto,
} from './projects.support';

vi.mock('../src/modules/pipeline/service');

const URL = '/api/v1/projects';

describe('projects', () => {
  beforeEach(async () => {
    resetFakes();
    vi.resetAllMocks();
    await resetDatabase();
  });

  it('creates a project with the default policy and records who did it', async () => {
    const admin = await loginAs('admin', { name: 'Ada Admin' });
    const res = await client(admin).post(URL, {
      name: '  Checkout Platform ',
      description: ' Shop and payment ',
    });
    expect(res.status).toBe(201);
    expect(projectDto.parse(res.body)).toMatchObject({
      name: 'Checkout Platform',
      slug: 'checkout-platform',
      description: 'Shop and payment',
      policy: DEFAULT_RISK_POLICY,
      repositoryCount: 0,
      componentCount: 0,
      openPullRequests: 0,
      lastDecision: null,
    });
    const [entry] = await auditEntries(admin);
    expect(entry).toMatchObject({
      action: 'project.created',
      actor: { type: 'user', id: String(admin.userId), name: 'Ada Admin' },
      target: { type: 'project', id: res.body.id },
      metadata: { name: 'Checkout Platform' },
    });
  });

  it('says what is wrong with the input', async () => {
    const admin = await loginAs('admin');
    const short = await client(admin).post(URL, { name: ' x ' });
    expect(short.status).toBe(400);
    expect(short.body.error.details).toEqual([expect.objectContaining({ path: 'name' })]);
    expect((await client(admin).post(URL, {})).status).toBe(400);
    const long = await client(admin).post(URL, { name: 'ok', description: 'x'.repeat(1001) });
    expect(long.status).toBe(400);
    expect(await Project.countDocuments()).toBe(0);
  });

  it('refuses a second project of the same name, however it is written', async () => {
    const admin = await loginAs('admin');
    await client(admin).post(URL, { name: 'Checkout' }).expect(201);
    const again = await client(admin).post(URL, { name: 'CHECKOUT' });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toBe(
      'A project called "CHECKOUT" already exists. Choose another name.',
    );
    // Another organisation has its own names.
    await client(await loginAs('admin'))
      .post(URL, { name: 'Checkout' })
      .expect(201);
  });

  it('gives different names with the same slug different slugs', async () => {
    const admin = await loginAs('admin');
    const first = await client(admin).post(URL, { name: 'Check out' });
    const second = await client(admin).post(URL, { name: 'Check-out' });
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(first.body.slug).toBe('check-out');
    expect(second.body.slug).not.toBe(first.body.slug);
    const symbols = await client(admin).post(URL, { name: '北欧' });
    expect(symbols.status).toBe(201);
    expect(symbols.body.slug).toBe('project');
  });

  it('creates one project when the same name is sent twice at once', async () => {
    const admin = await loginAs('admin');
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => client(admin).post(URL, { name: 'Twice' })),
    );
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    expect(await Project.countDocuments()).toBe(1);
  });

  it('lists the projects of the organisation by name with their numbers', async () => {
    const { viewer, owner, stranger } = await people();
    const shop = await createProjectFixture(owner, 'shop');
    const admin = await createProjectFixture(owner, 'Admin');
    await createProjectFixture(stranger, 'Somebody else');
    const api = await createRepositoryFixture(owner, shop._id, { fullName: 'acme/api' });
    const web = await createRepositoryFixture(owner, shop._id, { fullName: 'acme/web' });
    await createComponentRow(api, { componentKey: 'api' });
    await createComponentRow(web, { componentKey: 'web' });
    await createComponentRow(web, { componentKey: 'admin' });
    const decided = (decision: 'READY' | 'BLOCKED', at: string) => ({
      decision,
      decidedAt: new Date(at),
    });
    await createPullRequest(owner, api, { latest: decided('READY', '2026-12-02T10:00:00Z') });
    await createPullRequest(owner, web, { latest: decided('BLOCKED', '2026-12-03T10:00:00Z') });
    await createPullRequest(owner, web, {
      githubState: 'merged',
      latest: decided('READY', '2026-12-01T10:00:00Z'),
    });
    await createPullRequest(owner, api, {});

    const res = await client(viewer).get(URL);
    expect(res.status).toBe(200);
    expect(res.body.map((p: unknown) => projectDto.parse(p).name)).toEqual(['Admin', 'shop']);
    expect(res.body[0]).toMatchObject({ id: String(admin._id), lastDecision: null });
    expect(res.body[1]).toMatchObject({
      id: String(shop._id),
      repositoryCount: 2,
      componentCount: 3,
      openPullRequests: 3,
      lastDecision: 'BLOCKED',
    });
  });

  it('changes name and description, and nothing when there is nothing to change', async () => {
    const admin = await loginAs('admin');
    const project = await createProjectFixture(admin, 'Before');
    await createProjectFixture(admin, 'Taken');
    const url = `${URL}/${String(project._id)}`;
    const res = await client(admin).patch(url, { name: 'After', description: 'New text' });
    expect(res.status).toBe(200);
    expect(updatedProjectDto.parse(res.body)).toMatchObject({
      name: 'After',
      description: 'New text',
      slug: project.slug,
      policyImpact: null,
    });
    await client(admin).patch(url, { name: 'After' }).expect(200);
    await client(admin).patch(url, {}).expect(200);
    // The same name in other capitals is a change of this project and no collision with itself.
    expect((await client(admin).patch(url, { name: 'AFTER' })).body.name).toBe('AFTER');
    const taken = await client(admin).patch(url, { name: 'taken' });
    expect(taken.status).toBe(409);
    expect((await client(admin).patch(url, { name: 'x' })).status).toBe(400);

    const entries = await auditEntries(admin, 'project.updated');
    expect(entries.map((e) => e.metadata)).toEqual([
      { name: 'After', changed: ['name', 'description'] },
      { name: 'AFTER', changed: ['name'] },
    ]);
    expect(requestReassessment).not.toHaveBeenCalled();
  });

  it('lets each role do what it may do', async () => {
    const { owner, admin, reviewer, developer, viewer } = await people();
    const project = await createProjectFixture(owner);
    const url = `${URL}/${String(project._id)}`;
    for (const person of [viewer, developer, reviewer]) {
      expect((await client(person).get(URL)).status).toBe(200);
      expect((await client(person).get(url)).status).toBe(200);
      expect((await client(person).post(URL, { name: 'Nope' })).status).toBe(403);
      expect((await client(person).patch(url, { name: 'Nope' })).status).toBe(403);
      expect((await client(person).post(`${url}/policy/preview`, {})).status).toBe(403);
      expect((await client(person).delete(url)).status).toBe(403);
    }
    expect((await client(admin).delete(url)).status).toBe(403);
    expect((await client(null).get(URL)).status).toBe(401);
    expect((await Project.findById(project._id).lean())?.name).toBe('Checkout Platform');
  });

  it('hides projects of other organisations', async () => {
    const { owner, stranger } = await people();
    const project = await createProjectFixture(owner, 'Private');
    const url = `${URL}/${String(project._id)}`;
    const theirs = client(stranger);
    for (const res of [
      await theirs.get(url),
      await theirs.patch(url, { name: 'Mine now' }),
      await theirs.delete(url),
      await theirs.post(`${url}/policy/preview`, { policy: DEFAULT_RISK_POLICY }),
      await theirs.get(`${URL}/${String(new Types.ObjectId())}`),
      await theirs.get(`${URL}/not-an-id`),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Project not found');
    }
    expect((await theirs.get(URL)).body).toEqual([]);
    expect((await Project.findById(project._id).lean())?.name).toBe('Private');
    expect(await auditEntries(stranger)).toEqual([]);
  });
});
