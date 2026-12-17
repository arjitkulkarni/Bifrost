import { describe, expect, it, beforeEach } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { Types } from 'mongoose';
import { AuditLog, Job } from '../src/db/models';
import { recordAudit, verifyAuditChain } from '../src/modules/audit/service';
import { enqueue, drainJobs, sweepJobs } from '../src/jobs/queue';
import { registerJobHandler } from '../src/jobs/registry';
import { RetryLater, PermanentJobError } from '../src/jobs/types';
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  verifyPassword,
  verifySha256Signature,
  hmacSha256Hex,
} from '../src/lib/crypto';
import { authenticate, csrfProtection, requireRole } from '../src/middleware/auth';
import { errorHandler } from '../src/middleware/errorHandler';
import { client, loginAs, resetDatabase, testApp } from './helpers';

describe('foundation', () => {
  beforeEach(resetDatabase);

  it('serves health and meta without leaking secrets', async () => {
    const health = await request(testApp()).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.headers['x-request-id']).toBeTruthy();

    const meta = await client(null).get('/api/v1/meta');
    expect(meta.status).toBe(200);
    expect(meta.body.features.grokConfigured).toBe(false);
    expect(JSON.stringify(meta.body)).not.toContain('test-jwt-secret');
    expect(JSON.stringify(meta.body)).not.toContain('a'.repeat(64));
  });

  it('returns a JSON 404 envelope for unknown API routes', async () => {
    const res = await request(testApp()).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });

  describe('audit hash chain', () => {
    it('chains entries and detects tampering', async () => {
      const org = new Types.ObjectId();
      for (let i = 0; i < 5; i++) {
        await recordAudit({
          organizationId: org,
          action: `test.${i}`,
          actor: { type: 'system', id: null, name: null },
          target: { type: 'x', id: String(i) },
        });
      }
      expect(await verifyAuditChain(org)).toEqual({
        valid: true,
        checked: 5,
        firstBrokenSeq: null,
      });

      // Bypass the append-only guard with a raw driver update to simulate tampering.
      await AuditLog.collection.updateOne(
        { organizationId: org, seq: 3 },
        { $set: { action: 'tampered' } },
      );
      expect(await verifyAuditChain(org)).toEqual({ valid: false, checked: 2, firstBrokenSeq: 3 });
    });

    it('serialises concurrent writers into one chain', async () => {
      const org = new Types.ObjectId();
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          recordAudit({
            organizationId: org,
            action: 'race',
            actor: { type: 'system', id: null, name: null },
            target: { type: 'x', id: String(i) },
          }),
        ),
      );
      const result = await verifyAuditChain(org);
      expect(result.valid).toBe(true);
      expect(result.checked).toBe(10);
    });

    it('rejects updates through Mongoose', async () => {
      const org = new Types.ObjectId();
      await recordAudit({
        organizationId: org,
        action: 'a',
        actor: { type: 'system', id: null, name: null },
        target: { type: 'x', id: null },
      });
      await expect(
        AuditLog.updateOne({ organizationId: org }, { $set: { action: 'b' } }),
      ).rejects.toThrow(/append-only/);
    });
  });

  describe('job queue', () => {
    it('deduplicates, retries with RetryLater without consuming attempts, and dead-letters permanent errors', async () => {
      let calls = 0;
      registerJobHandler('graph.sync', async () => {
        calls++;
        if (calls === 1) throw new RetryLater(0);
        return { ok: true };
      });
      const first = await enqueue('graph.sync', { projectId: 'p1' }, { dedupeKey: 'graph:p1' });
      const dup = await enqueue('graph.sync', { projectId: 'p1' }, { dedupeKey: 'graph:p1' });
      expect(first).not.toBeNull();
      expect(dup).toBeNull();

      await drainJobs({ maxMs: 5_000 });
      const done = await Job.findById(first!._id).lean();
      expect(done?.status).toBe('succeeded');
      expect(done?.attempts).toBe(1);
      expect(calls).toBe(2);

      registerJobHandler('preview.check', async () => {
        throw new PermanentJobError('bad input');
      });
      const bad = await enqueue('preview.check', {
        pullRequestId: 'x',
        headSha: 'y',
        deploymentUrl: 'https://example.test',
      });
      await drainJobs({ maxMs: 5_000 });
      const dead = await Job.findById(bad!._id).lean();
      expect(dead?.status).toBe('dead');
      expect(dead?.lastError).toBe('bad input');
    });

    it('re-queues expired leases on sweep', async () => {
      await Job.create({
        type: 'graph.sync',
        payload: {},
        status: 'running',
        runAt: new Date(),
        lockedBy: 'gone',
        lockedUntil: new Date(Date.now() - 1000),
      });
      const report = await sweepJobs();
      expect(report.requeuedExpiredLeases).toBe(1);
    });
  });

  describe('crypto', () => {
    it('hashes passwords and round-trips secrets', async () => {
      const hash = await hashPassword('s3cret-passphrase');
      expect(await verifyPassword('s3cret-passphrase', hash)).toBe(true);
      expect(await verifyPassword('wrong', hash)).toBe(false);
      const env = encryptSecret('ghp_example_token');
      expect(env).not.toContain('ghp_example_token');
      expect(decryptSecret(env)).toBe('ghp_example_token');
      const body = Buffer.from('{"a":1}');
      const sig = `sha256=${hmacSha256Hex('whsec', body)}`;
      expect(verifySha256Signature('whsec', body, sig)).toBe(true);
      expect(verifySha256Signature('whsec', Buffer.from('{"a":2}'), sig)).toBe(false);
      expect(verifySha256Signature('whsec', body, undefined)).toBe(false);
    });
  });

  describe('auth middleware', () => {
    const mini = () => {
      const app = express();
      app.use(express.json(), cookieParser(), authenticate, csrfProtection);
      app.post('/admin', requireRole('admin'), (_req, res) => res.json({ ok: true }));
      app.use(errorHandler);
      return app;
    };

    it('enforces CSRF and role rank', async () => {
      const owner = await loginAs('owner');
      const ok = await client(owner, mini()).post('/admin');
      expect(ok.status).toBe(200);

      const noCsrf = await request(mini()).post('/admin').set('Cookie', owner.cookie).send({});
      expect(noCsrf.status).toBe(403);

      const viewer = await loginAs('viewer', { organizationId: owner.organizationId });
      const denied = await client(viewer, mini()).post('/admin');
      expect(denied.status).toBe(403);

      const anon = await request(mini()).post('/admin').send({});
      expect(anon.status).toBe(401);
    });
  });
});
