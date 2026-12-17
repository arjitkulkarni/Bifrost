import { describe, expect, it, vi } from 'vitest';
import { setProviders } from '../src/context';
import { getVercelAccess } from '../src/modules/integrations/access';
import { auditOf, failure, integrationDto } from './admin.support';
import {
  cleanUpAroundEachTest,
  later,
  status,
  stored,
  URL,
  vercel,
  VERCEL_TOKEN,
} from './admin.integrations.support';
import { client, loginAs } from './helpers';
import { fakes } from './setup';

cleanUpAroundEachTest();

describe('Vercel', () => {
  const projects = { 'acme/customer-web': 'prj_web', 'acme/next.js': 'prj_next' };

  it('looks up every project of the mapping with the token and team that were entered', async () => {
    const admin = await loginAs('admin');
    const used: unknown[] = [];
    setProviders({
      vercel: (token, teamId) => {
        used.push([token, teamId]);
        return fakes.vercel;
      },
    });
    const getProject = vi.spyOn(fakes.vercel, 'getProject');
    const res = await client(admin).put(`${URL}/vercel`, {
      token: VERCEL_TOKEN,
      teamId: 'team_1',
      projects,
    });
    expect(integrationDto.parse(res.body)).toMatchObject({
      provider: 'vercel',
      status: 'connected',
      accountLabel: 'team_1',
      tokenLast4: '9876',
      details: { teamId: 'team_1', projects },
    });
    expect(used).toEqual([[VERCEL_TOKEN, 'team_1']]);
    expect(getProject.mock.calls.map(([id]) => id).sort()).toEqual(['prj_next', 'prj_web']);
    expect(await getVercelAccess(admin.organizationId)).toEqual({
      token: VERCEL_TOKEN,
      teamId: 'team_1',
      projects,
    });
    expect((await auditOf(admin.organizationId))[0]!.metadata).toEqual({
      provider: 'vercel',
      account: 'team_1',
    });
  });

  it('names the project that Vercel does not know', async () => {
    const admin = await loginAs('admin');
    vi.spyOn(fakes.vercel, 'getProject').mockImplementation(async (id) => {
      if (id === 'prj_next') throw vercel(404, 'Project not found.');
      return { id, name: id };
    });
    const res = await client(admin).put(`${URL}/vercel`, { token: VERCEL_TOKEN, projects });
    expect(failure(res, 422)).toContain('no project prj_next (for acme/next.js)');
    expect(await stored(admin, 'vercel')).toBeNull();
  });

  it('tells a refused token from an outage, with and without a mapping', async () => {
    const admin = await loginAs('admin');
    for (const body of [{ token: VERCEL_TOKEN }, { token: VERCEL_TOKEN, projects }]) {
      for (const status of [401, 403]) {
        fakes.vercel.error = vercel(status);
        expect(failure(await client(admin).put(`${URL}/vercel`, body), 422)).toContain(
          'Vercel does not accept this token',
        );
      }
      fakes.vercel.error = vercel(500, 'Internal error');
      failure(await client(admin).put(`${URL}/vercel`, body), 502);
    }
    expect(await stored(admin, 'vercel')).toBeNull();
    // Without a mapping a project that cannot exist is looked up, and 404 means "token accepted".
    fakes.vercel.error = vercel(404);
    expect((await client(admin).put(`${URL}/vercel`, { token: VERCEL_TOKEN })).status).toBe(200);
  });

  it('refuses a mapping with names that cannot exist', async () => {
    const admin = await loginAs('admin');
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`acme/r${i}`, 'prj']));
    for (const wrong of [
      { 'no-owner': 'prj_1' },
      { 'acme/web': '../../v1/user' },
      { 'acme/web': '' },
      { 'acme/web': 5 },
      many,
    ]) {
      failure(
        await client(admin).put(`${URL}/vercel`, { token: VERCEL_TOKEN, projects: wrong }),
        400,
      );
    }
    failure(await client(admin).put(`${URL}/vercel`, { token: VERCEL_TOKEN, teamId: 'a b' }), 400);
  });

  it('shows a project that disappeared later as an error', async () => {
    const admin = await loginAs('admin');
    await client(admin).put(`${URL}/vercel`, { token: VERCEL_TOKEN, projects });
    later(6);
    vi.spyOn(fakes.vercel, 'getProject').mockRejectedValue(vercel(404));
    const broken = await status(admin, 'vercel');
    expect(broken.status).toBe('error');
    expect(broken.details.error).toContain('prj_web (for acme/customer-web)');
  });

  it('changes the mapping without asking for the token again', async () => {
    const admin = await loginAs('admin');
    expect(failure(await client(admin).put(`${URL}/vercel`, { projects }), 422)).toContain(
      'No Vercel token is stored yet',
    );
    await client(admin).put(`${URL}/vercel`, { token: VERCEL_TOKEN, teamId: 'team_1' });
    const before = (await stored(admin, 'vercel'))!;
    const res = await client(admin).put(`${URL}/vercel`, { teamId: 'team_1', projects });
    expect(integrationDto.parse(res.body)).toMatchObject({
      status: 'connected',
      tokenLast4: '9876',
      connectedAt: before.connectedAt.toISOString(),
      details: { teamId: 'team_1', projects },
    });
    expect((await getVercelAccess(admin.organizationId))!.token).toBe(VERCEL_TOKEN);
    // The same settings once more are no change.
    await client(admin).put(`${URL}/vercel`, { teamId: 'team_1', projects });
    const entries = await auditOf(admin.organizationId, 'integration.updated');
    expect(entries.map((e) => e.metadata)).toEqual([
      { provider: 'vercel', account: 'team_1', changed: ['projects'] },
    ]);
    fakes.vercel.error = vercel(403);
    failure(await client(admin).put(`${URL}/vercel`, { teamId: 'team_2', projects: {} }), 422);
    expect((await getVercelAccess(admin.organizationId))!.projects).toEqual(projects);
  });

  it('says so when somebody else replaced the token while the mapping was checked', async () => {
    const admin = await loginAs('admin');
    await client(admin).put(`${URL}/vercel`, { token: VERCEL_TOKEN });
    vi.spyOn(fakes.vercel, 'getProject').mockImplementationOnce(async (id) => {
      await client(admin).put(`${URL}/vercel`, { token: `${VERCEL_TOKEN}new1` });
      return { id, name: id };
    });
    failure(await client(admin).put(`${URL}/vercel`, { projects }), 409);
    expect(await getVercelAccess(admin.organizationId)).toMatchObject({
      token: `${VERCEL_TOKEN}new1`,
      projects: {},
    });
  });
});
