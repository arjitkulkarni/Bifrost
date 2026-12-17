import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Membership, Organization } from '../src/db/models';
import {
  apiKeyFor,
  auditOf,
  failure,
  join,
  memberDto,
  organizationDto,
  roleOf,
  withKey,
} from './admin.support';
import { client, loginAs, resetDatabase } from './helpers';

const ORG = '/api/v1/org';
const MEMBERS = `${ORG}/members`;

beforeEach(resetDatabase);

describe('the organisation', () => {
  it('shows its settings to every member and to nobody else', async () => {
    const owner = await loginAs('owner');
    const body = organizationDto.parse((await client(await join(owner, 'viewer')).get(ORG)).body);
    expect(body).toMatchObject({
      id: String(owner.organizationId),
      settings: { aiEnabled: true, aiModel: null, dataRetentionDays: 90 },
    });
    failure(await client(null).get(ORG), 401);
    failure(await withKey(await apiKeyFor(owner, ['analytics:read']), 'get', ORG), 403);
  });

  it('changes the fields that were sent and logs only what is new', async () => {
    const admin = await loginAs('admin');
    const before = (await Organization.findById(admin.organizationId).lean())!;
    const res = await client(admin).patch(ORG, {
      name: '  Heimdall Labs ',
      aiEnabled: true,
      dataRetentionDays: 30,
    });
    expect(res.status).toBe(200);
    expect(organizationDto.parse(res.body)).toMatchObject({
      name: 'Heimdall Labs',
      slug: before.slug,
      settings: { aiEnabled: true, aiModel: null, dataRetentionDays: 30 },
    });
    expect(organizationDto.parse((await client(admin).get(ORG)).body)).toEqual(res.body);
    const [entry] = await auditOf(admin.organizationId);
    expect(entry).toMatchObject({
      action: 'organization.updated',
      actor: { type: 'user', id: String(admin.userId) },
      target: { type: 'organization', id: String(admin.organizationId) },
      metadata: { name: 'Heimdall Labs', dataRetentionDays: 30 },
    });
    expect(entry!.metadata).not.toHaveProperty('aiEnabled');
  });

  it('can set and clear the model, and writes no entry when nothing changes', async () => {
    const admin = await loginAs('admin');
    expect((await client(admin).patch(ORG, { aiModel: 'grok-4.3' })).body.settings.aiModel).toBe(
      'grok-4.3',
    );
    expect((await client(admin).patch(ORG, { aiModel: null })).body.settings.aiModel).toBeNull();
    expect((await client(admin).patch(ORG, { aiModel: null })).status).toBe(200);
    expect((await client(admin).patch(ORG, {})).status).toBe(200);
    expect((await auditOf(admin.organizationId)).map((e) => e.metadata)).toEqual([
      { aiModel: 'grok-4.3' },
      { aiModel: null },
    ]);
  });

  it('refuses values outside the limits and people below admin', async () => {
    const owner = await loginAs('owner');
    for (const body of [
      { name: ' a ' },
      { name: 'x'.repeat(101) },
      { dataRetentionDays: 6 },
      { dataRetentionDays: 3_651 },
      { dataRetentionDays: 30.5 },
      { dataRetentionDays: '30' },
      { aiEnabled: 'yes' },
      { aiModel: '' },
    ]) {
      failure(await client(owner).patch(ORG, body), 400);
    }
    for (const role of ['viewer', 'developer', 'reviewer'] as const) {
      failure(await client(await join(owner, role)).patch(ORG, { name: 'Taken over' }), 403);
    }
    expect((await Organization.findById(owner.organizationId).lean())!.name).not.toBe('Taken over');
    expect(await auditOf(owner.organizationId)).toEqual([]);
  });

  it('keeps both changes when two admins save different settings at once', async () => {
    const owner = await loginAs('owner');
    const admin = await join(owner, 'admin');
    await Promise.all([
      client(owner).patch(ORG, { aiEnabled: false }),
      client(admin).patch(ORG, { dataRetentionDays: 14 }),
      client(admin).patch(ORG, { aiModel: 'grok-4.3' }),
    ]);
    expect((await client(owner).get(ORG)).body.settings).toEqual({
      aiEnabled: false,
      aiModel: 'grok-4.3',
      dataRetentionDays: 14,
    });
  });
});

describe('listing and adding members', () => {
  it('lists the members in the order in which they joined, without anyone else', async () => {
    const owner = await loginAs('owner');
    const viewer = await join(owner, 'viewer');
    const admin = await join(owner, 'admin');
    await loginAs('owner');
    const res = await client(viewer).get(MEMBERS);
    const members = z.array(memberDto).parse(res.body);
    expect(members.map((m) => [m.userId, m.role])).toEqual([
      [String(owner.userId), 'owner'],
      [String(viewer.userId), 'viewer'],
      [String(admin.userId), 'admin'],
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/hash|scrypt/i);
  });

  it('adds someone who has an account, whatever the spelling of the address', async () => {
    const admin = await loginAs('admin');
    const other = await loginAs('owner', { email: 'grace@example.test', name: 'Grace Hopper' });
    const res = await client(admin).post(MEMBERS, {
      email: ' Grace@Example.TEST ',
      role: 'reviewer',
    });
    expect(res.status).toBe(201);
    expect(memberDto.parse(res.body)).toMatchObject({
      userId: String(other.userId),
      name: 'Grace Hopper',
      email: 'grace@example.test',
      role: 'reviewer',
    });
    expect((await auditOf(admin.organizationId))[0]).toMatchObject({
      action: 'member.added',
      target: { type: 'member', id: String(other.userId) },
      metadata: { email: 'grace@example.test', role: 'reviewer' },
    });
    // The person keeps the role in the other organisation.
    expect(await roleOf(other)).toBe('owner');
  });

  it('explains why somebody cannot be added', async () => {
    const admin = await loginAs('admin');
    const add = (email: string, role: string) => client(admin).post(MEMBERS, { email, role });
    expect(failure(await add('nobody@example.test', 'viewer'), 404)).toContain('register first');
    expect(failure(await add(admin.email, 'viewer'), 409)).toContain('already a member');
    failure(await add(admin.email, 'owner'), 400);
    failure(await add('not an address', 'viewer'), 400);
    const other = await loginAs('viewer');
    expect(failure(await add(other.email, 'admin'), 403)).toContain('Only the owner');
    expect(await Membership.countDocuments({ organizationId: admin.organizationId })).toBe(1);
    expect(await auditOf(admin.organizationId)).toEqual([]);
  });

  it('lets the owner add an admin, and nobody below admin add anyone', async () => {
    const owner = await loginAs('owner');
    const other = await loginAs('viewer');
    for (const role of ['viewer', 'developer', 'reviewer'] as const) {
      const member = await join(owner, role);
      failure(await client(member).post(MEMBERS, { email: other.email, role: 'viewer' }), 403);
    }
    const res = await client(owner).post(MEMBERS, { email: other.email, role: 'admin' });
    expect(res.status).toBe(201);
  });

  it('adds a person once when two admins do it at the same time', async () => {
    const owner = await loginAs('owner');
    const admin = await join(owner, 'admin');
    const other = await loginAs('viewer');
    const answers = await Promise.all([
      client(owner).post(MEMBERS, { email: other.email, role: 'developer' }),
      client(admin).post(MEMBERS, { email: other.email, role: 'viewer' }),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await auditOf(owner.organizationId, 'member.added')).toHaveLength(1);
  });
});
