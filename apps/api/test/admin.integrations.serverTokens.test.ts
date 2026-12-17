import { describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { Organization } from '../src/db/models';
import { getGithubToken, getVercelAccess } from '../src/modules/integrations/access';
import { auditOf, failure, integrationDto } from './admin.support';
import {
  cleanUpAroundEachTest,
  github,
  GITHUB_TOKEN,
  later,
  status,
  URL,
  VERCEL_TOKEN,
} from './admin.integrations.support';
import { client, loginAs, type TestSession } from './helpers';
import { fakes } from './setup';

cleanUpAroundEachTest();

describe("the server's own tokens", () => {
  const SERVER_GITHUB = `ghp_${'operator'.repeat(5)}`;
  const SERVER_VERCEL = 'operatorVercelToken0000';
  /** Plays production. The connection to the test database exists already and is kept. */
  const production = (SERVER_TOKEN_ORGS?: string) =>
    setConfigForTests({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb://unused',
      ALLOW_LOCAL_REPOS: 'false',
      ALLOW_LOCAL_RUNNER: 'false',
      GITHUB_TOKEN: SERVER_GITHUB,
      VERCEL_TOKEN: SERVER_VERCEL,
      VERCEL_TEAM_ID: 'team_operator',
      SERVER_TOKEN_ORGS,
    });
  const slugOf = async (session: TestSession) =>
    (await Organization.findById(session.organizationId).lean())!.slug;

  it('are for everybody in development', async () => {
    setConfigForTests({ GITHUB_TOKEN: SERVER_GITHUB, VERCEL_TOKEN: SERVER_VERCEL });
    const viewer = await loginAs('viewer');
    expect(await getGithubToken(viewer.organizationId)).toBe(SERVER_GITHUB);
    const res = await status(viewer, 'github');
    expect(res).toMatchObject({
      status: 'env',
      accountLabel: null,
      tokenLast4: null,
      connectedAt: null,
    });
    expect(res.details.notes).toEqual([expect.stringContaining('operator of this server')]);
  });

  it('are for the listed organisations in production and for nobody else', async () => {
    const [listed, other] = [await loginAs('admin'), await loginAs('admin')];
    const tokens = async (session: TestSession) => [
      await getGithubToken(session.organizationId),
      (await getVercelAccess(session.organizationId))?.token ?? null,
    ];
    for (const nobody of [undefined, '', ' , ', 'some-other-org']) {
      production(nobody);
      expect(await tokens(listed)).toEqual([null, null]);
      expect((await status(listed, 'github')).status).toBe('not_connected');
    }
    production(`first-org, ${(await slugOf(listed)).toUpperCase()} ,last-org`);
    expect(await tokens(listed)).toEqual([SERVER_GITHUB, SERVER_VERCEL]);
    expect(await tokens(other)).toEqual([null, null]);
    expect((await status(listed, 'vercel')).status).toBe('env');
    expect((await status(other, 'vercel')).status).toBe('not_connected');
    production('*');
    expect(await tokens(other)).toEqual([SERVER_GITHUB, SERVER_VERCEL]);
  });

  it('cannot be reached by naming the organisation like a listed one', async () => {
    const listed = await loginAs('owner');
    const slug = await slugOf(listed);
    const intruder = await loginAs('owner');
    await client(intruder).patch('/api/v1/org', { name: slug });
    production(slug);
    expect(await getGithubToken(intruder.organizationId)).toBeNull();
  });

  it('are never a substitute for an own token that is broken', async () => {
    production('*');
    const admin = await loginAs('admin');
    await client(admin).put(`${URL}/github`, { token: GITHUB_TOKEN });
    expect(await getGithubToken(admin.organizationId)).toBe(GITHUB_TOKEN);
    setConfigForTests({ ENCRYPTION_KEY: 'c'.repeat(64) });
    expect(await getGithubToken(admin.organizationId)).toBeNull();
  });

  it('are not mixed with the team of another token', async () => {
    production('*');
    const admin = await loginAs('admin');
    expect(await getVercelAccess(admin.organizationId)).toEqual({
      token: SERVER_VERCEL,
      teamId: 'team_operator',
      projects: {},
    });
    await client(admin).put(`${URL}/vercel`, { token: VERCEL_TOKEN });
    expect(await getVercelAccess(admin.organizationId)).toEqual({
      token: VERCEL_TOKEN,
      teamId: null,
      projects: {},
    });
  });

  it('can be told which Vercel projects belong to the organisation', async () => {
    const admin = await loginAs('admin');
    production(await slugOf(admin));
    const projects = { 'acme/customer-web': 'customer-web' };
    expect(
      failure(await client(admin).put(`${URL}/vercel`, { teamId: 'team_x', projects }), 422),
    ).toContain('one fixed team');
    const res = await client(admin).put(`${URL}/vercel`, { projects });
    expect(integrationDto.parse(res.body)).toMatchObject({
      status: 'env',
      accountLabel: null,
      tokenLast4: null,
      connectedAt: null,
      details: { teamId: null, projects },
    });
    expect(await getVercelAccess(admin.organizationId)).toEqual({
      token: SERVER_VERCEL,
      teamId: 'team_operator',
      projects,
    });
    // The operator's data stays the operator's.
    expect(JSON.stringify((await client(admin).get(URL)).body)).not.toMatch(/team_operator|0000/);
    production('nobody');
    expect(await getVercelAccess(admin.organizationId)).toBeNull();
    expect((await status(admin, 'vercel')).status).toBe('not_connected');
    failure(await client(admin).put(`${URL}/vercel`, { projects: {} }), 422);
  });

  it('do not push out a token that somebody connects while the projects are checked', async () => {
    production('*');
    const admin = await loginAs('admin');
    const projects = { 'acme/customer-web': 'customer-web' };
    vi.spyOn(fakes.vercel, 'getProject').mockImplementationOnce(async (id) => {
      const res = await client(admin).put(`${URL}/vercel`, { token: VERCEL_TOKEN });
      expect(res.status).toBe(200);
      return { id, name: id };
    });
    const late = await client(admin).put(`${URL}/vercel`, { projects });
    expect(failure(late, 409)).toContain('Someone else has just changed this connection');
    expect(await getVercelAccess(admin.organizationId)).toEqual({
      token: VERCEL_TOKEN,
      teamId: null,
      projects: {},
    });
    expect(await auditOf(admin.organizationId, 'integration.updated')).toEqual([]);
  });

  it('take the last word when two admins save projects at the same time', async () => {
    production('*');
    const admin = await loginAs('admin');
    const save = (id: string) =>
      client(admin).put(`${URL}/vercel`, { projects: { 'acme/customer-web': id } });
    const answers = await Promise.all([save('first'), save('second')]);
    expect(answers.map((res) => res.status)).toEqual([200, 200]);
    const { projects } = (await getVercelAccess(admin.organizationId))!;
    expect(['first', 'second']).toContain(projects['acme/customer-web']);
  });

  it('show up as broken when the provider refuses them', async () => {
    setConfigForTests({ GITHUB_TOKEN: `${SERVER_GITHUB}x` });
    const viewer = await loginAs('viewer');
    fakes.github.errors.getAuthenticatedUser = github(401);
    const res = await status(viewer, 'github');
    expect(res.status).toBe('error');
    expect(res.details.error).toContain('The GitHub token of this server does not work');
    // Checked once, not for every page view.
    await status(viewer, 'github');
    expect(fakes.github.calls).toHaveLength(1);
    later(6);
    fakes.github.errors = {};
    expect((await status(viewer, 'github')).status).toBe('env');
  });
});
