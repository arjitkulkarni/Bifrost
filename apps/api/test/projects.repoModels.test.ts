import { beforeEach, describe, expect, it, vi } from 'vitest';
import { repoConfigSchema } from '@bifrost/shared';
import { Component } from '../src/db/models';
import { setConfigForTests } from '../src/config/env';
import {
  clearModelCache,
  loadRepoModel,
  loadRepository,
  sanitizeConfig,
  sourceFor,
} from '../src/modules/projects/repoModels';
import { createProjectFixture, createRepositoryFixture, loginAs, resetDatabase } from './helpers';
import { fakes, resetFakes } from './setup';
import { TEST_TOKEN, connectGitHub, createComponentRow } from './projects.support';

const component = (id: string, rest: Record<string, unknown> = {}) => ({
  id,
  name: id,
  kind: 'backend',
  paths: [`src/${id}/**`],
  ...rest,
});

const config = (rest: Record<string, unknown> = {}) =>
  JSON.stringify({ components: [component('api')], ...rest });

async function setUp(provider: 'github' | 'local' = 'github') {
  const session = await loginAs('admin');
  const project = await createProjectFixture(session);
  const repository = await createRepositoryFixture(session, project._id, {
    fullName: 'acme/api',
    provider,
  });
  const source = provider === 'github' ? fakes.githubSource : fakes.localSource;
  const snapshots = vi.spyOn(source, 'getSnapshot');
  return { session, repository, source, snapshots };
}

beforeEach(async () => {
  resetFakes();
  clearModelCache();
  setConfigForTests({ GITHUB_TOKEN: undefined });
  await resetDatabase();
});

describe('values that were pasted into the config file', () => {
  it('are cut from every list of variable names', () => {
    const parsed = repoConfigSchema.parse({
      components: [component('api')],
      env: {
        required: ['DATABASE_URL=mongodb://admin:hunter2@db', 'PORT', ' PORT ', '=hunter2'],
        optional: ['API_KEY = sk-live-hunter2', ''],
        environments: {
          production: ['TOKEN=a=b=hunter2', 'PORT'],
          'preview=hunter2': ['PORT=hunter2'],
          '=hunter2': ['PORT'],
        },
      },
    });
    const safe = sanitizeConfig(parsed);
    expect(safe.env).toEqual({
      required: ['DATABASE_URL', 'PORT'],
      optional: ['API_KEY'],
      environments: { production: ['TOKEN', 'PORT'], preview: ['PORT'] },
    });
    expect(safe.components).toEqual(parsed.components);
    expect(JSON.stringify(safe)).not.toContain('hunter2');
    expect(parsed.env.required[0]).toContain('hunter2');
  });

  it('never get into a model', async () => {
    const { repository, source } = await setUp();
    source.addCommit('acme/api', 'sha1', {
      'bifrost.config.json': config({
        env: {
          required: ['DATABASE_URL=hunter2'],
          environments: { production: ['DATABASE_URL=hunter2'] },
        },
      }),
      'src/api/index.ts': 'export const url = process.env.DATABASE_URL;\n',
    });
    for (const manual of [false, true]) {
      if (manual) await createComponentRow(repository, { componentKey: 'own', source: 'manual' });
      const model = await loadRepoModel(repository, 'sha1');
      expect(model.config?.env.required).toEqual(['DATABASE_URL']);
      expect(JSON.stringify(model)).not.toContain('hunter2');
    }
  });

  it('are not repeated in the problems of a broken file', async () => {
    const { repository, source } = await setUp();
    const key = `sk-live-${'a1b2c3d4'.repeat(4)}`;
    source.addCommit('acme/api', 'broken', {
      'bifrost.config.json': `{ "env": { "required": ["API_KEY=${key}" } }`,
    });
    source.addCommit('acme/api', 'wrong', {
      'bifrost.config.json': JSON.stringify({ components: [component('api', { kind: key })] }),
    });
    for (const sha of ['broken', 'wrong']) {
      const { configFile, model } = await loadRepository(repository, sha);
      expect(configFile.status).toBe('invalid');
      expect(configFile.issues.length).toBeGreaterThan(0);
      expect(configFile.config).toBeNull();
      expect(JSON.stringify([configFile, model])).not.toContain(key);
    }
  });
});

