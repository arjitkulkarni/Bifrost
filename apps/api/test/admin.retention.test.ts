import { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { Approval, AuditLog, EvidenceRecord, Release } from '../src/db/models';
import { recordAudit, verifyAuditChain } from '../src/modules/audit/service';
import { pruneExpiredData } from '../src/modules/jobs/retention';
import { DAY, daysAgo, left, midnight, now, pullRequest, reload } from './admin.retention.support';
import { auditOf } from './admin.support';
import { client, createProjectFixture, loginAs, resetDatabase } from './helpers';

beforeEach(resetDatabase);

describe('what data retention deletes and what it keeps', () => {
  it('deletes the data of pull requests that were closed long enough ago', async () => {
    const owner = await loginAs('owner');
    const expired = await pullRequest(owner, { closedDaysAgo: 91 });
    const recent = await pullRequest(owner, { closedDaysAgo: 89 });
    const open = await pullRequest(owner, { closedDaysAgo: null, analysedDaysAgo: 400 });
    expect(await pruneExpiredData(now)).toBe(1);
    expect(await left(expired)).toBe(0);
    expect(await left(recent)).toBe(5);
    expect(await left(open)).toBe(5);
    expect(await reload(recent)).toMatchObject({ latest: recent.latest });
    expect(await reload(open)).toMatchObject({ latest: open.latest });
  });

  it('keeps what was decided', async () => {
    const owner = await loginAs('owner');
    const pr = await pullRequest(owner, { closedDaysAgo: 120 });
    const about = { organizationId: owner.organizationId, pullRequestId: pr._id };
    await Release.collection.insertOne({ ...about, mergeSha: 'c' } as never);
    await Approval.collection.insertOne({ ...about, action: 'override_approve' } as never);
    await recordAudit({
      organizationId: owner.organizationId,
      action: 'decision.recorded',
      actor: { type: 'system', id: null, name: null },
      target: { type: 'pull_request', id: String(pr._id) },
    });
    await pruneExpiredData(now);
    const after = await reload(pr);
    expect(after.latest).toEqual({
      ...pr.latest,
      analysisId: null,
      validationRunId: null,
      aiAnalysisId: null,
    });
    expect({ ...after, latest: null }).toMatchObject({ ...pr, latest: null });
    expect(await Release.countDocuments()).toBe(1);
    expect(await Approval.countDocuments()).toBe(1);
    expect(await auditOf(owner.organizationId, 'decision.recorded')).toHaveLength(1);
    expect(await verifyAuditChain(owner.organizationId)).toMatchObject({ valid: true, checked: 2 });
  });

  it('leaves a report that says what is gone, and an override that still counts', async () => {
    const owner = await loginAs('owner');
    const { _id: projectId } = await createProjectFixture(owner);
    const pr = await pullRequest(owner, { closedDaysAgo: 100, projectId });
    await Approval.create({
      organizationId: owner.organizationId,
      projectId,
      pullRequestId: pr._id,
      headSha: pr.headSha,
      action: 'override_approve',
      comment: 'Accepted for the launch',
      userId: owner.userId,
      userName: 'Ada Lovelace',
      role: 'owner',
      decisionAtTime: 'BLOCKED',
      assessmentId: pr.latest.assessmentId,
      acceptedProblems: ['gate:contract'],
    });
    await pruneExpiredData(now);
    const { status, body } = await client(owner).get(`/api/v1/pull-requests/${String(pr._id)}`);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      pullRequest: { decision: 'BLOCKED' },
      evidence: [],
      risk: null,
      approvalState: { approvedForRelease: true, validApprovals: 1 },
      limitations: [expect.stringContaining('deleted after the retention period')],
    });
  });

  it('tells the audit log how much was deleted, and only when something was', async () => {
    const [a, b] = [await loginAs('owner'), await loginAs('owner')];
    await client(a).patch('/api/v1/org', { dataRetentionDays: 30 });
    for (const days of [32, 40, 400]) await pullRequest(a, { closedDaysAgo: days });
    await pullRequest(b, { closedDaysAgo: 40 });
    await pruneExpiredData(now);
    await pruneExpiredData(now);
    const entries = await AuditLog.find({ action: 'evidence.expired' }).lean();
    expect(entries).toEqual([
      expect.objectContaining({
        organizationId: a.organizationId,
        actor: { type: 'system', id: null, name: null },
        target: { type: 'organization', id: String(a.organizationId) },
        metadata: { analyses: 3, closedBefore: new Date(midnight - 30 * DAY).toISOString() },
      }),
    ]);
  });

  it('follows the setting of each organisation', async () => {
    const [short, long] = [await loginAs('owner'), await loginAs('owner')];
    await client(short).patch('/api/v1/org', { dataRetentionDays: 7 });
    await client(long).patch('/api/v1/org', { dataRetentionDays: 365 });
    const prs = await Promise.all([short, long].map((s) => pullRequest(s, { closedDaysAgo: 30 })));
    expect(await pruneExpiredData(now)).toBe(1);
    expect(await Promise.all(prs.map(left))).toEqual([0, 5]);
  });

  it('also finds analyses of a pull request that never got a decision', async () => {
    const owner = await loginAs('owner');
    const pr = await pullRequest(owner, { closedDaysAgo: 91, decided: false });
    expect(await pruneExpiredData(now)).toBe(1);
    expect(await left(pr)).toBe(0);
  });

  it('never touches data of another organisation', async () => {
    const [a, b] = [await loginAs('owner'), await loginAs('owner')];
    const pr = await pullRequest(a, { closedDaysAgo: 100 });
    // A row that should not exist: it names a pull request of another organisation.
    await EvidenceRecord.collection.insertOne({
      organizationId: b.organizationId,
      pullRequestId: pr._id,
      validationRunId: new Types.ObjectId(),
      evidenceId: 'E-001',
      key: 'k',
      createdAt: daysAgo(200),
    } as never);
    await pruneExpiredData(now);
    expect(await EvidenceRecord.countDocuments({ organizationId: b.organizationId })).toBe(1);
    expect(await EvidenceRecord.countDocuments({ organizationId: a.organizationId })).toBe(0);
  });
});
