import type { DeploymentDTO, ReleaseDTO } from '@bifrost/shared';
import type { IDeployment, IRelease } from '../../db/models';
import { iso } from '../../lib/validation';

export const toDeploymentDTO = (deployment: IDeployment): DeploymentDTO => ({
  id: String(deployment._id),
  provider: deployment.provider,
  environment: deployment.environment,
  url: deployment.url ?? null,
  state: deployment.state,
  sha: deployment.sha,
  createdAt: deployment.createdAt.toISOString(),
});

export const toReleaseDTO = (
  release: IRelease,
  deployments: readonly IDeployment[],
): ReleaseDTO => ({
  id: String(release._id),
  projectId: String(release.projectId),
  pullRequestId: String(release.pullRequestId),
  prNumber: release.prNumber,
  repoFullName: release.repoFullName,
  title: release.title,
  mergeSha: release.mergeSha,
  mergedAt: release.mergedAt.toISOString(),
  decisionAtMerge: release.decisionAtMerge ?? null,
  riskScoreAtMerge: release.riskScoreAtMerge ?? null,
  riskBandAtMerge: release.riskBandAtMerge ?? null,
  approvedForRelease: release.approvedForRelease,
  approvals: release.approvals,
  outcome: release.outcome,
  outcomeNote: release.outcomeNote ?? '',
  incidentUrl: release.incidentUrl ?? null,
  outcomeRecordedAt: iso(release.outcomeRecordedAt),
  deployments: deployments.map(toDeploymentDTO),
});
