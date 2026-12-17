import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ApiKeyDTO, CreatedSecretDTO } from '@bifrost/shared';
import { ApiKey } from '../src/db/models';
import { sha256Hex } from '../src/lib/crypto';
import { apiKeyDto, apiKeyFor, auditOf, failure, withKey } from './admin.support';
import { client, loginAs, resetDatabase, type TestSession } from './helpers';
import { fakes, resetFakes } from './setup';

const URL = '/api/v1/api-keys';
/** Any route that a key with the right scope may use. */
const SWEEP = '/api/v1/jobs/sweep';
const createdDto = z.strictObject({ resource: apiKeyDto, secret: z.string() });

async function create(session: TestSession, body: object): Promise<CreatedSecretDTO<ApiKeyDTO>> {
  const res = await client(session).post(URL, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return createdDto.parse(res.body);
}

const list = async (session: TestSession) =>
  z.array(apiKeyDto).parse((await client(session).get(URL)).body);

/** 403 instead of 401 proves that the key was recognised. */
const recognised = async (secret: string) => (await withKey(secret, 'get', URL)).status === 403;

beforeEach(async () => {
  await resetDatabase();
  resetFakes();
});

describe('creating an API key', () => {
  it('shows the key once and stores only its hash', async () => {
    const admin = await loginAs('admin');
    const { resource, secret } = await create(admin, {
      name: '  Nightly sweep ',
      scopes: ['jobs:sweep', 'analytics:read', 'jobs:sweep'],
    });
    expect(secret).toMatch(/^bfk_[\w-]{43}$/);
    expect(resource).toMatchObject({
      name: 'Nightly sweep',
      prefix: secret.slice(0, 12),
      scopes: ['jobs:sweep', 'analytics:read'],
      expiresAt: null,
      lastUsedAt: null,
    });
    const doc = (await ApiKey.findById(resource.id).lean())!;
    expect(doc.keyHash).toBe(sha256Hex(secret));
    expect(JSON.stringify(doc)).not.toContain(secret);

    const again = await client(admin).get(URL);
    expect(await list(admin)).toEqual([resource]);
    expect(again.text).not.toContain(secret.slice(12));
    expect(again.text).not.toContain(doc.keyHash);

    const [entry] = await auditOf(admin.organizationId);
    expect(entry).toMatchObject({
      action: 'api_key.created',
      target: { type: 'api_key', id: resource.id },
      metadata: { name: 'Nightly sweep', prefix: resource.prefix, scopes: resource.scopes },
    });
    expect(JSON.stringify(entry)).not.toContain(secret.slice(12));
  });

  it('calculates the day on which the key expires', async () => {
    const admin = await loginAs('admin');
    fakes.now = new Date('2026-03-01T12:00:00.000Z');
    const { resource } = await create(admin, {
      name: 'Short',
      scopes: ['analytics:read'],
      expiresInDays: 30,
    });
    expect(resource.expiresAt).toBe('2026-03-31T12:00:00.000Z');
  });

  it('refuses requests without a name, a known scope or a sensible lifetime', async () => {
    const admin = await loginAs('admin');
    const scopes = ['analytics:read'];
    for (const body of [
      {},
      { name: ' ', scopes },
      { name: 'x'.repeat(101), scopes },
      { name: 'x', scopes: [] },
      { name: 'x', scopes: ['admin'] },
      { name: 'x', scopes, expiresInDays: 0 },
      { name: 'x', scopes, expiresInDays: 366 },
      { name: 'x', scopes, expiresInDays: 1.5 },
    ]) {
      failure(await client(admin).post(URL, body), 400);
    }
    expect(await ApiKey.countDocuments()).toBe(0);
  });
});

describe('using an API key', () => {
  it('opens only what its scopes name, and never the key management', async () => {
    const admin = await loginAs('admin');
    const { secret } = await create(admin, { name: 'Reader', scopes: ['analytics:read'] });
    expect(failure(await withKey(secret, 'post', SWEEP), 403)).toContain('jobs:sweep');
    for (const method of ['get', 'post'] as const) {
      failure(await withKey(secret, method, URL, method === 'post' ? {} : undefined), 403);
    }
    failure(await withKey(secret, 'delete', `${URL}/${'0'.repeat(24)}`), 403);
    failure(await withKey(`${secret}x`, 'get', URL), 401);
    failure(await withKey('bfk_', 'get', URL), 401);
    failure(await withKey('something else', 'get', URL), 401);
  });

  it('ends with the day of expiry, and the key stays in the list', async () => {
    const admin = await loginAs('admin');
    const { resource, secret } = await create(admin, {
      name: 'Short',
      scopes: ['analytics:read'],
      expiresInDays: 1,
    });
    expect(await recognised(secret)).toBe(true);
    await ApiKey.updateOne({ _id: resource.id }, { $set: { expiresAt: new Date(Date.now() - 1) } });
    expect(failure(await withKey(secret, 'get', URL), 401)).toContain('Invalid or revoked');
    expect((await list(admin)).map((k) => k.id)).toEqual([resource.id]);
  });
});

describe('revoking an API key', () => {
  it('works with the next request', async () => {
    const admin = await loginAs('admin');
    const { resource, secret } = await create(admin, { name: 'Old', scopes: ['analytics:read'] });
    const kept = await create(admin, { name: 'Other', scopes: ['analytics:read'] });
    expect(await recognised(secret)).toBe(true);
    expect((await client(admin).delete(`${URL}/${resource.id}`)).status).toBe(204);
    failure(await withKey(secret, 'get', URL), 401);
    expect(await recognised(kept.secret)).toBe(true);
    expect((await list(admin)).map((k) => k.name)).toEqual(['Other']);
    expect((await auditOf(admin.organizationId, 'api_key.revoked'))[0]).toMatchObject({
      target: { type: 'api_key', id: resource.id },
      metadata: { name: 'Old', prefix: resource.prefix },
    });
  });

  it('happens once, whoever else tries', async () => {
    const admin = await loginAs('admin');
    const { resource } = await create(admin, { name: 'Old', scopes: ['analytics:read'] });
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => client(admin).delete(`${URL}/${resource.id}`)),
    );
    expect(answers.map((r) => r.status).sort()).toEqual([204, 404, 404, 404]);
    expect(await auditOf(admin.organizationId, 'api_key.revoked')).toHaveLength(1);
  });

  it('does not reach keys of another organisation', async () => {
    const [a, b] = [await loginAs('owner'), await loginAs('owner')];
    const { resource, secret } = await create(a, { name: 'A', scopes: ['analytics:read'] });
    failure(await client(b).delete(`${URL}/${resource.id}`), 404);
    failure(await client(b).delete(`${URL}/not-an-id`), 404);
    expect(await list(b)).toEqual([]);
    expect(await recognised(secret)).toBe(true);
  });

  it('is for admins', async () => {
    const owner = await loginAs('owner');
    const { resource } = await create(owner, { name: 'K', scopes: ['analytics:read'] });
    for (const role of ['viewer', 'developer', 'reviewer'] as const) {
      const member = client(await loginAs(role, { organizationId: owner.organizationId }));
      failure(await member.get(URL), 403);
      failure(await member.post(URL, { name: 'x', scopes: ['analytics:read'] }), 403);
      failure(await member.delete(`${URL}/${resource.id}`), 403);
    }
    failure(await client(null).get(URL), 401);
    const key = await apiKeyFor(owner, ['jobs:sweep']);
    failure(await withKey(key, 'delete', `${URL}/${resource.id}`), 403);
    const admin = await loginAs('admin', { organizationId: owner.organizationId });
    expect((await client(admin).delete(`${URL}/${resource.id}`)).status).toBe(204);
  });
});
