import type { RunnerRequest, RunnerResults } from '@bifrost/shared';
import { providers } from '../../context';
import { PermanentJobError } from '../../jobs/types';
import { isAppError } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { redact } from '../../modules/ai/redact';
import type {
  GitHubGateway,
  RepoRef,
  RunnerDispatchInput,
  RunnerPollResult,
  ValidationRunner,
  WorkflowRunInfo,
} from '../types';
import { RESULTS_ARTIFACT, readResultsArchive } from './artifact';
import { noGithubToken } from './availability';
import { UnusableResults, parseResults } from './results';

/**
 * Runs checks in GitHub Actions of the repository itself.
 *
 * The workflow is started on the default branch, where the workflow file and the runner program have
 * been reviewed; the commit of the pull request is only what they work on. GitHub does not say which
 * run a start has led to, so the workflow writes our correlation id into the title of its run.
 *
 * What comes back is a claim: the job executed code of the pull request. It is accepted only from a
 * run of the configured workflow on the default branch, and only in the expected form.
 */

/** GitHub accepts 65,535 characters for all inputs together. */
const MAX_REQUEST_LENGTH = 60_000;
const MAX_QUOTE = 300;
/** What GitHub has done appears in its lists some seconds later: a new run, a finished artifact. */
const ATTEMPTS = 5;
const PAUSE_MS = 2_000;

type PollInput = RunnerDispatchInput & { externalRunId?: string | null };
interface Reference {
  externalRunId?: string;
  externalRunUrl?: string;
}

export class GitHubActionsRunner implements ValidationRunner {
  readonly kind = 'github_actions' as const;

  constructor(private readonly options: { pauseMs?: number } = {}) {}

  private readonly pause = () =>
    new Promise((done) => setTimeout(done, this.options.pauseMs ?? PAUSE_MS));

  /**
   * Starts the workflow. A failure that another attempt cannot repair is a PermanentJobError whose
   * message says what to change in the repository or the token.
   */
  async dispatch(input: RunnerDispatchInput): Promise<Reference> {
    const { repo, correlationId, workflowFile } = input;
    if (!/^[\w.-]{1,200}\.ya?ml$/.test(workflowFile)) {
      throw new PermanentJobError(
        `"${workflowFile.slice(0, 100)}" is not the name of a workflow file. Correct RUNNER_WORKFLOW_FILE on the API.`,
      );
    }
    if (!repo.token) throw new PermanentJobError(noGithubToken(repo.fullName));
    const github = providers().github(repo.token);
    const find = () => github.findWorkflowRun(repo.owner, repo.name, workflowFile, correlationId);
    const inputs = { request: serialise(input.request), correlationId };
    try {
      // This can be the second attempt after a lost answer, and the checks must not run twice.
      const started = await find();
      if (started) return referenceTo(started);
    } catch (err) {
      throw explained(err, input);
    }
    try {
      await github.dispatchWorkflow(
        repo.owner,
        repo.name,
        workflowFile,
        repo.defaultBranch,
        inputs,
      );
      return {};
    } catch (err) {
      const status = githubStatus(err);
      // GitHub may have started the workflow although it did not answer, or answered with an error.
      for (let i = 0; i < ATTEMPTS && (status === null || status >= 500); i++) {
        await this.pause();
        const started = await find().catch(() => null);
        if (started) return referenceTo(started);
      }
      throw explained(err, input);
    }
  }

  async poll(input: PollInput): Promise<RunnerPollResult> {
    const { repo } = input;
    let known: Reference = input.externalRunId ? { externalRunId: input.externalRunId } : {};
    const failed = (error: string): RunnerPollResult => ({ state: 'failed', error, ...known });
    if (!repo.token) return failed(noGithubToken(repo.fullName));
    const github = providers().github(repo.token);
    try {
      const run = await findRun(github, input);
      if (!run) return { state: 'pending' };
      known = referenceTo(run);
      const results = await this.resultsOf(run, github, input);
      return results ? { state: 'completed', results, ...known } : { state: 'pending', ...known };
    } catch (err) {
      const reason = err instanceof UnusableResults ? err.message : lastingProblem(err, input);
      if (reason) return failed(reason);
      if (!isAppError(err)) throw err;
      // The gateway refuses to load an artifact that is far too large.
      if (err.code === 'unprocessable') return failed(err.message);
      if (err.code !== 'upstream_error') throw err;
      // GitHub has a bad moment. The run goes on meanwhile, and the deadline ends the waiting.
      logger.warn({ err, runId: input.runId }, 'GitHub could not be asked about a workflow run');
      return { state: 'pending', ...known };
    }
  }

  /** Null while the run is at work. Throws UnusableResults when nothing can be expected from it. */
  private async resultsOf(
    run: WorkflowRunInfo,
    github: GitHubGateway,
    { repo, correlationId, request, workflowFile }: PollInput,
  ): Promise<RunnerResults | null> {
    if (![run.displayTitle, run.name].some((title) => title?.includes(correlationId))) {
      throw new UnusableResults(
        'The workflow run belongs to another validation, so its results were not used.',
      );
    }
    if (run.status !== 'completed') return null;
    if (!(await startedFromDefaultBranch(run, repo))) {
      throw new UnusableResults(
        `The workflow was not started from ${repo.defaultBranch}, so its results were not used. On another branch the workflow itself could have been changed.`,
      );
    }
    const archive = await this.download(github, repo, run);
    if (!archive) throw new UnusableResults(withoutResults(run, repo, workflowFile));
    const results = parseResults(readResultsArchive(archive), request);
    // The address in the file was written by the job. This one comes from GitHub.
    return { ...results, environment: { ...results.environment, runUrl: run.htmlUrl } };
  }

