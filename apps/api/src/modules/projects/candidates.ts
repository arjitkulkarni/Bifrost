import type { Types } from 'mongoose';
import type { AnalysisCandidateDTO } from '@bifrost/shared';
import { providers } from '../../context';
import { PullRequest, type IPullRequest, type IRepository } from '../../db/models';
import { unprocessable } from '../../lib/errors';
import { getGithubToken } from '../integrations/access';
import { sourceFor } from './repoModels';
import { findRepository } from './repositories';
import { NO_GITHUB_TOKEN, toRequestError } from './repositoryErrors';

/** What can be analysed by hand, for the case that no webhook reports it. */

type Candidate = Omit<AnalysisCandidateDTO, 'pullRequestId'>;
type Known = Pick<IPullRequest, '_id' | 'number' | 'headSha' | 'headBranch'>;

/** The longest title that an analysis accepts. The first line of a commit has no limit. */
const MAX_TITLE = 300;

export async function listCandidates(
  organizationId: Types.ObjectId,
  projectId: Types.ObjectId,
  repositoryId: Types.ObjectId,
): Promise<AnalysisCandidateDTO[]> {
  const repository = await findRepository(organizationId, projectId, repositoryId);
  let candidates: Candidate[];
  try {
    candidates =
      repository.provider === 'github'
        ? await openPullRequests(repository)
        : await branchesAhead(repository);
  } catch (err) {
    throw toRequestError(repository, err);
  }
  const known = await PullRequest.find({
    organizationId,
    repositoryId,
    headSha: { $in: candidates.map((candidate) => candidate.headSha) },
  })
    .select('number headSha headBranch')
    .sort({ _id: -1 })
    .lean<Known[]>();
  return candidates.map((candidate) => {
    const analysed = findReport(candidate, known);
    return { ...candidate, pullRequestId: analysed ? String(analysed._id) : null };
  });
}

/**
 * Two pull requests on GitHub can have the same head and different targets, so the number decides.
 * Local branches are all compared with the default branch: the same commit has the same result.
 */
function findReport({ number, headRef, headSha }: Candidate, known: Known[]): Known | undefined {
  const same = known.filter((pull) => pull.headSha === headSha);
  return number === null
    ? (same.find((pull) => pull.headBranch === headRef) ?? same[0])
    : same.find((pull) => pull.number === number);
}

async function openPullRequests(repository: IRepository): Promise<Candidate[]> {
  const token = await getGithubToken(repository.organizationId);
  if (!token) throw unprocessable(NO_GITHUB_TOKEN);
  const { owner, name } = repository;
  const pulls = await providers().github(token).listOpenPullRequests(owner, name);
  return pulls.map((pull) => ({
    number: pull.number,
    title: pull.title.slice(0, MAX_TITLE),
    headRef: pull.headBranch,
    headSha: pull.headSha,
    baseRef: pull.baseBranch,
    author: pull.author,
    updatedAt: pull.updatedAt,
  }));
}

async function branchesAhead(repository: IRepository): Promise<Candidate[]> {
  const { source, ref } = await sourceFor(repository);
  const branches = (await source.listBranches?.(ref)) ?? [];
  const { defaultBranch } = repository;
  return branches
    .filter((branch) => branch.name !== defaultBranch && branch.ahead > 0)
    .sort((a, b) => timeOf(b.committedAt) - timeOf(a.committedAt))
    .map((branch) => ({
      number: null,
      title: (branch.subject.trim() || branch.name).slice(0, MAX_TITLE),
      headRef: branch.name,
      headSha: branch.sha,
      baseRef: defaultBranch,
      author: branch.author,
      updatedAt: branch.committedAt,
    }));
}

const timeOf = (date: string | null) => (date ? Date.parse(date) || 0 : 0);
