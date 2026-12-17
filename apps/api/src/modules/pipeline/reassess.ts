import { scoreRisk } from '@bifrost/engine';
import type { PolicyChangeDTO, PolicyPreviewDTO, RiskPolicy } from '@bifrost/shared';
import type { Types } from 'mongoose';
import {
  Project,
  PullRequest,
  ValidationRun,
  type IPullRequest,
  type IValidationRun,
} from '../../db/models';
import { notFound } from '../../lib/errors';
import { toObjectId } from '../../lib/validation';
import { currentResult } from '../pullRequests/current';
import { loadRunFacts, riskInputOf } from './riskInput';
import { queueReassessment } from './steps';

/** What a change of the policy or of a component means for pull requests that are open now. */

interface Owner {
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
}

async function findOwner(projectId: string): Promise<Owner | null> {
  const project = await Project.findById(toObjectId(projectId))
    .select('organizationId')
    .lean<{ _id: Types.ObjectId; organizationId: Types.ObjectId }>();
  return project && { organizationId: project.organizationId, projectId: project._id };
}

/** One job for each pull request. Those whose result stays the same write nothing. */
export async function requestReassessment(projectId: string): Promise<number> {
  const owner = await findOwner(projectId);
  if (!owner) return 0;
  const runs = await findNewestEndedRuns(owner);
  for (const run of runs) await queueReassessment(run);
  return runs.length;
}

/** The newest run with results for the current commit of every open pull request. */
async function findNewestEndedRuns(owner: Owner) {
  const heads = await PullRequest.find({ ...owner, githubState: 'open' })
    .select('headSha')
    .lean<Array<Pick<IPullRequest, '_id' | 'headSha'>>>();
  const rows = await ValidationRun.find({
    ...owner,
    pullRequestId: { $in: heads.map((head) => head._id) },
    finishedAt: { $ne: null },
    status: { $ne: 'cancelled' },
  })
    .select('organizationId pullRequestId headSha')
    .sort({ createdAt: -1, _id: -1 })
    .lean<Array<Pick<IValidationRun, '_id' | 'organizationId' | 'pullRequestId' | 'headSha'>>>();
  return heads.flatMap((head) => {
    const newest = rows.find(
      (row) => row.pullRequestId.equals(head._id) && row.headSha === head.headSha,
    );
    return newest ? [newest] : [];
  });
}

/** Analyses can be large, so they are not all held in memory at the same time. */
const BATCH = 25;

type OpenPull = Pick<
  IPullRequest,
  '_id' | 'number' | 'title' | 'repoFullName' | 'headSha' | 'latest'
>;

/** Calculates what is shown now with another policy. Stores nothing. */
export async function previewPolicyChange(
  projectId: string,
  policy: RiskPolicy,
): Promise<PolicyPreviewDTO> {
  const owner = await findOwner(projectId);
  if (!owner) throw notFound('Project');
  const open = await PullRequest.find({
    ...owner,
    githubState: 'open',
    'latest.assessmentId': { $ne: null },
  })
    .select('number title repoFullName headSha latest')
    .sort({ updatedAt: -1, _id: -1 })
    .lean<OpenPull[]>();
  const decided = open.filter((pull) => currentResult(pull)?.decision);

  const changes: PolicyChangeDTO[] = [];
  let assessed = 0;
  for (let i = 0; i < decided.length; i += BATCH) {
    const pulls = decided.slice(i, i + BATCH);
    const runs = await ValidationRun.find({
      ...owner,
      _id: { $in: pulls.map((pull) => pull.latest.validationRunId) },
    }).lean<IValidationRun[]>();
    const facts = await loadRunFacts(owner, runs);
    for (const { _id, number, title, repoFullName, latest } of pulls) {
      const known = facts.get(String(latest.validationRunId));
      if (!known) continue;
      assessed += 1;
      const { decision, score } = scoreRisk(riskInputOf(known, policy));
      if (decision === latest.decision) continue;
      changes.push({
        pullRequestId: String(_id),
        number,
        title,
        repoFullName,
        from: latest.decision!,
        to: decision,
        fromScore: latest.riskScore ?? score,
        toScore: score,
      });
    }
  }
  return { changes, assessed };
}
