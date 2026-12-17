import type { MongoMemoryServer } from 'mongodb-memory-server-core';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Organization } from '../src/db/models';
import { failure, organizationDto } from './admin.support';
import { client, loginAs, testApp } from './helpers';

/** A database that really goes away while the API is running, and comes back. */

const server = () =>
  (globalThis as unknown as { __bifrostMongo: { memoryServer: MongoMemoryServer } }).__bifrostMongo
    .memoryServer;

afterEach(() => vi.restoreAllMocks());

describe('an outage of the database', () => {
  it('is answered with a 503 in good time, and is over when the database is back', async () => {
    const admin = await loginAs('admin');
    expect((await client(admin).get('/api/v1/org')).status).toBe(200);

    await server().stop({ doCleanup: false });
    const from = Date.now();
    const answers = await Promise.all([
      client(admin).get('/api/v1/org'),
      client(admin).patch('/api/v1/org', { name: 'Changed' }),
      client(null).post('/api/v1/auth/login', { email: admin.email, password: 'whatever-9' }),
      request(testApp()).post('/api/v1/webhooks/github').send({}),
    ]);
    // Left to itself, the driver waits ten seconds for every single question.
    expect(Date.now() - from).toBeLessThan(9_000);
    for (const res of answers) {
      expect(failure(res, 503)).toBe(
        'The database cannot be reached at the moment. Try again shortly.',
      );
    }
    const ready = await request(testApp()).get('/api/ready');
    expect([ready.status, ready.body]).toEqual([
      503,
      { status: 'not_ready', database: 'disconnected' },
    ]);
    expect((await request(testApp()).get('/api/health')).status).toBe(200);

    await server().start(true);
    await vi.waitFor(
      async () => expect((await request(testApp()).get('/api/ready')).status).toBe(200),
      { timeout: 20_000, interval: 200 },
    );
    const back = await client(admin).get('/api/v1/org');
    expect(organizationDto.parse(back.body).name).not.toBe('Changed');
  }, 60_000);

  it('is a 503 as well when the connection breaks during a request', async () => {
    const admin = await loginAs('admin');
    const { MongoNetworkError } = (await import('mongoose')).default.mongo;
    const broken = new MongoNetworkError('connection 7 to 10.0.0.8:27017 closed');
    vi.spyOn(Organization, 'findById').mockImplementationOnce(() => {
      throw broken;
    });
    const res = await client(admin).get('/api/v1/org');
    expect(failure(res, 503)).toContain('Try again shortly');
    expect(res.text).not.toContain('10.0.0.8');
  });
});
