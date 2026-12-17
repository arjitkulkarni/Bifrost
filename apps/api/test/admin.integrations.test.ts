import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { setProviders } from '../src/context';
import { IntegrationConfig } from '../src/db/models';
import { decryptSecret } from '../src/lib/crypto';
import { getGithubToken } from '../src/modules/integrations/access';
import { apiKeyFor, auditOf, failure, integrationDto, withKey } from './admin.support';
import {
  cleanUpAroundEachTest,
  github,
  GITHUB_TOKEN,
  status,
  stored,
  URL,
} from './admin.integrations.support';
import { client, loginAs } from './helpers';
import { fakes } from './setup';

cleanUpAroundEachTest();

describe('GET /integrations', () => {
  it('shows every provider to every member, connected or not', async () => {
    const owner = await loginAs('owner');
    const viewer = await loginAs('viewer', { organizationId: owner.organizationId });
    const res = await client(viewer).get(URL);
    const list = z.array(integrationDto).parse(res.body);
    expect(list.map((i) => [i.provider, i.status])).toEqual([
      ['github', 'not_connected'],
      ['vercel', 'not_connected'],
      ['xai', 'not_connected'],
    ]);
    failure(await client(null).get(URL), 401);
    failure(await withKey(await apiKeyFor(owner, ['analytics:read']), 'get', URL), 403);
  });
});

