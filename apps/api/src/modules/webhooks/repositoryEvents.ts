import {
  handlePreviewDeployment,
  handleRunnerCompleted,
  requestGraphSync,
  type PreviewDeploymentInput,
} from '../pipeline/service';
import { ignored, processed, type Outcome } from './outcome';
import type { DeploymentStatusEvent, PushEvent, WorkflowRunEvent } from './payloads';
import type { ConnectedRepository } from './sender';

/** Pushes, finished workflows and deployments. */

export async function handlePush(
  event: PushEvent,
  repository: ConnectedRepository,
): Promise<Outcome> {
  // GitHub says which branch is the default one. Ours may be from before somebody changed it, and
  // the synchronisation that is requested here brings it up to date.
  if (event.deleted || event.ref !== `refs/heads/${event.repository.default_branch}`) {
    return ignored('Only pushes to the default branch change the dependency graph');
  }
  await requestGraphSync(String(repository.projectId));
  return processed;
}

/** Words of a title that are tried as the id of a validation run, from the last to the first. */
const MAX_WORDS = 10;

export async function handleWorkflowRun(
  event: WorkflowRunEvent,
  repository: ConnectedRepository,
): Promise<Outcome> {
  const run = event.workflow_run;
  if (event.action !== 'completed') return ignored('The workflow has not finished yet');
  // "@main" can follow the path and names the branch that the file was taken from.
  const [path] = run.path.split('@');
  if (path !== `.github/workflows/${repository.runner.workflowFile}`) {
    return ignored('Not the workflow that runs the checks');
  }
  // A pull request can bring its own file under this name, with any title it likes. What counts
  // was started by us, from the default branch, where the file has been reviewed.
  if (run.event !== 'workflow_dispatch' || run.head_branch !== event.repository.default_branch) {
    return ignored('Not started on the default branch through workflow_dispatch');
  }
  const words = (run.display_title ?? '')
    .slice(-2_000)
    .split(/\s+/)
    .map((word) => word.replace(/^[^\w]+|[^\w]+$/g, ''))
    .filter((word) => word !== '' && word.length <= 200)
    .reverse()
    .slice(0, MAX_WORDS);
  for (const correlationId of words) {
    const isOurs = await handleRunnerCompleted({
      repositoryId: String(repository._id),
      correlationId,
      externalRunId: run.id,
      conclusion: run.conclusion ?? null,
      htmlUrl: run.html_url,
    });
    if (isOurs) return processed;
  }
  return ignored('No validation is waiting for this workflow run');
}

const STATES: Record<string, PreviewDeploymentInput['state']> = {
  queued: 'pending',
  waiting: 'pending',
  pending: 'pending',
  in_progress: 'pending',
  success: 'success',
  failure: 'failure',
  error: 'error',
  inactive: 'inactive',
};

export async function handleDeploymentStatus(
  event: DeploymentStatusEvent,
  repository: ConnectedRepository,
): Promise<Outcome> {
  const { deployment, deployment_status: status } = event;
  const state = Object.hasOwn(STATES, status.state) ? STATES[status.state] : undefined;
  if (!state) return ignored('This deployment state is not known');
  await handlePreviewDeployment({
    repositoryId: String(repository._id),
    sha: deployment.sha,
    url: webAddress(status.environment_url),
    externalId: String(deployment.id),
    environment: deployment.environment,
    state,
    provider: providerOf(deployment.creator?.login),
  });
  return processed;
}

/** The address is shown as a link and requested later, where lib/safeHttp.ts decides about it. */
function webAddress(text: string | null | undefined): string | null {
  if (!text || !URL.canParse(text)) return null;
  const url = new URL(text);
  return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
}

function providerOf(login = ''): PreviewDeploymentInput['provider'] {
  if (login === 'vercel[bot]') return 'vercel';
  // Every other app has "[bot]" in its name; people and workflows deploy with GitHub's own means.
  return login.endsWith('[bot]') && login !== 'github-actions[bot]' ? 'other' : 'github';
}
