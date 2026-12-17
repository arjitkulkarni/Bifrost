import type { Request } from 'express';
import type { Types } from 'mongoose';
import type { z } from 'zod';
import {
  ROLE_RANK,
  type ApprovalAction,
  type ApprovalDTO,
  type Decision,
  type createApprovalSchema,
} from '@bifrost/shared';
import {
  Approval,
  PullRequest,
  Repository,
  RiskAssessment,
  type IApproval,
  type IPullRequest,
} from '../../db/models';
import { enqueue } from '../../jobs/queue';
import { conflict, forbidden } from '../../lib/errors';
import { findOwnedLean } from '../../lib/tenancy';
import { getUser } from '../../middleware/auth';
import { auditRequest } from '../auth/requestContext';
import { emitEvent } from '../automations/emitter';
import { ASSESSMENT_FIELDS, loadApprovalState, type AssessmentForApprovals } from './approvalState';
import { currentResult, isPipelineWorking, isReady } from './current';
import { reportUrl, shortSha } from './links';
import { toApprovalDTO } from './mappers';
import { loadProblems } from './problems';
import { assertOpen } from './rows';

/**
 * Records what a person decided about one commit.
 *
 * The checks here tell people early why an action makes no sense. They are not what protects a
 * release: the head can move or a new assessment can arrive right after them. That is why an
 * approval stores the commit and, for an override, the accepted problems, and why
 * approvalState.ts works out again on every read what still counts.
 */
export async function recordApproval(
  req: Request,
  pullRequestId: Types.ObjectId,
  input: z.output<typeof createApprovalSchema>,
): Promise<ApprovalDTO> {
  const user = getUser(req);
  const { organizationId } = user;
  const { action, comment } = input;
  const pullRequest = await findOwnedLean<IPullRequest>(
    PullRequest,
    organizationId,
    pullRequestId,
    'Pull request',
  );

  if (action === 'override_approve' && ROLE_RANK[user.role] < ROLE_RANK.admin) {
    throw forbidden(
      `Your role is ${user.role}. Overriding a decision takes the admin role or higher.`,
    );
  }
  assertOpen(pullRequest);
  // Compared in full: a prefix is easy to forge, and an approval must name exactly one commit.
  if (input.headSha !== pullRequest.headSha) {
    throw conflict(
      `The pull request has moved on to ${shortSha(pullRequest.headSha)}. Read the new report before you decide.`,
      { headSha: pullRequest.headSha },
    );
  }
  if (await isPipelineWorking(pullRequest)) {
    throw conflict('A validation run is already in progress. Wait for it to finish.');
  }
  const result = currentResult(pullRequest);
  const decision = result?.decision ?? null;
  assertFits(action, decision);
  const acceptedProblems = action === 'override_approve' ? await knownProblems(pullRequest) : [];

  const created = await Approval.create({
    organizationId,
    projectId: pullRequest.projectId,
    pullRequestId: pullRequest._id,
    headSha: pullRequest.headSha,
    action,
    comment,
    userId: user.userId,
    userName: user.name,
    role: user.role,
    decisionAtTime: decision,
    assessmentId: result?.assessmentId ?? null,
    acceptedProblems,
  });
  const approval: IApproval = created.toObject();

  await auditRequest(req, {
    organizationId,
    action: 'approval.recorded',
    target: { type: 'pull_request', id: String(pullRequest._id) },
    metadata: {
      repository: pullRequest.repoFullName,
      number: pullRequest.number,
      headSha: pullRequest.headSha,
      action,
      decision,
      role: user.role,
      ...(comment ? { comment } : {}),
    },
  });
  await announce(approval);
  return toApprovalDTO(approval, pullRequest.headSha);
}

function assertFits(action: ApprovalAction, decision: Decision | null): void {
  if (action === 'override_approve' && isReady(decision)) {
    throw conflict(`The decision is ${decision}, so a normal approval is enough.`);
  }
  if (action !== 'approve' || isReady(decision)) return;
  if (decision === 'BLOCKED') {
    throw conflict(
      'A BLOCKED pull request cannot be approved. Fix the cause, or have an admin or owner override it with a comment.',
    );
  }
  throw conflict(
    decision === 'INCOMPLETE'
      ? 'Required evidence is missing, so this cannot be approved. Run the missing checks, or have an admin or owner override it with a comment.'
      : 'There is no decision for this commit yet, so it cannot be approved. Run the analysis, or have an admin or owner override it with a comment.',
  );
}

/**
 * What the person sees and accepts. Before there is a decision that is nothing, so whatever the
 * analysis finds later stops the override.
 */
async function knownProblems(pullRequest: IPullRequest): Promise<string[]> {
  const result = currentResult(pullRequest);
  if (!result?.decision) return [];
  const assessment = await RiskAssessment.findOne({
    _id: result.assessmentId,
    organizationId: pullRequest.organizationId,
  })
    .select(ASSESSMENT_FIELDS)
    .lean<AssessmentForApprovals>();
  if (!assessment) {
    throw conflict(
      'The assessment behind this decision is no longer stored. Run the analysis again before you override it.',
    );
  }
  return loadProblems(assessment);
}

/** Tells everyone else: the list, subscribed automations and the status on GitHub. */
async function announce(approval: IApproval): Promise<void> {
  const { organizationId, pullRequestId } = approval;
  // Read back instead of reusing the row from before: the pull request may have changed since.
  const pullRequest = await PullRequest.findOneAndUpdate(
    { _id: pullRequestId, organizationId },
    { $set: { updatedAt: new Date() } },
    { returnDocument: 'after' },
  ).lean<IPullRequest>();
  if (!pullRequest) return;
  const [{ state }, onGithub] = await Promise.all([
    loadApprovalState(pullRequest),
    Repository.exists({ _id: pullRequest.repositoryId, organizationId, provider: 'github' }),
  ]);
  await emitEvent(
    organizationId,
    'approval.recorded',
    {
      pullRequestId: String(pullRequestId),
      repository: pullRequest.repoFullName,
      number: pullRequest.number,
      title: pullRequest.title,
      headSha: approval.headSha,
      action: approval.action,
      decision: approval.decisionAtTime,
      role: approval.role,
      by: approval.userName,
      approvedForRelease: state.approvedForRelease,
      url: reportUrl(pullRequestId),
    },
    approval.projectId,
  );
  if (onGithub) {
    await enqueue(
      'github.publish',
      { pullRequestId: String(pullRequestId), headSha: approval.headSha },
      {
        organizationId: String(organizationId),
        dedupeKey: `publish:${String(pullRequestId)}:approval:${String(approval._id)}`,
      },
    );
  }
}
