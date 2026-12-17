import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { Component, Repository } from '../src/db/models';
import { requestGraphSync, requestReassessment } from '../src/modules/pipeline/service';
import { client, createProjectFixture, createRepositoryFixture, resetDatabase } from './helpers';
import { resetFakes } from './setup';
import { auditEntries, componentDto, createComponentRow, people } from './projects.support';

vi.mock('../src/modules/pipeline/service');

async function setUp() {
  const team = await people();
  const project = await createProjectFixture(team.owner);
  const repository = await createRepositoryFixture(team.owner, project._id, {
    fullName: 'acme/api',
  });
  const raw = { components: [{ id: 'api', criticality: 'high' }] };
  await Repository.updateOne({ _id: repository._id }, { $set: { 'config.raw': raw } });
  const base = `/api/v1/projects/${String(project._id)}/components`;
  const input = {
    repositoryId: String(repository._id),
    componentKey: 'billing',
    name: 'Billing',
    kind: 'service',
    paths: ['src/billing/**'],
  };
  return { ...team, project, repository, base, input };
}

const storedComponent = (id: unknown) =>
  Component.findById(id as string)
    .lean()
    .orFail();

beforeEach(async () => {
  resetFakes();
  vi.resetAllMocks();
  await resetDatabase();
});

describe('components added by hand', () => {
  it('are stored with their node id and change the graph and the decisions', async () => {
    const { admin, project, repository, base, input } = await setUp();
    const paths = [' src/billing/** ', 'src/billing/**', 'src/tax.ts'];
    const res = await client(admin).post(base, { ...input, paths, criticality: 'critical' });
    expect(res.status).toBe(201);
    expect(componentDto.parse(res.body)).toEqual({
      id: expect.any(String),
      projectId: String(project._id),
      repositoryId: String(repository._id),
      repoKey: 'acme/api',
      componentKey: 'billing',
      nodeId: 'component:acme/api:billing',
      name: 'Billing',
      kind: 'service',
      paths: ['src/billing/**', 'src/tax.ts'],
      criticality: 'critical',
      source: 'manual',
    });
    expect(requestGraphSync).toHaveBeenCalledExactlyOnceWith(String(project._id));
    expect(requestReassessment).toHaveBeenCalledExactlyOnceWith(String(project._id));
    const entries = await auditEntries(admin);
    expect(entries.map((e) => [e.action, e.target, e.metadata])).toEqual([
      [
        'component.created',
        { type: 'component', id: res.body.id },
        { component: 'billing', repository: 'acme/api', criticality: 'critical' },
      ],
    ]);
    expect((await client(admin).post(base, { ...input, componentKey: 'b2' })).body).toMatchObject({
      criticality: 'medium',
    });
  });

  it.each([
    ['an absolute path', ['/src/**'], 'relative'],
    ['a drive', ['C:/src/**'], 'relative'],
    ['backslashes', ['src\\billing'], 'forward slashes'],
    ['a way out of the repository', ['../other/**'], 'must not leave'],
    ['a pattern that could take for ever', ['+(+(a))+(b)'], 'too complex'],
    ['too many stars', ['*a*b*c*d*e*f*g*h*i*j*k*l*m*'], 'too complex'],
    ['a pattern that is too long', [`src/${'x'.repeat(300)}`], 'longer than'],
  ])('refuse %s', async (_what, paths, text) => {
    const { admin, base, input } = await setUp();
    const res = await client(admin).post(base, { ...input, paths });
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].path).toBe('paths');
    expect(res.body.error.details[0].message).toContain(text);
    expect(await Component.countDocuments()).toBe(0);
  });

  it('refuse other invalid input', async () => {
    const { admin, base, input } = await setUp();
    const invalid = [
      { componentKey: 'Not A Key' },
      { name: ' ' },
      { kind: 'spaceship' },
      { paths: [] },
      { criticality: 'urgent' },
      { repositoryId: 'x' },
    ];
    for (const change of invalid) {
      expect((await client(admin).post(base, { ...input, ...change })).status).toBe(400);
    }
  });

  it('need a repository of the same project', async () => {
    const { admin, owner, stranger, base, input } = await setUp();
    const sibling = await createProjectFixture(owner, 'Sibling');
    const theirs = await createProjectFixture(stranger, 'Theirs');
    const rows = await Promise.all([
      createRepositoryFixture(owner, sibling._id, { fullName: 'acme/sibling' }),
      createRepositoryFixture(stranger, theirs._id, { fullName: 'acme/api' }),
    ]);
    const ids = [...rows.map((row) => row._id), new Types.ObjectId()].map(String);
    for (const repositoryId of ids) {
      const res = await client(admin).post(base, { ...input, repositoryId });
      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Repository not found');
    }
  });

  it('have a key of their own', async () => {
    const { admin, repository, base, input } = await setUp();
    await createComponentRow(repository, { componentKey: 'api' });
    await client(admin).post(base, input).expect(201);
    const twice = await client(admin).post(base, input);
    expect(twice.status).toBe(409);
    expect(twice.body.error.message).toContain('already has a component "billing"');
    const declared = await client(admin).post(base, { ...input, componentKey: 'api' });
    expect(declared.status).toBe(409);
    expect(declared.body.error.message).toContain('declared in bifrost.config.json');
  });

  it('can be edited completely', async () => {
    const { admin, project, repository, base, input } = await setUp();
    await createComponentRow(repository, { componentKey: 'taken', source: 'manual' });
    const { body } = await client(admin).post(base, { ...input, criticality: 'critical' });
    vi.clearAllMocks();
    const url = `${base}/${body.id}`;

    // Editing one field leaves the others alone, above all the criticality.
    const renamed = await client(admin).patch(url, { name: 'Invoices', paths: input.paths });
    expect(renamed.status).toBe(200);
    expect(componentDto.parse(renamed.body)).toEqual({ ...body, name: 'Invoices' });
    expect(requestGraphSync).toHaveBeenCalledExactlyOnceWith(String(project._id));
    expect(requestReassessment).not.toHaveBeenCalled();

    const moved = await client(admin).patch(url, { componentKey: 'invoices', criticality: 'low' });
    expect(moved.body).toMatchObject({
      componentKey: 'invoices',
      nodeId: 'component:acme/api:invoices',
      criticality: 'low',
    });
    expect(requestReassessment).toHaveBeenCalledExactlyOnceWith(String(project._id));

    expect((await client(admin).patch(url, { componentKey: 'taken' })).status).toBe(409);
    expect((await client(admin).patch(url, { paths: ['../x'] })).status).toBe(400);
    expect((await client(admin).patch(url, { name: 'Invoices' })).status).toBe(200);
    const entries = await auditEntries(admin, 'component.updated');
    expect(entries.map((e) => e.metadata)).toEqual([
      { component: 'billing', repository: 'acme/api', changed: ['name'] },
      {
        component: 'invoices',
        repository: 'acme/api',
        changed: ['componentKey', 'criticality'],
        previousKey: 'billing',
        criticality: 'low',
      },
    ]);
  });

  it('can be removed', async () => {
    const { admin, project, base, input } = await setUp();
    const { body } = await client(admin).post(base, input);
    vi.clearAllMocks();
    const res = await client(admin).delete(`${base}/${body.id}`);
    expect([res.status, res.text]).toEqual([204, '']);
    expect(await Component.countDocuments()).toBe(0);
    expect(requestGraphSync).toHaveBeenCalledExactlyOnceWith(String(project._id));
    const [entry] = await auditEntries(admin, 'component.deleted');
    expect(entry?.metadata).toEqual({ component: 'billing', repository: 'acme/api' });
    expect((await client(admin).delete(`${base}/${body.id}`)).status).toBe(404);
  });

  it('are recorded as removed even when their repository was disconnected just before', async () => {
    const { admin, repository, base } = await setUp();
    const row = await createComponentRow(repository, { componentKey: 'own', source: 'manual' });
    await Repository.deleteOne({ _id: repository._id });
    expect((await client(admin).delete(`${base}/${String(row._id)}`)).status).toBe(204);
    expect(await Component.countDocuments()).toBe(0);
    const [entry] = await auditEntries(admin, 'component.deleted');
    expect(entry?.metadata).toEqual({ component: 'own', repository: 'acme/api' });
  });
});

