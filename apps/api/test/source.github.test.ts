import { gzipSync } from 'node:zlib';
import { createTar } from 'nanotar';
import { describe, expect, it } from 'vitest';
import type { FileChange } from '@bifrost/engine';
import { GitHubSourceProvider } from '../src/providers/source/githubSource';
import type { RepoRef } from '../src/providers/types';
import { TOKEN, brokenBody, json, stubFetch, type Routes } from './source.stubFetch';

/** The real Octokit against a replaced fetch: nothing here reaches the network. */

const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const FORK = 'c'.repeat(40);

const ref: RepoRef = {
  provider: 'github',
  repoKey: 'acme/customer-api',
  fullName: 'acme/customer-api',
  owner: 'acme',
  name: 'customer-api',
  defaultBranch: 'main',
  token: TOKEN,
};
const API = '/repos/acme/customer-api';

function provider(routes: Routes, limits?: { maxArchiveBytes: number; maxUnpackedBytes: number }) {
  const stub = stubFetch(routes);
  const waits: number[] = [];
  const sleep = async (ms: number) => void waits.push(ms);
  const source = new GitHubSourceProvider({ fetch: stub.fetch, sleep, archiveLimits: limits });
  return { source, waits, ...stub };
}

describe('GitHub source: resolving names', () => {
  it('looks for a branch before a tag', async () => {
    const { source, routes, calls } = provider({
      [`GET ${API}/commits/heads/feature/x`]: json({ sha: HEAD }),
    });
    expect(await source.resolveRef(ref, 'feature/x')).toBe(HEAD);
    expect(routes()).toEqual([`GET ${API}/commits/heads/feature/x?per_page=1`]);
    expect(calls[0]!.authorization).toBe(`token ${TOKEN}`);
  });

  it('takes a tag when there is no such branch, and a full commit id as it is', async () => {
    const missing = json({ message: 'No commit found for SHA: heads/v1' }, 422);
    const { source, routes } = provider({
      [`GET ${API}/commits/heads/v1`]: missing,
      [`GET ${API}/commits/v1`]: json({ sha: BASE }),
      [`GET ${API}/commits/${HEAD}`]: json({ sha: HEAD }),
    });
    expect(await source.resolveRef(ref, 'v1')).toBe(BASE);
    expect(await source.resolveRef(ref, HEAD)).toBe(HEAD);
    expect(routes()).toHaveLength(3);
  });

  it('reports the status without the token, and does not try again after a refusal', async () => {
    const refused = json({ message: `Bad credentials for ${TOKEN}` }, 401);
    const { source, routes } = provider({ [`GET ${API}/commits/heads/main`]: refused });
    const error = await source.resolveRef(ref, 'main').catch((err) => err);
    expect(error).toMatchObject({ status: 502, code: 'upstream_error', details: { status: 401 } });
    expect(error.message).toContain('resolve main in acme/customer-api failed (HTTP 401)');
    expect(error.message).not.toContain(TOKEN);
    expect(routes()).toHaveLength(1);
  });

  it('says where to connect GitHub when there is no token', async () => {
    const { source, calls } = provider({});
    await expect(source.resolveRef({ ...ref, token: null }, 'main')).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining('Connect GitHub'),
    });
    expect(calls).toEqual([]);
  });
});

