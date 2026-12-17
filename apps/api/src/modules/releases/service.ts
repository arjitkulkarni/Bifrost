import type { Request } from 'express';
import type { Types } from 'mongoose';
import type { z } from 'zod';
import type {
  Paginated,
  ReleaseDTO,
  listReleasesQuerySchema,
  recordOutcomeSchema,
} from '@bifrost/shared';
import { Deployment, Release, type IDeployment, type IRelease } from '../../db/models';
import { providers } from '../../context';
import { findOwnedLean } from '../../lib/tenancy';
import { getAuth } from '../../middleware/auth';
import { auditRequest } from '../auth/requestContext';
import { emitEvent } from '../automations/emitter';
import { reportUrl } from '../pullRequests/links';
import {
  findPage,
  hashNumber,
  mapPage,
  projectFilter,
  sortFields,
  textFilter,
} from '../pullRequests/listing';
import { toReleaseDTO } from './mappers';

/**
 * What was merged, under which decision, and how it went. Releases are created by the pipeline when
 * a pull request is merged. Here they are read, and people or automations add the outcome, which is
 * what risk calibration compares the scores with.
 */

const RELEASE_SORTS = sortFields({
  mergedAt: 'mergedAt',
  riskScore: 'riskScoreAtMerge',
  number: 'prNumber',
});

export async function listReleases(
  organizationId: Types.ObjectId,
  query: z.output<typeof listReleasesQuerySchema>,
): Promise<Paginated<ReleaseDTO>> {
  const page = await findPage<IRelease>(Release, {
    filter: {
      organizationId,
      ...(await projectFilter(organizationId, query.projectId)),
      ...(query.outcome ? { outcome: query.outcome } : {}),
      ...textFilter(query.q, ['$title', hashNumber('$prNumber'), '$repoFullName', '$mergeSha']),
    },
    query,
    sorts: RELEASE_SORTS,
    fallback: 'mergedAt',
  });
  const deployments = await deploymentsOf(organizationId, page.items);
  return mapPage(page, (release) => toReleaseDTO(release, deployments(release)));
}

export async function getRelease(
  organizationId: Types.ObjectId,
  releaseId: Types.ObjectId,
): Promise<ReleaseDTO> {
  const release = await findOwnedLean<IRelease>(Release, organizationId, releaseId, 'Release');
  const deployments = await deploymentsOf(organizationId, [release]);
  return toReleaseDTO(release, deployments(release));
}

/** Deployments of a whole page with one query, newest first. */
async function deploymentsOf(organizationId: Types.ObjectId, releases: readonly IRelease[]) {
  const byRelease = new Map<string, IDeployment[]>(releases.map((r) => [String(r._id), []]));
  if (releases.length > 0) {
    const rows = await Deployment.find({
      organizationId,
      releaseId: { $in: releases.map((r) => r._id) },
      // A deployment belongs to the release of its commit, and it is the commit that has an index.
      repositoryId: { $in: releases.map((r) => r.repositoryId) },
      sha: { $in: releases.map((r) => r.mergeSha) },
    })
      .sort({ createdAt: -1, _id: -1 })
      .lean<IDeployment[]>();
    for (const row of rows) byRelease.get(String(row.releaseId))?.push(row);
  }
  return (release: IRelease): IDeployment[] => byRelease.get(String(release._id)) ?? [];
}

/** An outcome may be corrected at any time. The audit entry keeps what it was before. */
export async function recordOutcome(
  req: Request,
  releaseId: Types.ObjectId,
  input: z.output<typeof recordOutcomeSchema>,
): Promise<ReleaseDTO> {
  const { organizationId, name } = getAuth(req);
  const outcome = {
    outcome: input.outcome,
    outcomeNote: input.note,
    incidentUrl: input.incidentUrl ?? null,
  };
  // An automation that got no answer sends the same outcome again. That is not a correction, and it
  // must not set off other automations a second time.
  const before = await Release.findOneAndUpdate(
    { _id: releaseId, organizationId, $nor: [outcome] },
    {
      $set: { ...outcome, outcomeRecordedAt: providers().now(), outcomeRecordedBy: name },
    },
    { returnDocument: 'before' },
  ).lean<IRelease>();
  const after = await getRelease(organizationId, releaseId);
  if (!before) return after;

  await auditRequest(req, {
    organizationId,
    action: 'release.outcome_recorded',
    target: { type: 'release', id: String(releaseId) },
    metadata: {
      repository: before.repoFullName,
      number: before.prNumber,
      outcome: outcome.outcome,
      previous: before.outcome,
    },
  });
  await emitEvent(
    organizationId,
    'release.outcome_recorded',
    {
      releaseId: String(releaseId),
      pullRequestId: String(before.pullRequestId),
      repository: before.repoFullName,
      number: before.prNumber,
      title: before.title,
      mergeSha: before.mergeSha,
      outcome: outcome.outcome,
      previous: before.outcome,
      incidentUrl: outcome.incidentUrl,
      decisionAtMerge: before.decisionAtMerge,
      riskScoreAtMerge: before.riskScoreAtMerge,
      riskBandAtMerge: before.riskBandAtMerge,
      by: name,
      url: reportUrl(before.pullRequestId),
    },
    before.projectId,
  );
  return after;
}
