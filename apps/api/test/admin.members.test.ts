import { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@bifrost/shared';
import { Membership, Organization, Session, User } from '../src/db/models';
import { randomToken, sha256Hex } from '../src/lib/crypto';
import { CSRF_COOKIE, CSRF_HEADER, REFRESH_COOKIE } from '../src/modules/auth/tokens';
import { apiKeyFor, auditOf, failure, join, memberDto, roleOf, withKey } from './admin.support';
import { client, loginAs, resetDatabase, testApp, type TestSession } from './helpers';

const ORG = '/api/v1/org';
const MEMBERS = `${ORG}/members`;

const url = (who: TestSession) => `${MEMBERS}/${String(who.userId)}`;

beforeEach(resetDatabase);

describe('changing a role', () => {
  it('follows the rules for every combination of people', async () => {
    const owner = await loginAs('owner');
    const people = {
      owner,
      admin: await join(owner, 'admin'),
      otherAdmin: await join(owner, 'admin'),
      developer: await join(owner, 'developer'),
    };
    const cases: Array<[keyof typeof people, keyof typeof people, Role, number, string?]> = [
      ['admin', 'owner', 'viewer', 409, 'keeps the owner role'],
      ['owner', 'owner', 'viewer', 409, 'keeps the owner role'],
      ['admin', 'admin', 'viewer', 403, 'own role'],
      ['admin', 'otherAdmin', 'viewer', 403, 'Only the owner'],
      ['admin', 'developer', 'admin', 403, 'Only the owner'],
      ['admin', 'developer', 'reviewer', 200],
      ['owner', 'developer', 'admin', 200],
      ['owner', 'otherAdmin', 'viewer', 200],
      ['developer', 'otherAdmin', 'viewer', 200],
    ];
    for (const [actor, target, role, status, text] of cases) {
      const res = await client(people[actor]).patch(url(people[target]), { role });
      if (status === 200) {
        expect(res.status, `${actor} → ${target}: ${role}`).toBe(200);
        expect(memberDto.parse(res.body)).toMatchObject({
          userId: String(people[target].userId),
          role,
        });
      } else {
        expect(failure(res, status)).toContain(text);
      }
    }
    expect(
      (await auditOf(owner.organizationId, 'member.role_changed')).map((e) => e.metadata),
    ).toEqual([
      { email: people.developer.email, from: 'developer', to: 'reviewer' },
      { email: people.developer.email, from: 'reviewer', to: 'admin' },
      { email: people.otherAdmin.email, from: 'admin', to: 'viewer' },
    ]);
  });

  it('takes effect with the next request of that person', async () => {
    const owner = await loginAs('owner');
    const admin = await join(owner, 'admin');
    expect((await client(admin).get('/api/v1/audit')).status).toBe(200);
    await client(owner).patch(url(admin), { role: 'viewer' });
    failure(await client(admin).get('/api/v1/audit'), 403);
  });

  it('refuses the owner role, unknown people and people of another organisation', async () => {
    const owner = await loginAs('owner');
    const member = await join(owner, 'viewer');
    const stranger = await loginAs('developer');
    failure(await client(owner).patch(url(member), { role: 'owner' }), 400);
    failure(await client(owner).patch(url(member), { role: 'root' }), 400);
    failure(await client(owner).patch(url(member), {}), 400);
    for (const id of [String(new Types.ObjectId()), 'not-an-id', String(stranger.userId)]) {
      failure(await client(owner).patch(`${MEMBERS}/${id}`, { role: 'viewer' }), 404);
      failure(await client(owner).delete(`${MEMBERS}/${id}`), 404);
    }
    expect(await roleOf(stranger)).toBe('developer');
    for (const role of ['viewer', 'developer', 'reviewer'] as const) {
      failure(await client(await join(owner, role)).patch(url(member), { role: 'developer' }), 403);
    }
    const key = await apiKeyFor(owner, ['jobs:sweep']);
    failure(await withKey(key, 'patch', url(member), { role: 'admin' }), 403);
  });

  it('writes no entry for a role the person already has', async () => {
    const owner = await loginAs('owner');
    const member = await join(owner, 'viewer');
    expect((await client(owner).patch(url(member), { role: 'viewer' })).status).toBe(200);
    expect(await auditOf(owner.organizationId)).toEqual([]);
  });

  it('logs a chain without gaps when several admins change the same person at once', async () => {
    const owner = await loginAs('owner');
    const admins = [owner, await join(owner, 'admin'), await join(owner, 'admin')];
    const member = await join(owner, 'viewer');
    const roles: Role[] = ['developer', 'reviewer', 'viewer'];
    const answers = await Promise.all(
      admins.flatMap((admin) => roles.map((role) => client(admin).patch(url(member), { role }))),
    );
    expect(answers.map((r) => r.status)).toEqual(Array.from({ length: 9 }, () => 200));
    const changes = await Promise.all(
      (await auditOf(owner.organizationId, 'member.role_changed')).map(
        (e) => e.metadata as { from: Role; to: Role },
      ),
    );
    // Every change starts from a role that another one, or the beginning, led to.
    const count = (list: Role[], role: Role) => list.filter((r) => r === role).length;
    const now = (await roleOf(member))!;
    for (const role of roles) {
      const reached =
        count(
          changes.map((c) => c.to),
          role,
        ) + (role === 'viewer' ? 1 : 0);
      const left =
        count(
          changes.map((c) => c.from),
          role,
        ) + (role === now ? 1 : 0);
      expect(reached, role).toBe(left);
    }
  });
});

describe('removing a member', () => {
  it('follows the rules for every combination of people', async () => {
    const owner = await loginAs('owner');
    const admin = await join(owner, 'admin');
    const otherAdmin = await join(owner, 'admin');
    const developer = await join(owner, 'developer');
    expect(failure(await client(owner).delete(url(owner)), 409)).toContain('cannot be removed');
    expect(failure(await client(admin).delete(url(owner)), 409)).toContain('cannot be removed');
    expect(failure(await client(admin).delete(url(otherAdmin)), 403)).toContain('Only the owner');
    failure(await client(developer).delete(url(otherAdmin)), 403);
    expect((await client(admin).delete(url(developer))).status).toBe(204);
    expect((await client(owner).delete(url(otherAdmin))).status).toBe(204);
    // Leaving is not the same as being thrown out by an equal.
    expect((await client(admin).delete(url(admin))).status).toBe(204);
    expect(await Membership.countDocuments({ organizationId: owner.organizationId })).toBe(1);
    expect((await auditOf(owner.organizationId, 'member.removed')).map((e) => e.metadata)).toEqual([
      { email: developer.email, role: 'developer' },
      { email: otherAdmin.email, role: 'admin' },
      { email: admin.email, role: 'admin' },
    ]);
  });

  it('ends access at once and leaves other organisations alone', async () => {
    const owner = await loginAs('owner');
    const member = await join(owner, 'reviewer');
    const elsewhere = await Organization.create({
      name: 'Other',
      slug: 'other',
      createdBy: member.userId,
    });
    await Membership.create({
      organizationId: elsewhere._id,
      userId: member.userId,
      role: 'owner',
    });
    const session = (organizationId: Types.ObjectId, refresh = randomToken()) =>
      Session.create({
        userId: member.userId,
        organizationId,
        familyId: randomToken(8),
        tokenHash: sha256Hex(refresh),
        expiresAt: new Date(Date.now() + 3600_000),
      }).then(() => refresh);
    const here = await session(owner.organizationId);
    const there = await session(elsewhere._id);

    expect((await client(member).get(ORG)).status).toBe(200);
    expect((await client(owner).delete(url(member))).status).toBe(204);
    failure(await client(member).get(ORG), 401);

    const refresh = (token: string) =>
      request(testApp())
        .post('/api/v1/auth/refresh')
        .set('Cookie', `${REFRESH_COOKIE}=${token}; ${CSRF_COOKIE}=x`)
        .set(CSRF_HEADER, 'x');
    failure(await refresh(here), 401);
    const other = await refresh(there);
    expect(other.status).toBe(200);
    expect(other.body.activeOrganizationId).toBe(String(elsewhere._id));
    // A browser that renews the session of a removed person is no break-in.
    expect(await auditOf(owner.organizationId, 'auth.refresh_reuse_detected')).toEqual([]);
    expect(await User.countDocuments({ _id: member.userId })).toBe(1);
  });

  it('names the API keys the person created and may still know', async () => {
    const owner = await loginAs('owner');
    const admin = await join(owner, 'admin');
    const key = await apiKeyFor(admin, ['pull_requests:read']);
    await apiKeyFor(owner, ['pull_requests:read']);
    await client(owner).delete(url(admin));
    const [entry] = await auditOf(owner.organizationId, 'member.removed');
    expect(entry!.metadata).toEqual({
      email: admin.email,
      role: 'admin',
      activeApiKeys: [key.slice(0, 12)],
    });
  });

  it('happens once when two admins remove the same person', async () => {
    const owner = await loginAs('owner');
    const admins = [owner, await join(owner, 'admin'), await join(owner, 'admin')];
    const member = await join(owner, 'developer');
    const answers = await Promise.all(admins.map((admin) => client(admin).delete(url(member))));
    expect(answers.map((r) => r.status).sort()).toEqual([204, 404, 404]);
    expect(await auditOf(owner.organizationId, 'member.removed')).toHaveLength(1);
  });
});

describe('two people acting on the same member', () => {
  /** Lets `meanwhile` happen after the rules were checked and before the change is written. */
  function interrupt(
    method: 'findOneAndDelete' | 'findOneAndUpdate',
    meanwhile: () => Promise<unknown>,
  ) {
    const original = Membership[method].bind(Membership) as (...args: unknown[]) => unknown;
    return vi.spyOn(Membership, method).mockImplementationOnce(((...args: unknown[]) => ({
      lean: async () => {
        await meanwhile();
        return (original(...args) as { lean(): Promise<unknown> }).lean();
      },
    })) as never);
  }
  const promote = (member: TestSession, role: Role) =>
    Membership.collection.updateOne({ userId: member.userId }, { $set: { role } });

  it('does not let an admin remove somebody whom the owner has just made an admin', async () => {
    const owner = await loginAs('owner');
    const admin = await join(owner, 'admin');
    const member = await join(owner, 'developer');
    interrupt('findOneAndDelete', () => promote(member, 'admin'));
    expect(failure(await client(admin).delete(url(member)), 403)).toContain('Only the owner');
    expect(await roleOf(member)).toBe('admin');
    expect(await auditOf(owner.organizationId)).toEqual([]);
  });

  it('does not let an admin demote somebody whom the owner has just made an admin', async () => {
    const owner = await loginAs('owner');
    const admin = await join(owner, 'admin');
    const member = await join(owner, 'developer');
    interrupt('findOneAndUpdate', () => promote(member, 'admin'));
    failure(await client(admin).patch(url(member), { role: 'viewer' }), 403);
    expect(await roleOf(member)).toBe('admin');
  });

  it('logs the role that was really replaced', async () => {
    const owner = await loginAs('owner');
    const member = await join(owner, 'viewer');
    interrupt('findOneAndUpdate', () => promote(member, 'reviewer'));
    expect((await client(owner).patch(url(member), { role: 'developer' })).status).toBe(200);
    expect((await auditOf(owner.organizationId))[0]!.metadata).toMatchObject({
      from: 'reviewer',
      to: 'developer',
    });
  });

  it('checks the acting person again, not only the member', async () => {
    const owner = await loginAs('owner');
    const admin = await join(owner, 'admin');
    const member = await join(owner, 'viewer');
    interrupt('findOneAndUpdate', async () => {
      await promote(admin, 'viewer');
      await promote(member, 'developer');
    });
    failure(await client(admin).patch(url(member), { role: 'reviewer' }), 403);
    expect(await roleOf(member)).toBe('developer');
  });

  it('holds when removal and promotion really run side by side', async () => {
    const owner = await loginAs('owner');
    const admin = await join(owner, 'admin');
    for (let round = 0; round < 12; round++) {
      const member = await join(owner, 'developer');
      const [removal, promotion] = await Promise.all([
        client(admin).delete(url(member)),
        client(owner).patch(url(member), { role: 'admin' }),
      ]);
      const outcome = [removal.status, promotion.status, await roleOf(member)];
      // Either the removal came first and the promotion found nobody, or the other way round.
      expect([
        [204, 404, null],
        [403, 200, 'admin'],
      ]).toContainEqual(outcome);
    }
  });
});
