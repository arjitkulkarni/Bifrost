import type { Types } from 'mongoose';
import type { z } from 'zod';
import type {
  EvidenceRecordDTO,
  Paginated,
  PullRequestSummaryDTO,
  listEvidenceQuerySchema,
  listPullRequestsQuerySchema,
} from '@bifrost/shared';
import {
  EvidenceRecord,
  PullRequest,
  ValidationRun,
  type IPullRequest,
  type IValidationRun,
} from '../../db/models';
import { currentResult } from './current';
import { findPage, hashNumber, mapPage, projectFilter, sortFields, textFilter } from './listing';
import { toEvidenceDTO, toPullRequestSummaryDTO } from './mappers';

const PULL_REQUEST_SORTS = sortFields({
  updatedAt: 'updatedAt',
  openedAt: 'openedAt',
  riskScore: 'latest.riskScore',
  number: 'number',
});

export async function listPullRequests(
  organizationId: Types.ObjectId,
  query: z.output<typeof listPullRequestsQuerySchema>,
): Promise<Paginated<PullRequestSummaryDTO>> {
  const page = await findPage<IPullRequest>(PullRequest, {
    filter: {
      organizationId,
      ...(await projectFilter(organizationId, query.projectId)),
      ...(query.decision ? { 'latest.decision': query.decision } : {}),
      ...(query.state ? { githubState: query.state } : {}),
      ...textFilter(query.q, [
        '$title',
        hashNumber('$number'),
        '$author',
        '$repoFullName',
        '$headBranch',
      ]),
    },
    query,
    sorts: PULL_REQUEST_SORTS,
    fallback: 'updatedAt',
  });
  return mapPage(page, toPullRequestSummaryDTO);
}

const EVIDENCE_SORTS = sortFields({ evidenceId: 'sequence', createdAt: 'createdAt' });

/** Evidence of the run the report shows. */
export async function listEvidence(
  pullRequest: IPullRequest,
  query: z.output<typeof listEvidenceQuerySchema>,
): Promise<Paginated<EvidenceRecordDTO>> {
  const { organizationId } = pullRequest;
  const page = await findPage(EvidenceRecord, {
    filter: {
      organizationId,
      pullRequestId: pullRequest._id,
      validationRunId: await shownRunId(pullRequest),
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
    },
    query,
    sorts: EVIDENCE_SORTS,
    fallback: 'evidenceId',
  });
  return mapPage(page, toEvidenceDTO);
}

/**
 * The run whose evidence people see: the one behind the stored result, as long as that belongs to
 * the current commit, and otherwise the newest run of that commit. So a decision always comes with
 * the evidence it cites, also while a rerun is collecting new evidence. Evidence of another commit
 * is never shown as if it were about this one.
 */
export async function shownRunId(
  pullRequest: Pick<IPullRequest, '_id' | 'organizationId' | 'headSha' | 'latest'>,
): Promise<Types.ObjectId | null> {
  const stored = currentResult(pullRequest)?.validationRunId;
  if (stored) return stored;
  const newest = await ValidationRun.findOne({
    organizationId: pullRequest.organizationId,
    pullRequestId: pullRequest._id,
    headSha: pullRequest.headSha,
  })
    .sort({ createdAt: -1, _id: -1 })
    .select('_id')
    .lean<Pick<IValidationRun, '_id'>>();
  return newest?._id ?? null;
}