describe('connecting GitHub', () => {
  it('asks GitHub first, then stores the token encrypted', async () => {
    const admin = await loginAs('admin');
    const used: string[] = [];
    setProviders({
      github: (token) => {
        used.push(token);
        return fakes.github;
      },
    });
    const res = await client(admin).put(`${URL}/github`, { token: `  ${GITHUB_TOKEN}\n` });
    expect(res.status).toBe(200);
    expect(integrationDto.parse(res.body)).toMatchObject({
      provider: 'github',
      status: 'connected',
      accountLabel: 'octo-tester',
      tokenLast4: 'YZ42',
      details: { error: null, notes: [] },
    });
    expect(used).toEqual([GITHUB_TOKEN]);
    const doc = (await stored(admin, 'github'))!;
    expect(doc.tokenEnc).toMatch(/^v1:/);
    expect(decryptSecret(doc.tokenEnc!)).toBe(GITHUB_TOKEN);
    expect(await getGithubToken(admin.organizationId)).toBe(GITHUB_TOKEN);
    expect(await status(admin, 'github')).toEqual(res.body);
    expect(await auditOf(admin.organizationId)).toMatchObject([
      {
        action: 'integration.connected',
        target: { type: 'integration', id: String(doc._id) },
        metadata: { provider: 'github', account: 'octo-tester' },
      },
    ]);
  });

  it('stores nothing when GitHub refuses the token, and keeps the one that works', async () => {
    const admin = await loginAs('admin');
    fakes.github.errors.getAuthenticatedUser = github(401);
    const refused = await client(admin).put(`${URL}/github`, { token: GITHUB_TOKEN });
    expect(failure(refused, 422)).toContain('GitHub does not accept this token');
    expect(await stored(admin, 'github')).toBeNull();

    fakes.github.errors = {};
    await client(admin).put(`${URL}/github`, { token: GITHUB_TOKEN });
    fakes.github.errors.getAuthenticatedUser = github(401);
    failure(await client(admin).put(`${URL}/github`, { token: `${GITHUB_TOKEN}other` }), 422);
    expect(await getGithubToken(admin.organizationId)).toBe(GITHUB_TOKEN);
    expect(await auditOf(admin.organizationId)).toHaveLength(1);
  });

  it('does not take an outage for a wrong token', async () => {
    const admin = await loginAs('admin');
    for (const error of [
      github(503, 'Service unavailable'),
      github(403, 'API rate limit exceeded'),
      new Error(`connect ECONNREFUSED with Bearer ${GITHUB_TOKEN}`),
    ]) {
      fakes.github.errors.getAuthenticatedUser = error;
      const res = await client(admin).put(`${URL}/github`, { token: GITHUB_TOKEN });
      expect(failure(res, 502)).toContain('GitHub could not confirm the token');
      expect(res.text).not.toContain(GITHUB_TOKEN);
    }
    expect(await stored(admin, 'github')).toBeNull();
  });

  it('refuses text that cannot be a token without asking anybody', async () => {
    const admin = await loginAs('admin');
    for (const token of [
      'ghp_with a space in between 123',
      `ghp_line\nbreak${'x'.repeat(20)}`,
      `ghp_typographic…${'x'.repeat(20)}`,
    ]) {
      const res = await client(admin).put(`${URL}/github`, { token });
      expect(failure(res, 422)).toContain('Copy it again');
      expect(res.text).not.toContain('ghp_');
    }
    for (const body of [{}, { token: 'short' }, { token: 'x'.repeat(401) }, { token: 12 }]) {
      failure(await client(admin).put(`${URL}/github`, body), 400);
    }
    expect(fakes.github.calls).toEqual([]);
  });

  it('replaces the token completely', async () => {
    const admin = await loginAs('admin');
    await client(admin).put(`${URL}/github`, { token: GITHUB_TOKEN });
    const before = (await stored(admin, 'github'))!;
    vi.spyOn(fakes.github, 'getAuthenticatedUser').mockResolvedValue({
      login: 'new-account',
      id: 7,
    });
    const res = await client(admin).put(`${URL}/github`, { token: `${GITHUB_TOKEN}new1` });
    expect(res.body).toMatchObject({ accountLabel: 'new-account', tokenLast4: 'new1' });
    expect(await IntegrationConfig.countDocuments({ organizationId: admin.organizationId })).toBe(
      1,
    );
    const after = (await stored(admin, 'github'))!;
    expect(decryptSecret(after.tokenEnc!)).toBe(`${GITHUB_TOKEN}new1`);
    expect(JSON.stringify(after)).not.toContain(before.tokenEnc!);
  });

  it('keeps one connection when two admins connect at the same time', async () => {
    const admin = await loginAs('owner');
    const answers = await Promise.all(
      ['one1', 'two2', 'thr3'].map((end) =>
        client(admin).put(`${URL}/github`, { token: GITHUB_TOKEN + end }),
      ),
    );
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200]);
    const docs = await IntegrationConfig.find({ organizationId: admin.organizationId })
      .select('+tokenEnc')
      .lean();
    expect(docs).toHaveLength(1);
    expect(decryptSecret(docs[0]!.tokenEnc!).slice(-4)).toBe(docs[0]!.tokenLast4);
  });

  it('deletes the token when GitHub is disconnected', async () => {
    const admin = await loginAs('admin');
    await client(admin).put(`${URL}/github`, { token: GITHUB_TOKEN });
    const { _id } = (await stored(admin, 'github'))!;
    expect((await client(admin).delete(`${URL}/github`)).status).toBe(204);
    expect(await stored(admin, 'github')).toBeNull();
    expect(await getGithubToken(admin.organizationId)).toBeNull();
    expect((await status(admin, 'github')).status).toBe('not_connected');
    expect((await auditOf(admin.organizationId, 'integration.disconnected'))[0]).toMatchObject({
      target: { type: 'integration', id: String(_id) },
      metadata: { provider: 'github', account: 'octo-tester' },
    });
    expect(failure(await client(admin).delete(`${URL}/github`), 404)).toContain(
      'nothing to disconnect',
    );
  });

  it('is for admins, and for their own organisation', async () => {
    const owner = await loginAs('owner');
    const stranger = await loginAs('owner');
    await client(owner).put(`${URL}/github`, { token: GITHUB_TOKEN });
    for (const role of ['viewer', 'developer', 'reviewer'] as const) {
      const member = client(await loginAs(role, { organizationId: owner.organizationId }));
      for (const provider of ['github', 'vercel']) {
        failure(await member.put(`${URL}/${provider}`, { token: GITHUB_TOKEN }), 403);
        failure(await member.delete(`${URL}/${provider}`), 403);
      }
    }
    failure(await client(stranger).delete(`${URL}/github`), 404);
    expect((await status(stranger, 'github')).status).toBe('not_connected');
    expect(await getGithubToken(stranger.organizationId)).toBeNull();
    expect((await status(owner, 'github')).status).toBe('connected');
    failure(await client(owner).put(`${URL}/xai`, { token: GITHUB_TOKEN }), 404);
    failure(await client(owner).delete(`${URL}/xai`), 404);
  });
});
