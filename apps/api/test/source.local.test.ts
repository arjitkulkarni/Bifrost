import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { LocalGitSourceProvider } from '../src/providers/source/localGitSource';
import { inspectLocalRepository } from '../src/providers/source/localRepository';
import { TempGitRepository, git, removeTempFolders, tempFolder } from './source.gitRepository';

const source = new LocalGitSourceProvider();

describe('local git source', () => {
  let repo: TempGitRepository;

  beforeEach(async () => {
    repo = await TempGitRepository.create();
  });
  afterAll(removeTempFolders);

  describe('resolveRef', () => {
    it('finds branches, tags and commits', async () => {
      const first = await repo.commit('first', { 'a.ts': '1' });
      await repo.git('tag', 'v1');
      const second = await repo.commit('second', { 'a.ts': '2' });
      expect(await source.resolveRef(repo.ref(), 'main')).toBe(second);
      expect(await source.resolveRef(repo.ref(), 'v1')).toBe(first);
      expect(await source.resolveRef(repo.ref(), first)).toBe(first);
      expect(await source.resolveRef(repo.ref(), first.slice(0, 10))).toBe(first);
    });

    it('means the branch when a tag has the same name', async () => {
      const first = await repo.commit('first', { 'a.ts': '1' });
      await repo.git('tag', 'main');
      const second = await repo.commit('second', { 'a.ts': '2' });
      expect(await repo.git('rev-parse', 'main')).toBe(first);
      expect(await source.resolveRef(repo.ref(), 'main')).toBe(second);
    });

    it('is not fooled by a branch that is named like a commit', async () => {
      const first = await repo.commit('first', { 'a.ts': '1' });
      const second = await repo.commit('second', { 'a.ts': '2' });
      await repo.git('update-ref', `refs/heads/${first}`, second);
      expect(await source.resolveRef(repo.ref(), first)).toBe(first);
    });

    it('explains an unknown name and refuses what git could read as something else', async () => {
      await repo.commit('first', { 'a.ts': '1' });
      await expect(source.resolveRef(repo.ref(), 'nope')).rejects.toMatchObject({
        status: 422,
        message: 'acme/demo has no branch, tag or commit "nope"',
      });
      await expect(source.resolveRef(repo.ref(), 'f'.repeat(40))).rejects.toMatchObject({
        status: 422,
      });
      for (const ref of [
        '--all',
        'a..b',
        'HEAD:a.ts',
        'HEAD~1',
        'main@{1}',
        'HEAD^{/x}',
        'a b',
        '',
      ]) {
        await expect(source.resolveRef(repo.ref(), ref), ref).rejects.toMatchObject({
          status: 400,
        });
      }
    });
  });

  describe('mergeBase', () => {
    it('is the commit the branch started from, not the tip of the base branch', async () => {
      const fork = await repo.commit('fork', { 'a.ts': '1' });
      await repo.git('switch', '--quiet', '-c', 'feature');
      const head = await repo.commit('work', { 'b.ts': '1' });
      await repo.git('switch', '--quiet', 'main');
      const tip = await repo.commit('later on main', { 'c.ts': '1' });
      expect(await source.mergeBase(repo.ref(), tip, head)).toBe(fork);
      expect(await source.mergeBase(repo.ref(), fork, head)).toBe(fork);
      expect(await source.mergeBase(repo.ref(), head, head)).toBe(head);
    });

    it('says that two commits have no common history', async () => {
      const main = await repo.commit('main', { 'a.ts': '1' });
      await repo.git('switch', '--quiet', '--orphan', 'other');
      const other = await repo.commit('other', { 'b.ts': '1' });
      await expect(source.mergeBase(repo.ref(), main, other)).rejects.toMatchObject({
        status: 422,
        message: expect.stringContaining('have no common history'),
      });
    });

    it('names the reason when a commit does not exist', async () => {
      const main = await repo.commit('main', { 'a.ts': '1' });
      await expect(source.mergeBase(repo.ref(), main, 'f'.repeat(40))).rejects.toMatchObject({
        status: 422,
        message: expect.stringMatching(/^Cannot compare .* in acme\/demo: git merge-base failed: /),
      });
    });

    it('says that a shallow clone lacks the history', async () => {
      await repo.commit('fork', { 'a.ts': '1' });
      await repo.git('switch', '--quiet', '-c', 'feature');
      await repo.commit('work', { 'b.ts': '1' });
      await repo.git('switch', '--quiet', 'main');
      await repo.commit('later', { 'c.ts': '1' });
      const clone = join(await tempFolder(), 'clone');
      const origin = `file:///${repo.path.replace(/\\/g, '/').replace(/^\//, '')}`;
      await repo.git('clone', '--quiet', '--depth=1', '--no-single-branch', origin, clone);
      const shallow = repo.ref({ localPath: clone });
      const [base, head] = await Promise.all(
        ['origin/main', 'origin/feature'].map((name) => git(clone, ['rev-parse', name])),
      );
      await expect(source.mergeBase(shallow, base!, head!)).rejects.toMatchObject({
        status: 422,
        message: expect.stringContaining('git fetch --unshallow'),
      });
    });
  });

  describe('listBranches', () => {
    it('lists branches with their last commit, newest first, and counts what is ahead', async () => {
      await repo.commit('start', { 'a.ts': '1' });
      await repo.git('switch', '--quiet', '-c', 'feature/rename');
      await repo.commit('wip', { 'b.ts': '1' });
      const head = await repo.commit('Rename name to fullName\n\nbody', { 'b.ts': '2' });
      await repo.git('switch', '--quiet', 'main');
      const main = await repo.commit('newest on main', { 'c.ts': '1' });
      await repo.git('branch', 'merged', main);
      const branches = await source.listBranches(repo.ref());
      expect(branches.map((b) => b.name).sort()).toEqual(['feature/rename', 'main', 'merged']);
      expect(branches.at(-1)).toEqual({
        name: 'feature/rename',
        sha: head,
        subject: 'Rename name to fullName',
        author: 'Ada Author',
        committedAt: expect.stringMatching(/^2026-01-01T/),
        ahead: 2,
      });
      expect(
        branches
          .filter((b) => b.ahead === 0)
          .map((b) => b.name)
          .sort(),
      ).toEqual(['main', 'merged']);
    });

    it('keeps the plain name of a branch when a tag has the same one', async () => {
      const sha = await repo.commit('start', { 'a.ts': '1' });
      await repo.git('branch', 'v2');
      await repo.git('tag', 'v2');
      await repo.git('tag', 'main');
      const names = (await source.listBranches(repo.ref())).map((b) => b.name).sort();
      expect(names).toEqual(['main', 'v2']);
      expect((await source.listBranches(repo.ref()))[0]!.sha).toBe(sha);
    });

    it('explains a repository that has lost a commit', async () => {
      await repo.commit('start', { 'a.ts': '1' });
      await repo.git('switch', '--quiet', '-c', 'feature');
      const lost = await repo.commit('one', { 'a.ts': '2' });
      await repo.commit('two', { 'a.ts': '3' });
      await rm(join(repo.path, '.git/objects', lost.slice(0, 2), lost.slice(2)), { force: true });
      await expect(source.listBranches(repo.ref())).rejects.toMatchObject({
        status: 422,
        message: expect.stringMatching(/^acme\/demo could not be read: git rev-list failed: /),
      });
    });

    it('fails with the missing name when the default branch is gone', async () => {
      await repo.commit('start', { 'a.ts': '1' });
      await repo.git('branch', '-m', 'main', 'trunk');
      await expect(source.listBranches(repo.ref())).rejects.toMatchObject({
        status: 422,
        message: 'acme/demo has no branch, tag or commit "main"',
      });
    });
  });

  describe('getSnapshot', () => {
    it('reads the commit, not the working folder, and only files the analysis needs', async () => {
      const sha = await repo.commit('start', {
        'bifrost.config.json': '{}',
        'src/app.ts': '﻿export const a = 1;\n',
        'src/ünïcode name.ts': 'export {};',
        'package-lock.json': '{}',
        'node_modules/x/index.js': 'x',
        'logo.png': Buffer.from([0x89, 0x50, 0, 1]),
        '.env.example': 'API_URL=',
      });
      await writeFile(join(repo.path, 'src/app.ts'), 'changed but not committed');
      const snapshot = await source.getSnapshot(repo.ref(), sha);
      expect(Object.keys(snapshot.files)).toEqual([
        '.env.example',
        'bifrost.config.json',
        'src/app.ts',
        'src/ünïcode name.ts',
      ]);
      expect(snapshot.files['src/app.ts']).toBe('export const a = 1;\n');
      expect(snapshot).toMatchObject({ repoKey: 'acme/demo', sha, ref: sha });
      expect(snapshot.truncated).toBeUndefined();
    });

    it('reports what it left out', async () => {
      const sha = await repo.commit('start', {
        'a.ts': 'a',
        'b.ts': 'b',
        'c.ts': 'c',
        'big.json': `"${'x'.repeat(2000)}"`,
        'data.js': Buffer.from([0x61, 0, 0x62]),
      });
      const snapshot = await source.getSnapshot(repo.ref(), sha, {
        maxFiles: 2,
        maxFileBytes: 1000,
      });
      expect(Object.keys(snapshot.files)).toEqual(['a.ts', 'b.ts']);
      expect(snapshot.truncated).toEqual({
        reason:
          'file limit of 2 reached (1 skipped); 1 larger than 1 KB (big.json); 1 with binary content (data.js)',
        skippedFiles: 3,
      });
    });

    it('fails when the clone lacks the content of a file', async () => {
      const sha = await repo.commit('start', { 'a.ts': 'a', 'b.ts': 'b' });
      const oid = await repo.git('rev-parse', 'HEAD:b.ts');
      await rm(join(repo.path, '.git/objects', oid.slice(0, 2), oid.slice(2)), { force: true });
      await expect(source.getSnapshot(repo.ref(), sha)).rejects.toMatchObject({ status: 422 });
    });
  });

  describe('getChangedFiles', () => {
    it('compares with the point where the branch started', async () => {
      const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
      await repo.commit('start', {
        'a.ts': '1\n',
        'old.ts': lines,
        'gone.ts': 'const gone = true;\n',
        'img.png': '\0',
      });
      await repo.git('switch', '--quiet', '-c', 'feature');
      const head = await repo.commit('work', {
        'a.ts': '1\n2\n3\n',
        'old.ts': null,
        'new/name.ts': lines,
        'gone.ts': null,
        'added file.ts': 'x\ny\n',
      });
      await repo.git('switch', '--quiet', 'main');
      const tip = await repo.commit('later on main', { 'only-on-main.ts': '1\n' });
      const common = { repoKey: 'acme/demo' };
      expect(await source.getChangedFiles(repo.ref(), tip, head)).toEqual([
        { ...common, path: 'a.ts', status: 'modified', additions: 2, deletions: 0 },
        { ...common, path: 'added file.ts', status: 'added', additions: 2, deletions: 0 },
        { ...common, path: 'gone.ts', status: 'removed', additions: 0, deletions: 1 },
        {
          ...common,
          path: 'new/name.ts',
          status: 'renamed',
          previousPath: 'old.ts',
          additions: 0,
          deletions: 0,
        },
      ]);
    });

    it('refuses a change that is too large instead of cutting the list', async () => {
      const base = await repo.commit('start', { 'a.ts': '1' });
      const files = Array.from(
        { length: 3001 },
        (_, i) => `M 100644 inline f/${i}.ts\ndata 1\nx\n`,
      );
      const commit = 'committer A <a@example.test> 1767225600 +0000\ndata 4\nmany';
      const stream = `commit refs/heads/many\n${commit}\nfrom ${base}\n${files.join('')}done\n`;
      await git(repo.path, ['fast-import', '--quiet', '--done'], stream);
      const head = await repo.git('rev-parse', 'many');
      await expect(source.getChangedFiles(repo.ref(), base, head)).rejects.toMatchObject({
        status: 422,
        message: expect.stringContaining('touches 3001 files'),
      });
    });
  });

  it('reads one file at a commit', async () => {
    await repo.commit('start', { 'src/a.ts': 'first' });
    await repo.git('tag', 'v1');
    await repo.commit('next', { 'src/a.ts': 'second' });
    expect(await source.readFile(repo.ref(), 'main', 'src/a.ts')).toBe('second');
    expect(await source.readFile(repo.ref(), 'v1', 'src/a.ts')).toBe('first');
    expect(await source.readFile(repo.ref(), 'main', 'src')).toBeNull();
    expect(await source.readFile(repo.ref(), 'main', 'src/b.ts')).toBeNull();
    await expect(source.readFile(repo.ref(), 'nope', 'src/a.ts')).rejects.toMatchObject({
      status: 422,
    });
    await expect(source.readFile(repo.ref(), 'main', '../x')).rejects.toMatchObject({
      status: 400,
    });
    await repo.commit('large', { 'data.json': `"${'x'.repeat(10 * 1024 * 1024)}"` });
    await expect(source.readFile(repo.ref(), 'main', 'data.json')).rejects.toMatchObject({
      status: 422,
      message: 'data.json was not read, because it is larger than 10 MB',
    });
  });

  describe('which repository is read', () => {
    afterEach(() => {
      delete process.env.GIT_DIR;
      setConfigForTests({ ALLOW_LOCAL_REPOS: 'true' });
    });

    it('is refused when local repositories are switched off', async () => {
      await repo.commit('start', { 'a.ts': '1' });
      setConfigForTests({ ALLOW_LOCAL_REPOS: 'false' });
      await expect(source.resolveRef(repo.ref(), 'main')).rejects.toMatchObject({
        status: 403,
        message: expect.stringContaining('ALLOW_LOCAL_REPOS'),
      });
    });

    it('never falls back to a repository around the folder', async () => {
      await repo.commit('outer', { 'a.ts': '1' });
      const inner = join(repo.path, 'inner');
      await mkdir(inner);
      await expect(source.resolveRef(repo.ref({ localPath: inner }), 'main')).rejects.toMatchObject(
        {
          status: 422,
          message: expect.stringContaining('not a git repository'),
        },
      );
      const gone = repo.ref({ localPath: join(repo.path, 'nowhere') });
      await expect(source.resolveRef(gone, 'main')).rejects.toMatchObject({
        status: 422,
        message: expect.stringContaining('does not exist'),
      });
    });

    it('does not follow GIT_DIR of the process', async () => {
      const sha = await repo.commit('mine', { 'a.ts': '1' });
      const other = await TempGitRepository.create();
      await other.commit('other', { 'b.ts': '1' });
      process.env.GIT_DIR = join(other.path, '.git');
      expect(await source.resolveRef(repo.ref(), 'main')).toBe(sha);
    });
  });
});