  /** Results are uploaded whatever the checks said, so a cancelled run can have some as well. */
  private async download(
    github: GitHubGateway,
    repo: RepoRef,
    run: WorkflowRunInfo,
  ): Promise<Uint8Array | null> {
    for (let attempt = 1; ; attempt++) {
      const archive = await github.downloadRunArtifact(
        repo.owner,
        repo.name,
        run.id,
        RESULTS_ARTIFACT,
      );
      // Only a successful run must have an artifact, so only there it is worth asking again.
      if (archive || run.conclusion !== 'success' || attempt === ATTEMPTS) return archive;
      await this.pause();
    }
  }
}

const referenceTo = (run: WorkflowRunInfo): Reference => ({
  externalRunId: String(run.id),
  externalRunUrl: run.htmlUrl,
});

/**
 * The run as GitHub knows it now; null while it has not appeared yet. Its id is known from an
 * earlier search, which only sees runs of the configured workflow, or from a webhook, where the
 * file was compared.
 */
async function findRun(
  github: GitHubGateway,
  { repo, workflowFile, correlationId, externalRunId }: PollInput,
): Promise<WorkflowRunInfo | null> {
  const id = Number(externalRunId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return github.findWorkflowRun(repo.owner, repo.name, workflowFile, correlationId);
  }
  try {
    return await github.getWorkflowRun(repo.owner, repo.name, id);
  } catch (err) {
    if (githubStatus(err) !== 404) throw err;
    throw new UnusableResults(
      'The workflow run was deleted on GitHub, so its results are lost. Start the checks again.',
    );
  }
}

/** The lists of test files only decide which failures are shown first, so they may be left out. */
function serialise(request: RunnerRequest): string {
  const complete = JSON.stringify(request);
  if (complete.length <= MAX_REQUEST_LENGTH) return complete;
  const checks = request.checks.map(({ testFiles: _testFiles, ...check }) => check);
  const short = JSON.stringify({ ...request, checks });
  if (short.length > MAX_REQUEST_LENGTH) {
    throw new PermanentJobError(
      'The commands in bifrost.config.json are too long to be sent to GitHub. Put them into scripts of package.json.',
    );
  }
  logger.info({ runId: request.runId }, 'request too long for GitHub, sent without test files');
  return short;
}

/**
 * Whoever may push can add a changed copy of the workflow to a branch and start it there with our
 * correlation id in the title. The commit of such a run is not part of the default branch.
 */
async function startedFromDefaultBranch(run: WorkflowRunInfo, repo: RepoRef): Promise<boolean> {
  const source = providers().source('github');
  try {
    return (await source.mergeBase(repo, run.headSha, repo.defaultBranch)) === run.headSha;
  } catch (err) {
    // No common history, or a commit that this repository does not have any more.
    if (isAppError(err) && (err.status === 422 || githubStatus(err) === 404)) return false;
    throw err;
  }
}

const CONCLUSIONS: Record<string, string> = {
  cancelled: 'was cancelled',
  timed_out: 'took too long and was stopped by GitHub',
  failure: 'failed',
  startup_failure: 'could not be started by GitHub',
  action_required: 'needs an approval on GitHub',
  skipped: 'was skipped',
};

function withoutResults(run: WorkflowRunInfo, repo: RepoRef, workflowFile: string): string {
  if (run.conclusion === 'success') {
    return `The workflow run succeeded but left no artifact ${RESULTS_ARTIFACT}. Compare .github/workflows/${workflowFile} on ${repo.defaultBranch} with the current template of Bifröst.`;
  }
  const what = CONCLUSIONS[run.conclusion ?? ''] ?? 'ended';
  return `The workflow run ${what} before it handed over results. Open it on GitHub to see which step was the last one.`;
}

// ── Errors ─────────────────────────────────────────────────────────────

const githubStatus = (err: unknown): number | null => {
  const details = isAppError(err) ? (err.details as { status?: unknown } | undefined) : undefined;
  return typeof details?.status === 'number' ? details.status : null;
};

/** A problem that stays ends the job at once. Everything else is left for another attempt. */
function explained(err: unknown, input: RunnerDispatchInput): unknown {
  const reason = lastingProblem(err, input);
  return reason ? new PermanentJobError(reason) : err;
}

/** Explains an answer of GitHub that will be the same next time, or returns null for other errors. */
function lastingProblem(err: unknown, { repo, workflowFile }: PollInput): string | null {
  const { fullName, defaultBranch } = repo;
  const message = err instanceof Error ? err.message : '';
  const quote = `GitHub says: ${redact(message).slice(0, MAX_QUOTE)}`;
  switch (githubStatus(err)) {
    case 401:
      return `GitHub did not accept the token for ${fullName}. It may have expired or been revoked. Connect GitHub again under Settings → Integrations.`;
    case 403:
      // Too many requests are answered with the same status as a missing permission. So is a token
      // that an organisation has not approved, which only the answer itself tells.
      return /rate limit|abuse/i.test(message)
        ? null
        : `The GitHub token may not start or read workflows of ${fullName}. Give it the permission "Actions: read and write" for this repository. ${quote}`;
    case 404:
      return `.github/workflows/${workflowFile} was not found on ${defaultBranch} of ${fullName}, so the checks could not be started. Copy it there together with .github/bifrost-runner.mjs (see runner/README.md of Bifröst). If it is there, the token may not see the Actions of this repository.`;
    case 422:
      return `GitHub refused to start .github/workflows/${workflowFile} of ${fullName}. Compare it with the current template of Bifröst. ${quote}`;
    default:
      return null;
  }
}
