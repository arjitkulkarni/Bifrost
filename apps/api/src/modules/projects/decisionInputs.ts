import type { Types } from 'mongoose';
import type { DecisionInputDTO } from '@bifrost/shared';
import {
  PullRequest,
  ValidationRun,
  type IPullRequest,
  type IValidationRun,
} from '../../db/models';
import { loadRunFacts, riskInputOf } from '../pipeline/riskInput';
import { WORKING_STATES, currentResult } from '../pullRequests/current';
import { findProject } from './service';

/**
 * What the decisions of the open pull requests are calculated from. The web app runs the same
 * scoring function on it to show what another weight would do before anything is saved. The inputs
 * come from the place where the stored decision gets them, so both always arrive at the same result.
 */

type Pull = Pick<
  IPullRequest,
  '_id' | 'number' | 'title' | 'repoFullName' | 'headSha' | 'pipelineState' | 'latest'
>;

export async function readDecisionInputs(
  organizationId: Types.ObjectId,
  projectId: Types.ObjectId,
): Promise<DecisionInputDTO[]> {
  const { policy } = await findProject(organizationId, projectId);
  const own = { organizationId, projectId };
  const open = await PullRequest.find({
    ...own,
    githubState: 'open',
    'latest.assessmentId': { $ne: null },
  })
    .select('number title repoFullName headSha pipelineState latest')
    .sort({ updatedAt: -1, _id: -1 })
    .lean<Pull[]>();
  const pulls = open.filter((pull) => currentResult(pull)?.decision);
  const runs = await ValidationRun.find({
    ...own,
    _id: { $in: pulls.map((pull) => pull.latest.validationRunId) },
  }).lean<IValidationRun[]>();
  const facts = await loadRunFacts(own, runs);
  return pulls.flatMap((pull) => {
    const known = facts.get(String(pull.latest.validationRunId));
    // Calculated from a part of its evidence, a blocked pull request could look ready.
    if (!known) return [];
    const { evidence, impact, componentCriticality } = riskInputOf(known, policy);
    return [
      {
        pullRequestId: String(pull._id),
        number: pull.number,
        title: pull.title,
        repoFullName: pull.repoFullName,
        running: WORKING_STATES.includes(pull.pipelineState),
        evidence,
        impact,
        componentCriticality,
      },
    ];
  });
}