describe('the config file', () => {
  const read = async (files: Record<string, string>) => {
    const { repository, source } = await setUp();
    source.addCommit('acme/api', 'sha1', files);
    return (await loadRepository(repository, 'sha1')).configFile;
  };

  it('can be missing', async () => {
    expect(await read({ 'src/a.ts': '' })).toEqual({ status: 'missing', issues: [], config: null });
  });

  it('says where it is broken', async () => {
    const { status, issues } = await read({ 'bifrost.config.json': '{\n  "components": [,]\n}' });
    expect(status).toBe('invalid');
    expect(issues).toEqual([expect.stringMatching(/^The file is not valid JSON/)]);
    const other = await read({ 'bifrost.config.json': JSON.stringify({ components: [] }) });
    expect(other.issues).toEqual([expect.stringContaining('components')]);
  });

  it('is invalid when the engine does not accept a path pattern', async () => {
    const paths = ['+(+(a))+(b)'];
    const file = JSON.stringify({ components: [component('api', { paths })] });
    const { status, issues, config: stored } = await read({ 'bifrost.config.json': file });
    expect(status).toBe('invalid');
    expect(issues.join()).toContain('+(+(a))+(b)');
    expect(stored).toBeNull();
  });

  it('is valid with a note when a component is declared twice', async () => {
    const file = JSON.stringify({ components: [component('api'), component('api')] });
    const { status, issues } = await read({ 'bifrost.config.json': file });
    expect(status).toBe('valid');
    expect(issues).toEqual([expect.stringContaining('"api" is declared more than once')]);
  });

  it('lists a limited number of problems and says how many are left', async () => {
    const components = Array.from({ length: 30 }, (_, i) => component(`Wrong ${i}`));
    const { issues } = await read({ 'bifrost.config.json': JSON.stringify({ components }) });
    expect(issues).toHaveLength(21);
    expect(issues.at(-1)).toBe('and 10 more problems');
  });
});

describe('components added by hand', () => {
  const files = {
    'bifrost.config.json': config(),
    'src/api/index.ts': 'export const a = 1;\n',
    'src/billing/index.ts': 'export const b = 1;\n',
  };
  const ownerOf = (model: Awaited<ReturnType<typeof loadRepoModel>>, file: string) =>
    model.modules.find((module) => module.file === file)?.componentKey;

  it('own their files in the model, and an edit counts at once', async () => {
    const { repository, source, snapshots } = await setUp();
    source.addCommit('acme/api', 'sha1', files);
    const before = await loadRepoModel(repository, 'sha1');
    expect(ownerOf(before, 'src/billing/index.ts')).toBeUndefined();

    const row = await createComponentRow(repository, {
      componentKey: 'billing',
      paths: ['src/billing/**'],
      source: 'manual',
    });
    const after = await loadRepoModel(repository, 'sha1');
    expect(ownerOf(after, 'src/billing/index.ts')).toBe('billing');
    expect(ownerOf(after, 'src/api/index.ts')).toBe('api');

    await Component.updateOne({ _id: row._id }, { $set: { paths: ['src/**'] } });
    const edited = await loadRepoModel(repository, 'sha1');
    expect(ownerOf(edited, 'src/api/index.ts')).toBe('billing');
    expect(snapshots).toHaveBeenCalledTimes(3);
  });

  it('work without a config file', async () => {
    const { repository, source } = await setUp();
    const { 'bifrost.config.json': _file, ...rest } = files;
    source.addCommit('acme/api', 'sha1', rest);
    await createComponentRow(repository, {
      componentKey: 'billing',
      paths: ['src/billing/**'],
      source: 'manual',
    });
    const { model, configFile } = await loadRepository(repository, 'sha1');
    expect(configFile.status).toBe('missing');
    expect(ownerOf(model, 'src/billing/index.ts')).toBe('billing');
  });

  it('win over a component of the file with the same key', async () => {
    const { repository, source } = await setUp();
    source.addCommit('acme/api', 'sha1', files);
    await createComponentRow(repository, {
      componentKey: 'api',
      name: 'Set by hand',
      source: 'manual',
    });
    const { model, replacedComponents } = await loadRepository(repository, 'sha1');
    expect(replacedComponents).toEqual(['api']);
    expect(model.config?.components.map((c) => c.name)).toEqual(['Set by hand']);
  });

  it('do not hide that the file is broken', async () => {
    const { repository, source } = await setUp();
    source.addCommit('acme/api', 'sha1', { ...files, 'bifrost.config.json': '{' });
    await createComponentRow(repository, { componentKey: 'own', source: 'manual' });
    const { model, configFile } = await loadRepository(repository, 'sha1');
    expect(configFile.status).toBe('invalid');
    expect(model.config).toBeNull();
    expect(model.diagnostics.map((d) => d.code)).toContain('config_invalid');
  });
});

