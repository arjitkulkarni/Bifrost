import type { Types } from 'mongoose';
import { providers } from '../../context';
import { PullRequest, type IPullRequest, type IRepository } from '../../db/models';
import { logger } from '../../lib/logger';
import { mapLimited } from '../../providers/source/mapLimited';
import type { GitHubGateway } from '../../providers/types';
import { STATUS_CONTEXT } from '../github/publish';
import { getGithubToken } from '../integrations/access';
import { WORKING_STATES } from '../pullRequests/current';
import { externalText } from './repositoryErrors';

/**
 * Tidies up on GitHub when a repository or a whole project is removed here. An outage of GitHub or a
 * revoked token must not keep anyone from removing something, so nothing in here fails: what had to
 * stay is returned, and the audit log names it.
 */

const TIMEOUT_MS = 15_000;
const PARALLEL_REQUESTS = 4;
const ENDED = 'The analysis was stopped, because the repository was disconnected from Bifröst';

type Interrupted = Pick<IPullRequest, 'repositoryId' | 'number' | 'headSha'>;

/**
 * Open pull requests whose analysis is at work. GitHub shows their commits as "pending", which
 * nobody could end later, and a branch that requires the status could not be merged any more.
 */
export const findInterrupted = (
  filter: Pick<IPullRequest, 'organizationId' | 'projectId'> &
    Partial<Pick<IPullRequest, 'repositoryId'>>,
): Promise<Interrupted[]> =>
  PullRequest.find({ ...filter, githubState: 'open', pipelineState: { $in: WORKING_STATES } })
    .select('repositoryId number headSha')
    .lean<Interrupted[]>()
    .exec();

/** What is still on GitHub, as metadata for the audit log. Empty when nothing is. */
export interface LeftOnGitHub {
  /** They do no harm, because their events are no longer accepted. */
  webhooksLeftOnGitHub?: string[];
  /** Pull requests whose last commit may be shown as "pending" for good. */
  pendingOnGitHub?: string[];
}

export async function leaveGitHub(
  organizationId: Types.ObjectId,
  repositories: IRepository[],
  interrupted: Interrupted[],
  timeoutMs = TIMEOUT_MS,
): Promise<LeftOnGitHub> {
  const onGitHub = repositories.filter((repository) => repository.provider === 'github');
  const webhooks = onGitHub.flatMap(({ fullName, owner, name, webhook: { hookId } }): Task[] =>
    hookId === null
      ? []
      : [{ name: fullName, run: (github) => github.deleteWebhook(owner, name, hookId) }],
  );
  const statuses = interrupted.flatMap(({ repositoryId, number, headSha }): Task[] => {
    const repository = onGitHub.find(({ _id }) => _id.equals(repositoryId));
    if (!repository) return [];
    const { fullName, owner, name } = repository;
    const status = { state: 'error', context: STATUS_CONTEXT, description: ENDED } as const;
    const run: Task['run'] = (github) => github.setCommitStatus(owner, name, headSha, status);
    return [{ name: `${fullName}#${number}`, run }];
  });
  if (webhooks.length + statuses.length === 0) return {};

  const token = await getGithubToken(organizationId).catch(() => null);
  const github = token ? providers().github(token) : null;
  const deadline = Date.now() + timeoutMs;
  // Nobody can merge with a pending status, while a forgotten webhook only costs GitHub a request.
  const pendingOnGitHub = await attempt(github, statuses, deadline);
  const webhooksLeftOnGitHub = await attempt(github, webhooks, deadline);
  return {
    ...(webhooksLeftOnGitHub.length > 0 ? { webhooksLeftOnGitHub } : {}),
    ...(pendingOnGitHub.length > 0 ? { pendingOnGitHub } : {}),
  };
}

interface Task {
  name: string;
  run(github: GitHubGateway): Promise<void>;
}

/** Returns the names of the tasks that did not succeed before the deadline. */
async function attempt(
  github: GitHubGateway | null,
  tasks: Task[],
  deadline: number,
): Promise<string[]> {
  if (!github) return tasks.map((task) => task.name);
  const results = await mapLimited(tasks, PARALLEL_REQUESTS, async ({ name, run }) => {
    if (Date.now() >= deadline) return name;
    try {
      await inTime(run(github), deadline);
      return null;
    } catch (err) {
      logger.warn({ name, reason: externalText(err) }, 'something could not be removed on GitHub');
      return name;
    }
  });
  return results.filter((name) => name !== null);
}

async function inTime(work: Promise<void>, deadline: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    const tooLate = () => reject(new Error('GitHub did not answer in time'));
    timer = setTimeout(tooLate, deadline - Date.now());
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