describe('inspecting a folder', () => {
  afterAll(removeTempFolders);

  it('reports the branch that is checked out', async () => {
    const repo = await TempGitRepository.create(undefined, 'trunk');
    await repo.commit('start', { 'a.ts': '1' });
    expect(await inspectLocalRepository(repo.path)).toEqual({
      path: repo.path,
      defaultBranch: 'trunk',
    });
    const same = `${repo.path.replace(/\\/g, '/')}/sub/..`;
    expect((await inspectLocalRepository(same)).path).toBe(repo.path);
    await repo.git('switch', '--quiet', '-c', 'feature/a');
    expect((await inspectLocalRepository(repo.path)).defaultBranch).toBe('feature/a');
  });

  it('accepts a bare repository', async () => {
    const repo = await TempGitRepository.create();
    await repo.commit('start', { 'a.ts': '1' });
    const bare = join(await tempFolder(), 'demo.git');
    await repo.git('clone', '--quiet', '--bare', repo.path, bare);
    expect(await inspectLocalRepository(bare)).toEqual({ path: bare, defaultBranch: 'main' });
    expect((await source.listBranches(repo.ref({ localPath: bare }))).map((b) => b.name)).toEqual([
      'main',
    ]);
  });

  it('explains why a folder cannot be used', async () => {
    const folder = await tempFolder();
    const refuse = (path: string, status: number, message: string) =>
      expect(inspectLocalRepository(path), path).rejects.toMatchObject({
        status,
        message: expect.stringContaining(message),
      });
    await refuse('demo-api', 400, 'absolute path');
    await refuse('\\\\server\\share', 400, 'absolute path');
    await refuse('//server/share', 400, 'absolute path');
    await refuse(join(folder, 'missing'), 422, 'There is no folder');
    await writeFile(join(folder, 'file'), '');
    await refuse(join(folder, 'file'), 422, 'There is no folder');
    await refuse(folder, 422, 'is not a git repository');

    const repo = await TempGitRepository.create(join(folder, 'repo'));
    await refuse(repo.path, 422, 'has no commits yet');
    const sha = await repo.commit('start', { 'apps/api/a.ts': '1' });
    await refuse(join(repo.path, 'apps', 'api'), 422, 'inside another repository');
    await refuse(join(repo.path, '.git'), 422, 'Give the folder around it');
    await repo.git('checkout', '--quiet', '--detach', sha);
    await refuse(repo.path, 422, 'No branch is checked out');
    expect((await readdir(repo.path)).sort()).toEqual(['.git', 'apps']);
  });
});
