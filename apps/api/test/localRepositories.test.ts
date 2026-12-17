import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { client, loginAs, resetDatabase } from './helpers';

let root: string;
const folder = (...parts: string[]) => mkdirSync(path.join(root, ...parts), { recursive: true });
const list = async (role: Parameters<typeof loginAs>[0] = 'admin') =>
  client(await loginAs(role)).get('/api/v1/integrations/local-repositories');

beforeEach(async () => {
  await resetDatabase();
  root = mkdtempSync(path.join(tmpdir(), 'bifrost-root-'));
  setConfigForTests({ LOCAL_REPOS_ROOT: root });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  setConfigForTests({ LOCAL_REPOS_ROOT: undefined, ALLOW_LOCAL_REPOS: 'true' });
});

describe('the repositories that are offered for connecting', () => {
  it('are those stored as owner/name, in order', async () => {
    folder('acme', 'web', '.git');
    folder('acme', 'api', '.git');
    folder('zeta', 'tools');
    // A worktree has a file there.
    writeFileSync(path.join(root, 'zeta', 'tools', '.git'), 'gitdir: elsewhere');
    expect((await list()).body).toEqual([
      { fullName: 'acme/api', localPath: path.join(root, 'acme', 'api') },
      { fullName: 'acme/web', localPath: path.join(root, 'acme', 'web') },
      { fullName: 'zeta/tools', localPath: path.join(root, 'zeta', 'tools') },
    ]);
  });

  it('leave out everything else', async () => {
    folder('acme', 'notes');
    folder('acme', '.hidden', '.git');
    folder('too', 'deep', 'down', '.git');
    folder('top', '.git');
    folder('acme', 'name with spaces', '.git');
    writeFileSync(path.join(root, 'file'), '');
    expect((await list()).body).toEqual([]);
  });

  it('do not follow a link out of the folder', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'bifrost-outside-'));
    mkdirSync(path.join(outside, 'secret', '.git'), { recursive: true });
    // A junction needs no special rights on Windows.
    symlinkSync(outside, path.join(root, 'linked'), 'junction');
    expect((await list()).body).toEqual([]);
    rmSync(outside, { recursive: true, force: true });
  });

  it('are none when the server has no such folder, or does not allow it', async () => {
    folder('acme', 'api', '.git');
    setConfigForTests({ LOCAL_REPOS_ROOT: path.join(root, 'gone') });
    expect((await list()).body).toEqual([]);
    setConfigForTests({ LOCAL_REPOS_ROOT: '' });
    expect((await list()).body).toEqual([]);
    setConfigForTests({ LOCAL_REPOS_ROOT: root, ALLOW_LOCAL_REPOS: 'false' });
    expect((await list()).body).toEqual([]);
  });

  it('are shown to admins only', async () => {
    expect((await list('reviewer')).status).toBe(403);
  });
});
