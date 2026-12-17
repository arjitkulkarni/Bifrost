import { Types } from 'mongoose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditLogDTO } from '@bifrost/shared';
import { AuditLog } from '../src/db/models';
import { computeAuditHash } from '../src/modules/audit/service';
import {
  apiKeyFor,
  auditLogDto,
  auditOf,
  auditVerifyDto,
  failure,
  paginatedOf,
  record,
  withKey,
} from './admin.support';
import { client, loginAs, resetDatabase, type TestSession } from './helpers';

const URL = '/api/v1/audit';
const listDto = paginatedOf(auditLogDto);

/** What the log of `session` shows for a search, as sequence numbers. */
async function found(session: TestSession, q: string): Promise<number[]> {
  const res = await client(session).get(`${URL}?q=${encodeURIComponent(q)}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const page = listDto.parse(res.body);
  expect(page.total).toBe(page.items.length);
  return page.items.map((e) => e.seq).sort((a, b) => a - b);
}

beforeEach(resetDatabase);

describe('GET /audit', () => {
  it('returns the newest entry first, in pages, exactly as the contract says', async () => {
    const admin = await loginAs('admin');
    for (let i = 1; i <= 5; i++) await record(admin, { metadata: { name: `Project ${i}` } });

    const first = listDto.parse((await client(admin).get(`${URL}?pageSize=2`)).body);
    expect(first).toMatchObject({ page: 1, pageSize: 2, total: 5, totalPages: 3 });
    expect(first.items.map((e) => e.seq)).toEqual([5, 4]);

    const last = listDto.parse((await client(admin).get(`${URL}?pageSize=2&page=3`)).body);
    expect(last.items.map((e) => e.metadata)).toEqual([{ name: 'Project 1' }]);

    const oldest = listDto.parse((await client(admin).get(`${URL}?order=asc&pageSize=2`)).body);
    expect(oldest.items.map((e) => e.seq)).toEqual([1, 2]);

    const beyond = listDto.parse((await client(admin).get(`${URL}?page=9007199254740991`)).body);
    expect(beyond).toMatchObject({ items: [], total: 5 });
  });

  it('gives the browser everything it needs to recalculate the chain', async () => {
    const admin = await loginAs('owner');
    await record(admin, {
      metadata: { changed: ['name'], note: 'a "quoted" text' },
      ip: '203.0.113.7',
    });
    await record(admin, { metadata: {} });
    const { items } = (await client(admin).get(`${URL}?order=asc`)).body as {
      items: AuditLogDTO[];
    };
    let prevHash = '0'.repeat(64);
    for (const { id: _id, prevHash: prev, hash, ...fields } of items) {
      expect(prev).toBe(prevHash);
      prevHash = computeAuditHash(prevHash, {
        organizationId: String(admin.organizationId),
        ...fields,
      });
      expect(hash).toBe(prevHash);
    }
  });

  it('filters by action and target', async () => {
    const admin = await loginAs('admin');
    const target = { type: 'repository', id: String(new Types.ObjectId()) };
    await record(admin, { action: 'repository.connected', target });
    await record(admin, { action: 'repository.disconnected', target });
    await record(admin, { action: 'project.created' });
    const seqs = async (query: string) =>
      ((await client(admin).get(`${URL}?${query}`)).body as { items: AuditLogDTO[] }).items.map(
        (e) => e.seq,
      );
    expect(await seqs('action=repository.connected')).toEqual([1]);
    expect(await seqs('action=repository')).toEqual([]);
    expect(await seqs('targetType=repository')).toEqual([2, 1]);
    expect(await seqs(`targetId=${target.id}&action=repository.disconnected`)).toEqual([2]);
    expect(await seqs(`targetType=repository&q=disconnected`)).toEqual([2]);
  });

  it('finds words in the action, actor, target and metadata', async () => {
    const admin = await loginAs('admin');
    const repository = 'acme/customer-api';
    await record(admin, { action: 'repository.connected', metadata: { repository } });
    await record(admin, {
      action: 'decision.recorded',
      actor: { type: 'system', id: null, name: null },
      target: { type: 'pull_request', id: null },
      metadata: { repository, number: 214, decision: 'BLOCKED', score: 71.5 },
    });
    await record(admin, {
      action: 'policy.updated',
      actor: { type: 'user', id: null, name: 'Émile Özdemir' },
      metadata: { name: 'Checkout', changed: ['weights', 'bands'], nested: { deep: { er: 'x9' } } },
    });

    expect(await found(admin, 'customer-api')).toEqual([1, 2]);
    expect(await found(admin, 'BLOCKED customer-api')).toEqual([2]);
    expect(await found(admin, '  api   blocked ')).toEqual([2]);
    expect(await found(admin, 'lovelace')).toEqual([1]);
    expect(await found(admin, 'émile ÖZDEMIR')).toEqual([3]);
    expect(await found(admin, 'pull_request')).toEqual([2]);
    expect(await found(admin, '#214')).toEqual([2]);
    expect(await found(admin, '#3')).toEqual([3]);
    expect(await found(admin, '71.5')).toEqual([2]);
    expect(await found(admin, 'weights')).toEqual([3]);
    expect(await found(admin, 'x9')).toEqual([3]);
    expect(await found(admin, 'blocked weights')).toEqual([]);
    expect(await found(admin, '')).toEqual([1, 2, 3]);
  });

  it('takes every character of a search literally', async () => {
    const admin = await loginAs('admin');
    await record(admin, { metadata: { name: 'plain text' } });
    await record(admin, { metadata: { name: 'odd (a+)+$ [x] .* ^y| \\d {1} $where' } });
    for (const pattern of [
      '.*',
      '(a+)+$',
      '[x]',
      '^y|',
      '\\d',
      '{1}',
      '$where',
      '\\',
      '$',
      '(',
      '[',
    ]) {
      expect(await found(admin, pattern), pattern).toEqual([2]);
    }
    for (const pattern of ['^', '|', 'p.ain', '[a-z]+', '(?i)PLAIN', '\\w+', '{"$ne":null}']) {
      expect(await found(admin, pattern), pattern).not.toContain(1);
    }
    // MongoDB refuses a null byte in a pattern. Here it only separates words.
    expect(await found(admin, 'plain\0text')).toEqual([1]);
    expect(await found(admin, '\0')).toEqual([1, 2]);
  });

  it('stays quick for a pattern that would make a regular expression explode', async () => {
    const admin = await loginAs('admin');
    await record(admin, { metadata: { name: 'a'.repeat(5_000) } });
    const started = Date.now();
    expect(await found(admin, '(a+)+(a+)+(a+)+(a+)+(a+)+b')).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('takes nothing but text and numbers', async () => {
    const admin = await loginAs('admin');
    await record(admin, {});
    for (const query of ['q=a&q=b', 'action=a&action=b', 'page=0', 'page=x', 'pageSize=101']) {
      failure(await client(admin).get(`${URL}?${query}`), 400);
    }
    failure(await client(admin).get(`${URL}?q=${'x'.repeat(101)}`), 400);
    // Not an operator but a parameter with an odd name, which is ignored like any unknown one.
    for (const query of ['action[$ne]=x', 'q[$regex]=.*', 'targetId[$gt]=']) {
      const page = listDto.parse((await client(admin).get(`${URL}?${query}`)).body);
      expect(page.total).toBe(1);
    }
  });

  it('never shows an entry of another organisation', async () => {
    const [a, b] = [await loginAs('owner'), await loginAs('owner')];
    const target = { type: 'project', id: 'shared-id' };
    await record(a, { metadata: { name: 'shared word' }, target });
    await record(b, { metadata: { name: 'shared word' }, target });
    await record(b, { metadata: { organizationId: String(a.organizationId) } });
    for (const query of [
      '',
      'q=shared',
      'q=.*',
      `targetId=${target.id}`,
      `q=${String(b.userId)}`,
    ]) {
      const page = listDto.parse((await client(a).get(`${URL}?${query}`)).body);
      expect(page.items.map((e) => e.actor.id)).not.toContain(String(b.userId));
      expect(page.total).toBeLessThanOrEqual(1);
    }
    // Naming the other organisation changes nothing.
    const asked = await client(a).get(`${URL}?organizationId=${String(b.organizationId)}`);
    expect(listDto.parse(asked.body).items.map((e) => e.actor.id)).toEqual([String(a.userId)]);
  });

  it('says so when a search takes too long', async () => {
    const admin = await loginAs('admin');
    const expired = Object.assign(new Error('operation exceeded time limit'), { code: 50 });
    const option = vi.fn().mockRejectedValue(expired);
    const aggregate = vi.spyOn(AuditLog, 'aggregate').mockReturnValue({ option } as never);
    try {
      expect(failure(await client(admin).get(`${URL}?q=x`), 503)).toContain('took too long');
      expect(option).toHaveBeenCalledWith({ maxTimeMS: 10_000 });
    } finally {
      aggregate.mockRestore();
    }
  });

  it('is for admins who are signed in', async () => {
    const owner = await loginAs('owner');
    const { organizationId } = owner;
    for (const url of [URL, `${URL}/verify`]) {
      failure(await client(null).get(url), 401);
      for (const role of ['viewer', 'developer', 'reviewer'] as const) {
        failure(await client(await loginAs(role, { organizationId })).get(url), 403);
      }
      for (const role of ['admin', 'owner'] as const) {
        expect((await client(await loginAs(role)).get(url)).status).toBe(200);
      }
      const key = await apiKeyFor(owner, ['analytics:read', 'pull_requests:read', 'jobs:sweep']);
      failure(await withKey(key, 'get', url), 403);
    }
  });
});

describe('GET /audit/verify', () => {
  const verify = async (session: TestSession) =>
    auditVerifyDto.parse((await client(session).get(`${URL}/verify`)).body);

  it('accepts an untouched chain and an empty one', async () => {
    const admin = await loginAs('admin');
    expect(await verify(admin)).toEqual({ valid: true, checked: 0, firstBrokenSeq: null });
    for (let i = 0; i < 3; i++) await record(admin, { metadata: { i } });
    expect(await verify(admin)).toEqual({ valid: true, checked: 3, firstBrokenSeq: null });
  });

  it('names the first entry that was altered or removed, per organisation', async () => {
    const [a, b, c] = [await loginAs('admin'), await loginAs('admin'), await loginAs('admin')];
    for (const session of [a, b, c]) {
      for (let i = 0; i < 4; i++) await record(session, { metadata: { i } });
    }
    // Past the model, which refuses to change entries.
    await AuditLog.collection.updateOne(
      { organizationId: a.organizationId, seq: 2 },
      { $set: { 'metadata.i': 99 } },
    );
    await AuditLog.collection.deleteOne({ organizationId: b.organizationId, seq: 3 });
    expect(await verify(a)).toEqual({ valid: false, checked: 1, firstBrokenSeq: 2 });
    expect(await verify(b)).toEqual({ valid: false, checked: 2, firstBrokenSeq: 4 });
    expect(await verify(c)).toEqual({ valid: true, checked: 4, firstBrokenSeq: null });
  });

  it('notices an altered entry whose own hash was calculated again', async () => {
    const admin = await loginAs('admin');
    for (let i = 0; i < 3; i++) await record(admin, { metadata: { i } });
    const entry = (await auditOf(admin.organizationId))[0]!;
    const { _id, prevHash, hash: _hash, ...fields } = entry;
    const metadata = { i: 99 };
    const hash = computeAuditHash(prevHash, {
      seq: fields.seq,
      action: fields.action,
      actor: fields.actor,
      target: fields.target,
      ip: fields.ip,
      organizationId: String(admin.organizationId),
      metadata,
      createdAt: entry.createdAt.toISOString(),
    });
    await AuditLog.collection.updateOne({ _id }, { $set: { metadata, hash } });
    expect(await verify(admin)).toEqual({ valid: false, checked: 1, firstBrokenSeq: 2 });
  });
});
