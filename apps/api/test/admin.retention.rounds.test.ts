import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangeAnalysis, EvidenceRecord, PullRequest } from '../src/db/models';
import { pruneExpiredData } from '../src/modules/jobs/retention';
import { DATA, DAY, left, midnight, now, pullRequest, reload } from './admin.retention.support';
import { auditOf } from './admin.support';
import { loginAs, resetDatabase } from './helpers';

beforeEach(resetDatabase);
afterEach(() => vi.restoreAllMocks());

describe('rounds of data retention', () => {
  it('works through more than one batch and finds nothing the second time', async () => {
    const owner = await loginAs('owner');
    await Promise.all(
      Array.from({ length: 205 }, () => pullRequest(owner, { closedDaysAgo: 100 })),
    );
    expect(await pruneExpiredData(now)).toBe(205);
    for (const model of Object.values(DATA)) expect(await model.countDocuments()).toBe(0);
    expect(await PullRequest.countDocuments({ 'latest.decision': 'BLOCKED' })).toBe(205);
    const distinct = vi.spyOn(ChangeAnalysis, 'distinct');
    expect(await pruneExpiredData(now)).toBe(0);
    expect(distinct).not.toHaveBeenCalled();
  });

  it('goes on with the others when one organisation fails, and finishes it next time', async () => {
    const [a, b] = [await loginAs('owner'), await loginAs('owner')];
    const [first, second] = [
      await pullRequest(a, { closedDaysAgo: 100 }),
      await pullRequest(b, { closedDaysAgo: 100 }),
    ];
    vi.spyOn(EvidenceRecord, 'deleteMany').mockRejectedValueOnce(new Error('connection lost'));
    await expect(pruneExpiredData(now)).rejects.toThrow('1 organisation');
    expect(await left(second)).toBe(0);
    expect(await left(first)).toBeGreaterThan(0);
    expect((await reload(first)).latest.analysisId).not.toBeNull();
    expect(await pruneExpiredData(now)).toBe(1);
    expect(await left(first)).toBe(0);
    expect((await reload(first)).latest).toMatchObject({ analysisId: null, decision: 'BLOCKED' });
  });

  it('clears the links when the data is gone but the last step was interrupted', async () => {
    const owner = await loginAs('owner');
    const pr = await pullRequest(owner, { closedDaysAgo: 100 });
    vi.spyOn(PullRequest, 'updateMany').mockRejectedValueOnce(new Error('connection lost'));
    await expect(pruneExpiredData(now)).rejects.toThrow();
    expect((await reload(pr)).latest.analysisId).not.toBeNull();
    await pruneExpiredData(now);
    expect((await reload(pr)).latest.analysisId).toBeNull();
  });

  it('leaves the new analysis alone when somebody reopens the pull request meanwhile', async () => {
    const owner = await loginAs('owner');
    const pr = await pullRequest(owner, { closedDaysAgo: 100 });
    const analysisId = new Types.ObjectId();
    const distinct = ChangeAnalysis.distinct.bind(ChangeAnalysis) as (...a: unknown[]) => unknown;
    vi.spyOn(ChangeAnalysis, 'distinct').mockImplementationOnce((async (...args: unknown[]) => {
      await ChangeAnalysis.collection.insertOne({
        _id: analysisId,
        organizationId: owner.organizationId,
        pullRequestId: pr._id,
        createdAt: new Date(now.getTime() + 5_000),
      } as never);
      await PullRequest.updateOne(
        { _id: pr._id },
        { $set: { githubState: 'open', closedAt: null, 'latest.analysisId': analysisId } },
      );
      return distinct(...args);
    }) as never);
    await pruneExpiredData(now);
    expect(await ChangeAnalysis.countDocuments({ pullRequestId: pr._id })).toBe(1);
    expect((await reload(pr)).latest.analysisId).toEqual(analysisId);
  });

  it('counts every deletion once when two processes do it at the same time', async () => {
    const owner = await loginAs('owner');
    await Promise.all(
      Array.from({ length: 120 }, () => pullRequest(owner, { closedDaysAgo: 100 })),
    );
    await Promise.all([pruneExpiredData(now), pruneExpiredData(now), pruneExpiredData(now)]);
    const entries = await auditOf(owner.organizationId, 'evidence.expired');
    expect(entries.reduce((sum, e) => sum + Number(e.metadata.analyses), 0)).toBe(120);
    expect(await ChangeAnalysis.countDocuments()).toBe(0);
  });

  it('lets everything that was closed on one day expire together', async () => {
    const owner = await loginAs('owner');
    const prs = [];
    for (const hour of [0.5, 23.5]) {
      const pr = await pullRequest(owner, { closedDaysAgo: 100 });
      const closedAt = new Date(midnight - 91 * DAY + hour * 3600_000);
      await PullRequest.updateOne({ _id: pr._id }, { $set: { closedAt } });
      prs.push(pr);
    }
    // Both were closed on the day that is exactly 90 whole days over since midnight.
    expect(await pruneExpiredData(new Date(midnight - 1))).toBe(0);
    expect(await Promise.all(prs.map(left))).toEqual([5, 5]);
    expect(await pruneExpiredData(new Date(midnight))).toBe(2);
    expect(await Promise.all(prs.map(left))).toEqual([0, 0]);
    const entries = await auditOf(owner.organizationId, 'evidence.expired');
    expect(entries.map((e) => e.metadata.analyses)).toEqual([2]);
  });
});
