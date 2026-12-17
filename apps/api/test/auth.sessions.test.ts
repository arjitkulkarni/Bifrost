import request, { type Response } from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeDTO } from '@bifrost/shared';
import { AuditLog, Membership, Organization, Session } from '../src/db/models';
import { sha256Hex } from '../src/lib/crypto';
import { ORGANIZATION_HEADER } from '../src/middleware/auth';
import { revokeFamily } from '../src/modules/auth/service';
import { CSRF_HEADER } from '../src/modules/auth/tokens';
import { resetDatabase, testApp } from './helpers';

/** Accounts and sessions through HTTP, with the cookies a browser would keep. */

const PERSON = {
  name: 'Ada Lindqvist',
  email: 'ada@example.test',
  password: 'correct-horse-9',
  organizationName: 'Northwind',
};

type Cookies = Record<string, string>;

/** What a browser has after this answer. Tabs of one browser start with the same cookies. */
function cookiesAfter(response: Response, before: Cookies = {}): Cookies {
  const cookies = { ...before };
  for (const line of (response.get('Set-Cookie') ?? []) as string[]) {
    const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
    if (value) cookies[name!] = value;
    else delete cookies[name!];
  }
  return cookies;
}

const send = (method: 'get' | 'post', path: string, cookies: Cookies, body?: object) =>
  request(testApp())
    [method](`/api/v1${path}`)
    .set(
      'Cookie',
      Object.entries(cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join('; '),
    )
    .set(CSRF_HEADER, cookies.bf_csrf ?? '')
    .send(body);

const register = async (person: Partial<typeof PERSON> = {}) => {
  const response = await send('post', '/auth/register', {}, { ...PERSON, ...person });
  expect(response.status).toBe(201);
  return { me: response.body as MeDTO, cookies: cookiesAfter(response) };
};
const refresh = (cookies: Cookies) => send('post', '/auth/refresh', cookies);
const sessionOf = (cookies: Cookies) => Session.findOne({ tokenHash: sha256Hex(cookies.bf_rt!) });

/** Pretends that the token was exchanged a while ago. */
const exchangedAgo = async (cookies: Cookies, ms: number) => {
  const session = (await sessionOf(cookies))!;
  expect(session.rotatedAt).not.toBeNull();
  await Session.updateOne({ _id: session._id }, { $set: { rotatedAt: new Date(Date.now() - ms) } });
};

beforeEach(resetDatabase);

describe('an account', () => {
  it('is created together with its organisation, and is signed in', async () => {
    const { me, cookies } = await register();
    expect(me).toMatchObject({
      user: { name: PERSON.name, email: PERSON.email },
      role: 'owner',
      memberships: [{ organizationName: 'Northwind', role: 'owner' }],
    });
    const again = await send('get', '/auth/me', cookies);
    expect(again.body).toEqual(me);
  });

  it('keeps its tokens away from scripts and shows them in no answer', async () => {
    const response = await send('post', '/auth/register', {}, PERSON);
    const lines = response.get('Set-Cookie') as unknown as string[];
    const line = (name: string) => lines.find((l) => l.startsWith(`${name}=`))!;
    expect(line('bf_at')).toMatch(/Path=\/api;.*HttpOnly/);
    expect(line('bf_rt')).toMatch(/Path=\/api\/v1\/auth;.*HttpOnly/);
    expect(line('bf_csrf')).not.toContain('HttpOnly');
    const cookies = cookiesAfter(response);
    expect(response.text).not.toContain(cookies.bf_at);
    expect(response.text).not.toContain(cookies.bf_rt);
    expect(await Session.countDocuments({ tokenHash: cookies.bf_rt })).toBe(0);
  });

  it('is refused for an address that has one, whatever its spelling', async () => {
    await register();
    const second = await send(
      'post',
      '/auth/register',
      {},
      {
        ...PERSON,
        email: ' ADA@Example.test ',
      },
    );
    expect(second.status).toBe(409);
    expect(second.body.error.message).toContain('Sign in instead');
    expect(await Organization.countDocuments()).toBe(1);
  });

  it('does not say whether an address is known when signing in fails', async () => {
    await register();
    const wrong = await send('post', '/auth/login', {}, { ...PERSON, password: 'wrong-horse-9' });
    const unknown = await send('post', '/auth/login', {}, { ...PERSON, email: 'bo@example.test' });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });
});

describe('renewing a session', () => {
  it('exchanges the token and keeps the person signed in', async () => {
    const { me, cookies } = await register();
    const response = await refresh(cookies);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(me);
    const renewed = cookiesAfter(response, cookies);
    expect(renewed.bf_rt).not.toBe(cookies.bf_rt);
    expect(renewed.bf_csrf).toBe(cookies.bf_csrf);
    expect((await send('get', '/auth/me', renewed)).status).toBe(200);
  });

  it('works for two tabs at the same moment', async () => {
    const { cookies } = await register();
    const answers = await Promise.all([refresh(cookies), refresh(cookies), refresh(cookies)]);
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    for (const answer of answers)
      expect((await refresh(cookiesAfter(answer, cookies))).status).toBe(200);
    expect(await AuditLog.countDocuments({ action: 'auth.refresh_reuse_detected' })).toBe(0);
  });

  it('works again when the answer was lost, but only for a moment', async () => {
    const { cookies } = await register();
    await refresh(cookies);
    await exchangedAgo(cookies, 10_000);
    expect((await refresh(cookies)).status).toBe(200);
    // The second use must not start a new moment.
    const { rotatedAt } = (await sessionOf(cookies))!;
    expect(Date.now() - rotatedAt!.getTime()).toBeGreaterThan(9_000);
  });

  it('with a token from long ago ends every session of that sign-in', async () => {
    const { cookies } = await register();
    const newest = cookiesAfter(await refresh(cookies), cookies);
    await exchangedAgo(cookies, 60_000);

    const stolen = await refresh(cookies);
    expect(stolen.status).toBe(401);
    expect(cookiesAfter(stolen, cookies)).toEqual({});
    expect((await refresh(newest)).status).toBe(401);
    expect(await AuditLog.countDocuments({ action: 'auth.refresh_reuse_detected' })).toBe(2);
  });

  it('leaves the sign-ins of other browsers alone', async () => {
    const { cookies } = await register();
    const other = cookiesAfter(await send('post', '/auth/login', {}, PERSON));
    await refresh(cookies);
    await exchangedAgo(cookies, 60_000);
    await refresh(cookies);
    expect((await refresh(other)).status).toBe(200);
  });

  it('stays in the organisation that another tab has switched to', async () => {
    const { me, cookies } = await register();
    const { me: theirs } = await register({
      email: 'bo@example.test',
      organizationName: 'Contoso',
    });
    const userId = me.user.id;
    const organizationId = theirs.activeOrganizationId;
    await Membership.create({ userId, organizationId, role: 'viewer' });

    const first = cookiesAfter(await refresh(cookies), cookies);
    await send('post', '/auth/switch-org', first, { organizationId });
    const late = await refresh(cookies);
    expect(late.body).toMatchObject({ activeOrganizationId: organizationId, role: 'viewer' });
  });

  it('does not bring a session back that was ended at that moment', async () => {
    const { cookies } = await register();
    const { familyId } = (await sessionOf(cookies))!;
    const create = Session.create.bind(Session) as (row: object) => Promise<unknown>;
    const spy = vi.spyOn(Session, 'create').mockImplementationOnce((async (row: object) => {
      await revokeFamily(familyId, 'logout');
      return create(row);
    }) as never);
    const response = await refresh(cookies);
    spy.mockRestore();
    expect(response.status).toBe(401);
    expect(await Session.countDocuments({ familyId, revokedAt: null })).toBe(0);
  });

  it('is refused without a token and with one that was made up', async () => {
    expect((await refresh({})).status).toBe(401);
    expect((await refresh({ bf_rt: 'made-up', bf_csrf: 'x'.repeat(32) })).status).toBe(401);
  });
});

describe('signing out', () => {
  it('ends this sign-in and no other one', async () => {
    const { cookies } = await register();
    const other = cookiesAfter(await send('post', '/auth/login', {}, PERSON));
    const response = await send('post', '/auth/logout', cookies);
    expect(response.status).toBe(204);
    expect(cookiesAfter(response, cookies)).toEqual({});
    expect((await refresh(cookies)).status).toBe(401);
    expect((await refresh(other)).status).toBe(200);
  });

  it('needs the CSRF token, so another site cannot do it', async () => {
    const { cookies } = await register();
    const { bf_csrf: _, ...withoutCsrf } = cookies;
    expect((await send('post', '/auth/logout', withoutCsrf)).status).toBe(403);
    expect((await refresh(cookies)).status).toBe(200);
  });
});

describe('a tab that shows another organisation than the active one', () => {
  it('is told so instead of being given the data of the active one', async () => {
    const { me, cookies } = await register();
    const shows = (id: string) => send('get', '/projects', cookies).set(ORGANIZATION_HEADER, id);

    expect((await shows(me.activeOrganizationId)).status).toBe(200);
    const behind = await shows('a'.repeat(24));
    expect(behind.status).toBe(409);
    expect(behind.body.error.code).toBe('organization_changed');
    expect((await send('get', '/projects', cookies)).status).toBe(200);
  });

  it('cannot change anything either, but can still ask who is signed in', async () => {
    const { cookies } = await register();
    const change = await send('post', '/projects', cookies, { name: 'Storefront' }).set(
      ORGANIZATION_HEADER,
      'a'.repeat(24),
    );
    expect(change.body.error.code).toBe('organization_changed');
    expect((await send('get', '/projects', cookies)).body).toEqual([]);
    const me = await send('get', '/auth/me', cookies).set(ORGANIZATION_HEADER, 'a'.repeat(24));
    expect(me.status).toBe(200);
  });
});