describe('remembered models', () => {
  it('are read once per commit, also when two callers ask at the same time', async () => {
    const { repository, source, snapshots } = await setUp();
    source.addCommit('acme/api', 'sha1', { 'src/a.ts': '' });
    const [a, b] = await Promise.all([
      loadRepoModel(repository, 'sha1'),
      loadRepoModel(repository, 'sha1'),
    ]);
    expect(await loadRepoModel(repository, 'sha1')).toBe(a);
    expect(b).toBe(a);
    expect(snapshots).toHaveBeenCalledTimes(1);
  });

  it('are kept apart per repository, also for the same commit', async () => {
    const { session, repository, source, snapshots } = await setUp();
    source.addCommit('acme/api', 'sha1', { 'src/a.ts': '' });
    const twin = await createRepositoryFixture(
      session,
      (await createProjectFixture(session, 'Twin'))._id,
      { fullName: 'acme/api' },
    );
    await loadRepoModel(repository, 'sha1');
    await loadRepoModel(twin, 'sha1');
    expect(snapshots).toHaveBeenCalledTimes(2);
  });

  it('are forgotten when there are more than 24, the one used longest ago first', async () => {
    const { repository, source, snapshots } = await setUp();
    for (let i = 0; i <= 24; i++) source.addCommit('acme/api', `sha${i}`, { 'src/a.ts': '' });
    for (let i = 0; i < 24; i++) await loadRepoModel(repository, `sha${i}`);
    await loadRepoModel(repository, 'sha0');
    await loadRepoModel(repository, 'sha24');
    expect(snapshots).toHaveBeenCalledTimes(25);
    await loadRepoModel(repository, 'sha0');
    expect(snapshots).toHaveBeenCalledTimes(25);
    await loadRepoModel(repository, 'sha1');
    expect(snapshots).toHaveBeenCalledTimes(26);
  });

  it('do not remember a failure', async () => {
    const { repository, source } = await setUp();
    source.addCommit('acme/api', 'sha1', { 'src/a.ts': '' });
    source.unavailable.set('acme/api', new Error('GitHub is down'));
    await expect(loadRepoModel(repository, 'sha1')).rejects.toThrow('GitHub is down');
    source.unavailable.clear();
    await expect(loadRepoModel(repository, 'sha1')).resolves.toMatchObject({ sha: 'sha1' });
  });
});

describe('the source of a repository', () => {
  it('uses the token of the organisation on GitHub and none for a folder', async () => {
    const { session, repository } = await setUp();
    expect((await sourceFor(repository)).ref.token).toBeNull();
    await connectGitHub(session);
    const onGitHub = await sourceFor(repository);
    expect(onGitHub.source.kind).toBe('github');
    expect(onGitHub.ref).toMatchObject({ owner: 'acme', name: 'api', token: TEST_TOKEN });

    const local = await createRepositoryFixture(session, repository.projectId, {
      fullName: 'acme/local',
      provider: 'local',
      localPath: 'C:/code/local',
    });
    const onDisk = await sourceFor(local);
    expect(onDisk.source.kind).toBe('local');
    expect(onDisk.ref).toMatchObject({ localPath: 'C:/code/local', token: null });
  });
});