describe('components of the config file', () => {
  it('take another criticality, which is remembered as a decision of a person', async () => {
    const { admin, project, repository, base } = await setUp();
    const row = await createComponentRow(repository, {
      componentKey: 'api',
      name: 'Public API',
      criticality: 'high',
    });
    const url = `${base}/${String(row._id)}`;
    // A form sends every field; only one of them is different.
    const form = { componentKey: 'api', name: 'Public API', kind: 'service', paths: ['src/**'] };
    const res = await client(admin).patch(url, { ...form, criticality: 'critical' });
    expect(res.status).toBe(200);
    expect(componentDto.parse(res.body)).toMatchObject({
      criticality: 'critical',
      source: 'config',
    });
    expect((await storedComponent(row._id)).criticalityOverridden).toBe(true);
    expect(requestReassessment).toHaveBeenCalledExactlyOnceWith(String(project._id));
    expect(requestGraphSync).not.toHaveBeenCalled();
    const [entry] = await auditEntries(admin, 'component.updated');
    expect(entry?.metadata).toEqual({
      component: 'api',
      repository: 'acme/api',
      changed: ['criticality'],
      criticality: 'critical',
    });

    // Back to what the file says: from now on the file decides again.
    await client(admin).patch(url, { criticality: 'high' }).expect(200);
    expect(await storedComponent(row._id)).toMatchObject({
      criticality: 'high',
      criticalityOverridden: false,
    });
  });

  it('point to the file for everything else', async () => {
    const { admin, repository, base } = await setUp();
    const row = await createComponentRow(repository, { componentKey: 'api', name: 'API' });
    const url = `${base}/${String(row._id)}`;
    const res = await client(admin).patch(url, {
      name: 'Other',
      paths: ['lib/**'],
      criticality: 'low',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe(
      '"API" is declared in bifrost.config.json. Change its name, its paths there; only its criticality can be set here.',
    );
    expect(res.body.error.details).toEqual({ fields: ['name', 'paths'] });
    expect(await storedComponent(row._id)).toMatchObject({ name: 'API', criticality: 'medium' });

    const removed = await client(admin).delete(url);
    expect(removed.status).toBe(409);
    expect(removed.body.error.message).toContain('Remove it there');
    expect(await Component.countDocuments()).toBe(1);
    expect(await auditEntries(admin)).toEqual([]);
    expect(requestReassessment).not.toHaveBeenCalled();
  });
});

describe('roles and organisations', () => {
  it('everybody reads, only administrators change', async () => {
    const { admin, reviewer, developer, viewer, repository, base, input } = await setUp();
    const own = await createComponentRow(repository, { componentKey: 'own', source: 'manual' });
    await createComponentRow(repository, { componentKey: 'api' });
    const url = `${base}/${String(own._id)}`;
    for (const person of [viewer, developer, reviewer]) {
      const list = await client(person).get(base);
      expect(list.status).toBe(200);
      expect(list.body.map((c: unknown) => componentDto.parse(c).name)).toEqual(['api', 'own']);
      expect((await client(person).post(base, input)).status).toBe(403);
      expect((await client(person).patch(url, { name: 'No' })).status).toBe(403);
      expect((await client(person).delete(url)).status).toBe(403);
    }
    expect((await client(admin).patch(url, { name: 'Yes' })).status).toBe(200);
  });

  it('hides components of other organisations and projects', async () => {
    const { owner, stranger, repository, base, input } = await setUp();
    const row = await createComponentRow(repository, { componentKey: 'own', source: 'manual' });
    const sibling = await createProjectFixture(owner, 'Sibling');
    const theirs = client(stranger);
    expect((await theirs.get(base)).status).toBe(404);
    expect((await theirs.post(base, input)).status).toBe(404);
    const id = String(row._id);
    const wrongProject = `/api/v1/projects/${String(sibling._id)}/components/${id}`;
    for (const [api, url] of [
      [theirs, `${base}/${id}`],
      [client(owner), wrongProject],
      [client(owner), `${base}/${String(new Types.ObjectId())}`],
      [client(owner), `${base}/not-an-id`],
    ] as const) {
      expect((await api.patch(url, { name: 'Mine' })).status).toBe(404);
      expect((await api.delete(url)).status).toBe(404);
    }
    expect((await storedComponent(row._id)).name).toBe('own');
  });
});
