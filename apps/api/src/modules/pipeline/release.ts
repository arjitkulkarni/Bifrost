import type { Types } from 'mongoose';
import {
  AuditLog,
  Deployment,
  Release,
  type IAuditLog,
  type IPullRequest,
  type IRelease,
} from '../../db/models';
import { isDuplicateKeyError } from '../../lib/errors';
import { recordAudit } from '../audit/service';
import { emitEvent } from '../automations/emitter';
import { loadApprovalState } from '../pullRequests/approvalState';
import { currentResult } from '../pullRequests/current';
import { reportUrl } from '../pullRequests/links';
import { requestGraphSync } from './graphSync';

/**
 * Records what was merged and what was known about it at that moment. The audit entry is written
 * last and shows that the release has been announced. Until then every step can be repeated: the
 * event has the same id each time, and nobody gets it twice.
 */
export async function recordRelease(
  pullRequest: IPullRequest,
  actor: IAuditLog['actor'],
): Promise<void> {
  const { organizationId, projectId, repositoryId } = pullRequest;
  const release = await findOrCreateRelease(pullRequest);
  // Deployments of this commit can have been reported before the merge was.
  await Deployment.updateMany(
    { organizationId, repositoryId, sha: release.mergeSha },
    { $set: { releaseId: release._id } },
  );
  await requestGraphSync(String(projectId));
  if (await isAnnounced(organizationId, release._id)) return;

  await emitEvent(organizationId, 'release.created', eventData(release), projectId);
  await recordAudit({
    organizationId,
    action: 'release.created',
    actor,
    target: { type: 'release', id: String(release._id) },
    metadata: {
      repository: release.repoFullName,
      number: release.prNumber,
      mergeSha: release.mergeSha,
    },
  });
}

const eventData = (release: IRelease) => ({
  releaseId: String(release._id),
  pullRequestId: String(release.pullRequestId),
  repository: release.repoFullName,
  number: release.prNumber,
  title: release.title,
  mergeSha: release.mergeSha,
  mergedAt: release.mergedAt.toISOString(),
  decisionAtMerge: release.decisionAtMerge,
  riskScoreAtMerge: release.riskScoreAtMerge,
  riskBandAtMerge: release.riskBandAtMerge,
  approvedForRelease: release.approvedForRelease,
  approvals: release.approvals,
  url: reportUrl(release.pullRequestId),
});

async function findOrCreateRelease(pullRequest: IPullRequest): Promise<IRelease> {
  const { _id: pullRequestId, organizationId, projectId, repositoryId } = pullRequest;
  const find = () => Release.findOne({ organizationId, pullRequestId }).lean<IRelease>();
  const known = await find();
  if (known) return known;

  // A decision about an earlier commit says nothing about what was merged.
  const result = currentResult(pullRequest);
  const { state } = await loadApprovalState(pullRequest);
  try {
    const created = await Release.create({
      organizationId,
      projectId,
      repositoryId,
      pullRequestId,
      prNumber: pullRequest.number,
      repoFullName: pullRequest.repoFullName,
      title: pullRequest.title,
      mergeSha: pullRequest.mergeSha ?? pullRequest.headSha,
      mergedAt: pullRequest.mergedAt ?? pullRequest.updatedAt,
      decisionAtMerge: result?.decision ?? null,
      riskScoreAtMerge: result?.riskScore ?? null,
      riskBandAtMerge: result?.riskBand ?? null,
      approvedForRelease: state.approvedForRelease,
      approvals: state.validApprovals,
    });
    return created.toObject();
  } catch (err) {
    const stored = isDuplicateKeyError(err) ? await find() : null;
    if (!stored) throw err;
    return stored;
  }
}

const isAnnounced = async (
  organizationId: Types.ObjectId,
  releaseId: Types.ObjectId,
): Promise<boolean> =>
  (await AuditLog.exists({
    organizationId,
    action: 'release.created',
    'target.type': 'release',
    'target.id': String(releaseId),
  })) !== null;

export async function isReleaseRecorded({
  _id,
  organizationId,
}: Pick<IPullRequest, '_id' | 'organizationId'>): Promise<boolean> {
  const release = await Release.findOne({ organizationId, pullRequestId: _id })
    .select('_id')
    .lean<{ _id: Types.ObjectId }>();
  return release !== null && isAnnounced(organizationId, release._id);
}