describe('GitHub source: comparing commits', () => {
  const COMPARE = `GET ${API}/compare/${BASE}...${HEAD}`;
  const comparison = (files: unknown[]) => json({ merge_base_commit: { sha: FORK }, files });
  const file = (filename: string, status = 'modified') => ({
    filename,
    status,
    additions: 2,
    deletions: 1,
  });

  it('reads the merge base', async () => {
    const { source } = provider({ [COMPARE]: comparison([]) });
    expect(await source.mergeBase(ref, BASE, HEAD)).toBe(FORK);
  });

  it('says that two commits have no common history', async () => {
    const message = `No common ancestor between ${BASE} and ${HEAD}.`;
    const { source } = provider({ [COMPARE]: json({ message }, 404) });
    await expect(source.mergeBase(ref, BASE, HEAD)).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining('have no common history'),
    });
  });

  it('tells a commit that is gone from a repository that is gone', async () => {
    const missing = json({ message: 'Not Found' }, 404);
    const replaced = provider({ [COMPARE]: missing, [`GET ${API}`]: json({ id: 1 }) });
    await expect(replaced.source.mergeBase(ref, BASE, HEAD)).rejects.toMatchObject({
      status: 422,
      message: expect.stringMatching(/but not both commits a{12} and b{12}\. If a force push/),
    });
    const hidden = provider({ [COMPARE]: missing });
    await expect(hidden.source.mergeBase(ref, BASE, HEAD)).rejects.toMatchObject({
      status: 502,
      details: { status: 404 },
    });
    const denied = provider({ [COMPARE]: json({ message: 'Forbidden' }, 403) });
    await expect(denied.source.mergeBase(ref, BASE, HEAD)).rejects.toMatchObject({
      details: { status: 403 },
    });
    expect(denied.routes()).toHaveLength(1);
  });

  it('translates the file list', async () => {
    const { source, routes } = provider({
      [COMPARE]: comparison([
        file('src/z.ts'),
        { ...file('src/new.ts', 'renamed'), previous_filename: 'src/old.ts' },
        file('src/copy.ts', 'copied'),
        file('src/mode.sh', 'changed'),
        file('src/same.ts', 'unchanged'),
        file('src/gone.ts', 'removed'),
      ]),
    });
    const counts = { repoKey: ref.repoKey, additions: 2, deletions: 1 };
    expect(await source.getChangedFiles(ref, BASE, HEAD)).toEqual([
      { ...counts, path: 'src/copy.ts', status: 'added' },
      { ...counts, path: 'src/gone.ts', status: 'removed' },
      { ...counts, path: 'src/mode.sh', status: 'modified' },
      { ...counts, path: 'src/new.ts', status: 'renamed', previousPath: 'src/old.ts' },
      { ...counts, path: 'src/z.ts', status: 'modified' },
    ]);
    expect(routes()).toHaveLength(1);
  });

  describe('with more files than a comparison shows', () => {
    const listed = Array.from({ length: 300 }, (_, i) =>
      file(`src/${String(i).padStart(4, '0')}.ts`),
    );
    const blob = (path: string, sha: string, mode = '100644') => ({
      path,
      sha,
      mode,
      type: 'blob',
    });
    const tree = (entries: unknown[], truncated = false) =>
      json({ sha: 't', truncated, tree: entries });
    const unchanged = [
      blob('README.md', 'r1'),
      { path: 'src', sha: 't1', mode: '040000', type: 'tree' },
    ];
    const before = listed.map((f) => blob(f.filename, `old-${f.filename}`));
    const after = listed.map((f) => blob(f.filename, `new-${f.filename}`));

    it('works out the complete list from the two trees', async () => {
      const { source, routes } = provider({
        [COMPARE]: comparison(listed),
        [`GET ${API}/git/trees/${FORK}`]: tree([
          ...unchanged,
          ...before,
          blob('test/a.ts', 'same'),
          blob('test/b.ts', 'gone'),
          blob('run.sh', 'x'),
        ]),
        [`GET ${API}/git/trees/${HEAD}`]: tree([
          { path: 'src', sha: 't2', mode: '040000', type: 'tree' },
          unchanged[0],
          ...after,
          blob('test/moved.ts', 'same'),
          blob('test/new.ts', 'new'),
          blob('run.sh', 'x', '100755'),
        ]),
      });
      const changes = await source.getChangedFiles(ref, BASE, HEAD);
      const others = changes.filter((c: FileChange) => !c.path.startsWith('src/'));
      expect(changes).toHaveLength(304);
      expect(changes.find((c) => c.path === 'src/0007.ts')).toEqual({
        repoKey: ref.repoKey,
        path: 'src/0007.ts',
        status: 'modified',
        additions: 2,
        deletions: 1,
      });
      expect(others).toEqual([
        { repoKey: ref.repoKey, path: 'run.sh', status: 'modified' },
        { repoKey: ref.repoKey, path: 'test/b.ts', status: 'removed' },
        {
          repoKey: ref.repoKey,
          path: 'test/moved.ts',
          status: 'renamed',
          previousPath: 'test/a.ts',
          additions: 0,
          deletions: 0,
        },
        { repoKey: ref.repoKey, path: 'test/new.ts', status: 'added' },
      ]);
      expect(routes().slice(1).sort()).toEqual(
        [
          `GET ${API}/git/trees/${HEAD}?recursive=1`,
          `GET ${API}/git/trees/${FORK}?recursive=1`,
        ].sort(),
      );
    });

    it('refuses instead of analysing a part', async () => {
      const cut = provider({
        [COMPARE]: comparison(listed),
        [`GET ${API}/git/trees/${FORK}`]: tree(before),
        [`GET ${API}/git/trees/${HEAD}`]: tree(after, true),
      });
      await expect(cut.source.getChangedFiles(ref, BASE, HEAD)).rejects.toMatchObject({
        status: 422,
        message: expect.stringContaining('too many files'),
      });
      const many = Array.from({ length: 3001 }, (_, i) => blob(`f/${i}.ts`, `n${i}`));
      const huge = provider({
        [COMPARE]: comparison(listed),
        [`GET ${API}/git/trees/${FORK}`]: tree([]),
        [`GET ${API}/git/trees/${HEAD}`]: tree(many),
      });
      await expect(huge.source.getChangedFiles(ref, BASE, HEAD)).rejects.toMatchObject({
        status: 422,
        message: expect.stringContaining('touches 3001 files'),
      });
    });
  });
});

