import { describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { AiAnalysis } from '../src/db/models';
import { drainBackground } from '../src/lib/background';
import { getGithubToken } from '../src/modules/integrations/access';
import {
  cleanUpAroundEachTest,
  github,
  GITHUB_TOKEN,
  later,
  status,
  stored,
  URL,
} from './admin.integrations.support';
import { client, loginAs } from './helpers';
import { fakes } from './setup';

cleanUpAroundEachTest();

describe('a token that stops working', () => {
  const connected = async () => {
    const admin = await loginAs('admin');
    await client(admin).put(`${URL}/github`, { token: GITHUB_TOKEN });
    fakes.github.calls = [];
    return admin;
  };
  const checks = () => fakes.github.calls.filter((c) => c.method === 'getAuthenticatedUser').length;

  it('is noticed when somebody looks, and so is its recovery', async () => {
    const admin = await connected();
    later(6);
    fakes.github.errors.getAuthenticatedUser = github(401);
    const broken = await status(admin, 'github');
    expect(broken).toMatchObject({
      status: 'error',
      accountLabel: 'octo-tester',
      tokenLast4: 'YZ42',
    });
    expect(broken.details.error).toContain('GitHub does not accept this token');
    expect(await stored(admin, 'github')).toMatchObject({ status: 'error' });
    // Another process reads what the first one stored, without asking again.
    fakes.now = null;
    expect((await status(admin, 'github')).status).toBe('error');
    expect(checks()).toBe(1);

    later(12);
    fakes.github.errors = {};
    expect(await status(admin, 'github')).toMatchObject({
      status: 'connected',
      details: { error: null, notes: [] },
    });
    expect(await stored(admin, 'github')).toMatchObject({ status: 'connected', lastError: null });
  });

  it('is not asked about for every page view', async () => {
    const admin = await connected();
    await Promise.all([status(admin, 'github'), status(admin, 'github')]);
    expect(checks()).toBe(0);
    later(6);
    await Promise.all([status(admin, 'github'), status(admin, 'github'), status(admin, 'github')]);
    await status(admin, 'github');
    expect(checks()).toBe(1);
  });

  it('is not declared dead because GitHub is down', async () => {
    const admin = await connected();
    later(6);
    fakes.github.errors.getAuthenticatedUser = github(503, 'Service unavailable');
    const res = await status(admin, 'github');
    expect(res.status).toBe('connected');
    expect(res.details.notes).toEqual([
      expect.stringContaining('GitHub could not confirm the token'),
    ]);
    expect(res.details.error).toBeNull();
    await status(admin, 'github');
    expect(checks()).toBe(1);
    expect(await stored(admin, 'github')).toMatchObject({ status: 'connected', lastError: null });
  });

  it('does not hold up the page when GitHub is slow', async () => {
    const admin = await connected();
    later(6);
    let answer!: () => void;
    vi.spyOn(fakes.github, 'getAuthenticatedUser').mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          answer = () => reject(github(401));
        }),
    );
    const started = Date.now();
    const res = await status(admin, 'github');
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(res.status).toBe('connected');
    expect(res.details.notes).toEqual([expect.stringContaining('has not answered yet')]);
    answer();
    await drainBackground(2_000);
    expect((await status(admin, 'github')).status).toBe('error');
  });

  it('says nothing about the token that has replaced it in the meantime', async () => {
    const admin = await connected();
    later(6);
    const replaced = vi
      .spyOn(fakes.github, 'getAuthenticatedUser')
      .mockImplementationOnce(async () => {
        replaced.mockResolvedValue({ login: 'second', id: 2 });
        fakes.now = null;
        await client(admin).put(`${URL}/github`, { token: `${GITHUB_TOKEN}new1` });
        throw github(401);
      });
    await status(admin, 'github');
    expect(await stored(admin, 'github')).toMatchObject({
      status: 'connected',
      accountLabel: 'second',
      lastError: null,
    });
  });

  it('is an error that can be repaired when the encryption key was changed', async () => {
    const admin = await connected();
    setConfigForTests({ ENCRYPTION_KEY: 'b'.repeat(64) });
    expect(await getGithubToken(admin.organizationId)).toBeNull();
    const broken = await status(admin, 'github');
    expect(broken.status).toBe('error');
    expect(broken.details.error).toContain('Connect the token again');
    expect((await client(admin).put(`${URL}/github`, { token: GITHUB_TOKEN })).body.status).toBe(
      'connected',
    );
    expect(await getGithubToken(admin.organizationId)).toBe(GITHUB_TOKEN);
  });
});

describe('xAI', () => {
  it('says whether the server has a key and how the last explanation went', async () => {
    const admin = await loginAs('admin');
    expect(await status(admin, 'xai')).toMatchObject({
      status: 'not_connected',
      details: { enabled: true, lastExplanation: null },
    });
    fakes.ai.configured = true;
    await client(admin).patch('/api/v1/org', { aiEnabled: false, aiModel: 'grok-test' });
    await AiAnalysis.collection.insertOne({
      organizationId: admin.organizationId,
      source: 'deterministic',
      model: null,
      error: 'xAI refused the key xai-abcdefghijklmnopqrstuvwxyz (HTTP 401)',
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
    } as never);
    const res = await status(admin, 'xai');
    expect(res).toMatchObject({
      status: 'env',
      details: {
        enabled: false,
        model: 'grok-test',
        lastExplanation: {
          at: '2026-12-01T10:00:00.000Z',
          source: 'deterministic',
          model: null,
          error: 'xAI refused the key [REDACTED] (HTTP 401)',
        },
      },
    });
    expect(JSON.stringify(res.details.notes)).toContain('switched off');
  });
});
