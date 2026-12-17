import type { Types } from 'mongoose';
import {
  AiAnalysis,
  ChangeAnalysis,
  EvidenceRecord,
  Organization,
  PullRequest,
  RiskAssessment,
  ValidationRun,
} from '../../db/models';
import { logger } from '../../lib/logger';
import { recordAudit } from '../audit/service';

/**
 * Deletes the analysis data of pull requests that were closed longer ago than their organisation
 * wants to keep it: analyses, runs, evidence, assessments and explanations. What was decided stays,
 * which is the pull request with its final decision, releases, approvals and the audit log. The
 * audit log also says that and when data was deleted, so nobody has to wonder where it went.
 */

const DAY_MS = 24 * 3600_000;
const DEFAULT_RETENTION_DAYS = 90;
const PULL_REQUESTS_AT_ONCE = 100;
/** A first clean-up can be long. It stops after this time and the next round goes on. */
const BUDGET_MS = 30_000;

/** Returns how many pull requests lost their data. Throws at the end if an organisation failed. */
export async function pruneExpiredData(now: Date): Promise<number> {
  const stopAt = Date.now() + BUDGET_MS;
  let pruned = 0;
  let failures = 0;
  // Whole days in UTC. What was closed on one day expires together and leaves one entry in the audit
  // log, and not a new one with every round.
  const today = now.getTime() - (now.getTime() % DAY_MS);
  const organizations = Organization.find().select('settings.dataRetentionDays').lean().cursor();
  for await (const { _id, settings } of organizations) {
    if (Date.now() >= stopAt) {
      logger.info({ pruned }, 'retention ran out of time, the next round continues');
      break;
    }
    const days = settings?.dataRetentionDays ?? DEFAULT_RETENTION_DAYS;
    const cutoff = new Date(today - days * DAY_MS);
    try {
      pruned += await pruneOrganization(_id, cutoff, now, stopAt);
    } catch (err) {
      failures++;
      logger.error({ err, organizationId: String(_id) }, 'retention failed for an organisation');
    }
  }
  if (failures) throw new Error(`Retention failed for ${failures} organisation(s)`);
  return pruned;
}

async function pruneOrganization(
  organizationId: Types.ObjectId,
  cutoff: Date,
  now: Date,
  stopAt: number,
): Promise<number> {
  const expired = PullRequest.find({
    organizationId,
    githubState: { $ne: 'open' },
    closedAt: { $lt: cutoff },
    // A pull request without these links and with a decision has been cleaned up. One without a decision
    // may never have had an analysis or may have lost sight of an old one, so it is looked at again.
    $or: [...LINKS.map((path) => ({ [path]: { $ne: null } })), { 'latest.decision': null }],
  })
    .select('_id')
    .lean()
    .cursor({ batchSize: PULL_REQUESTS_AT_ONCE });

  const total = { pullRequests: 0, analyses: 0 };
  const prune = async (pullRequestIds: Types.ObjectId[]) => {
    const { pullRequests, analyses } = await pruneBatch(organizationId, pullRequestIds, now);
    total.pullRequests += pullRequests;
    total.analyses += analyses;
  };
  try {
    let batch: Types.ObjectId[] = [];
    for await (const { _id } of expired) {
      batch.push(_id);
      if (batch.length < PULL_REQUESTS_AT_ONCE) continue;
      await prune(batch);
      batch = [];
      if (Date.now() >= stopAt) break;
    }
    if (batch.length) await prune(batch);
  } finally {
    // Also when a later batch failed, because the earlier ones are gone.
    if (total.analyses) await recordExpiry(organizationId, cutoff, total.analyses);
  }
  return total.pullRequests;
}

const recordExpiry = (organizationId: Types.ObjectId, closedBefore: Date, analyses: number) =>
  recordAudit({
    organizationId,
    action: 'evidence.expired',
    actor: { type: 'system', id: null, name: null },
    target: { type: 'organization', id: String(organizationId) },
    metadata: { analyses, closedBefore: closedBefore.toISOString() },
  });

/**
 * Where a pull request points to the data of its latest result. `latest.assessmentId` is not among
 * them and stays, although it leads nowhere afterwards. The report recognises by it that there was a
 * result, and an override names the assessment it was given for: without it, a release that somebody
 * approved would later look as if nobody had.
 */
const LINKS = ['latest.analysisId', 'latest.validationRunId', 'latest.aiAnalysisId'] as const;

async function pruneBatch(
  organizationId: Types.ObjectId,
  pullRequestIds: Types.ObjectId[],
  now: Date,
): Promise<{ pullRequests: number; analyses: number }> {
  // Only what existed when this round began. If somebody reopens a pull request in this moment, the
  // result of its new analysis is younger than that and stays.
  const expired = {
    organizationId,
    pullRequestId: { $in: pullRequestIds },
    createdAt: { $lt: now },
  };
  const affected = await ChangeAnalysis.distinct('pullRequestId', expired);
  // An API process and a worker can do this at the same moment. Each of them counts the analyses it
  // deleted itself, so together they report every one exactly once.
  await AiAnalysis.deleteMany(expired);
  await RiskAssessment.deleteMany(expired);
  await EvidenceRecord.deleteMany(expired);
  await ValidationRun.deleteMany(expired);
  const { deletedCount } = await ChangeAnalysis.deleteMany(expired);
  // Last, because the links are how an interrupted clean-up is found again. The time of the last
  // change stays as it is: lists are sorted by it, and nothing happened to the pull request.
  await PullRequest.updateMany(
    { _id: { $in: pullRequestIds }, organizationId, githubState: { $ne: 'open' } },
    { $set: Object.fromEntries(LINKS.map((path) => [path, null])) },
    { timestamps: false },
  );
  return { pullRequests: affected.length, analyses: deletedCount };
}