describe('GitHub source: reading files', () => {
  const TARBALL = `GET ${API}/tarball/${HEAD}`;
  const top = `acme-customer-api-${HEAD.slice(0, 7)}`;
  const archiveOf = (files: Record<string, string | Uint8Array>) =>
    gzipSync(
      createTar(Object.entries(files).map(([name, data]) => ({ name: `${top}/${name}`, data }))),
    );
  const gzip = (bytes: Uint8Array) => () =>
    new Response(new Uint8Array(bytes), { headers: { 'content-type': 'application/x-gzip' } });

  it('builds the snapshot from the archive of the commit', async () => {
    const archive = archiveOf({
      'src/app.ts': 'export {};',
      'bifrost.config.json': '{}',
      'dist/app.js': 'built',
      'logo.svg': '<svg/>',
    });
    const { source, calls } = provider({ [TARBALL]: gzip(archive) });
    const snapshot = await source.getSnapshot(ref, HEAD);
    expect(snapshot).toEqual({
      repoKey: 'acme/customer-api',
      ref: HEAD,
      sha: HEAD,
      files: { 'bifrost.config.json': '{}', 'src/app.ts': 'export {};' },
    });
    // GitHub answers with a redirect to another host, which fetch has to follow.
    expect(calls[0]!.redirect).toBeUndefined();
  });

  it('refuses archives that are too large, packed or unpacked', async () => {
    const archive = archiveOf({ 'zeros.json': '0'.repeat(3 * 1024 * 1024) });
    expect(archive.length).toBeLessThan(10_000);
    const bomb = provider(
      { [TARBALL]: gzip(archive) },
      { maxArchiveBytes: 10_000, maxUnpackedBytes: 1024 * 1024 },
    );
    await expect(bomb.source.getSnapshot(ref, HEAD)).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining('unpacked it has more than 1 MB'),
    });
    let sent = 0;
    const endless = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            sent += 1000;
            controller.enqueue(new Uint8Array(1000));
          },
        }),
      );
    const large = provider(
      { [TARBALL]: endless },
      { maxArchiveBytes: 10_000, maxUnpackedBytes: 10_000 },
    );
    await expect(large.source.getSnapshot(ref, HEAD)).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining('its archive has more than'),
    });
    expect(sent).toBeLessThan(50_000);
  });

  it('fails on an archive that is empty, cut off or no archive', async () => {
    const archive = archiveOf({ 'src/app.ts': 'export const value = 1;'.repeat(100) });
    const answers = {
      'is empty': gzip(new Uint8Array()),
      'not a complete gzip file': gzip(archive.subarray(0, archive.length - 20)),
      'not a complete gzip': gzip(Buffer.from('<html>')),
      'archive is damaged': gzip(
        gzipSync(createTar([{ name: `${top}/a.ts`, data: 'x'.repeat(2000) }]).slice(0, 1500)),
      ),
    };
    for (const [message, answer] of Object.entries(answers)) {
      const { source } = provider({ [TARBALL]: answer });
      await expect(source.getSnapshot(ref, HEAD), message).rejects.toMatchObject({
        status: 502,
        message: expect.stringContaining(message),
      });
    }
  });

  it('waits and asks again when GitHub is overloaded, and then gives up', async () => {
    const overloaded = json({ message: 'Bad gateway' }, 502);
    const ok = provider({ [TARBALL]: [overloaded, overloaded, gzip(archiveOf({ 'a.ts': 'a' }))] });
    expect((await ok.source.getSnapshot(ref, HEAD)).files).toEqual({ 'a.ts': 'a' });
    expect(ok.waits).toEqual([500, 1000]);
    const down = provider({ [TARBALL]: overloaded });
    await expect(down.source.getSnapshot(ref, HEAD)).rejects.toMatchObject({
      details: { status: 502 },
    });
    expect(down.calls).toHaveLength(4);
  });

  const raw = (body: ConstructorParameters<typeof Response>[0]) => () =>
    new Response(body, {
      headers: { 'content-type': 'application/vnd.github.raw; charset=utf-8' },
    });
  const withoutContent = (size: number) =>
    json({ type: 'file', encoding: 'none', content: '', size });

  it('reads a single file', async () => {
    const content = Buffer.from('const a = "ü";').toString('base64');
    const { source, routes } = provider({
      [`GET ${API}/contents/a.ts?ref=main`]: json({ type: 'file', encoding: 'base64', content }),
      [`GET ${API}/contents/empty.ts?ref=main`]: json({
        type: 'file',
        encoding: 'base64',
        content: '',
        size: 0,
      }),
      [`GET ${API}/contents/big.json?ref=main`]: [withoutContent(2_000_000), raw('lärge')],
      [`GET ${API}/contents/src?ref=main`]: json([{ type: 'file', path: 'src/a.ts' }]),
      [`GET ${API}/contents/denied?ref=main`]: json({ message: 'Forbidden' }, 403),
    });
    expect(await source.readFile(ref, 'main', 'a.ts')).toBe('const a = "ü";');
    expect(await source.readFile(ref, 'main', 'empty.ts')).toBe('');
    expect(routes()).toHaveLength(2);
    expect(await source.readFile(ref, 'main', 'big.json')).toBe('lärge');
    expect(await source.readFile(ref, 'main', 'src')).toBeNull();
    expect(await source.readFile(ref, 'main', 'missing.ts')).toBeNull();
    await expect(source.readFile(ref, 'main', 'denied')).rejects.toMatchObject({ status: 502 });
  });

  it('does not take a file that it could not read completely for an empty one', async () => {
    const path = `GET ${API}/contents/big.json?ref=main`;
    const broken = () => raw(brokenBody('{'))();
    const cut = provider({ [path]: [withoutContent(2_000_000), broken] });
    await expect(cut.source.readFile(ref, 'main', 'big.json')).rejects.toMatchObject({
      status: 502,
      code: 'upstream_error',
    });
    const huge = provider({ [path]: [withoutContent(90_000_000), raw('never read')] });
    await expect(huge.source.readFile(ref, 'main', 'big.json')).rejects.toMatchObject({
      status: 422,
      message: 'big.json was not read, because it is larger than 10 MB',
    });
    expect(huge.calls).toHaveLength(1);
  });
});
