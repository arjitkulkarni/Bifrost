/**
 * GitHub REST gateway (Octokit v22) — every GitHub operation Bifröst performs besides reading
 * source code: repository metadata, webhook installation, commit statuses, the single PR
 * comment, and the GitHub Actions runner round-trip (dispatch → find run → download artifact).
 *
 * Design decisions:
 * - One gateway per token; tokens are decrypted per operation by the caller and never cached.
 * - Retry/timeout policy comes from `createOctokit`; every failure leaves this module as
 *   `upstreamError('github', ...)` with the token scrubbed from the message.
 * - The PR comment is located by a hidden HTML marker, so re-publishing updates one comment
 *   instead of spamming the conversation.
 * - Workflow runs are correlated by a unique id that the runner workflow puts in its
 *   `run-name` (display title). `workflow_dispatch` returns no run id, so this is the only
 *   reliable link between a dispatch and its run.
 */
import type { Octokit } from '@octokit/rest';
import { unprocessable } from '../../lib/errors';
import { withCompleteAnswers } from '../source/completeAnswers';
import { archiveTooLarge, readArchive } from '../source/githubArchive';
import type { CommitState, GitHubGateway, PullRequestInfo, WorkflowRunInfo } from '../types';
import {
  createOctokit,
  githubStatusOf,
  toGitHubError,
  type OctokitFactoryOptions,
} from './octokit';

const MAX_STATUS_DESCRIPTION = 140;
const COMMENTS_PER_PAGE = 100;
const MAX_COMMENT_PAGES = 30;
/**
 * Far more than the results of a run. They were uploaded by a job in which code of a pull request
 * ran, and whatever it left there would otherwise end up in the memory of this process.
 */
const MAX_ARTIFACT_BYTES = 20 * 1024 * 1024;
const STORAGE_TIMEOUT_MS = 60_000;

export interface GitHubGatewayOptions extends Omit<OctokitFactoryOptions, 'token'> {
  /** Use a pre-built Octokit instance instead of constructing one (tests). */
  octokit?: Octokit;
}

interface RawWorkflowRun {
  id: number;
  name?: string | null;
  display_title?: string | null;
  status: string | null;
  conclusion: string | null;
  head_sha: string;
  html_url: string;
  created_at: string;
}

function toRunInfo(run: RawWorkflowRun): WorkflowRunInfo {
  return {
    id: run.id,
    name: run.name ?? null,
    displayTitle: run.display_title ?? null,
    status: run.status ?? null,
    conclusion: run.conclusion ?? null,
    headSha: run.head_sha,
    htmlUrl: run.html_url,
    createdAt: run.created_at,
  };
}

interface RawPullRequest {
  number: number;
  title: string;
  body: string | null;
  user: { login: string } | null;
  html_url: string;
  state: string;
  draft?: boolean;
  base: { ref: string; sha: string; repo: { full_name: string } };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  merged_at: string | null;
  merge_commit_sha: string | null;
}

function toPullRequestInfo(pr: RawPullRequest): PullRequestInfo {
  const merged = pr.merged_at !== null;
  return {
    number: pr.number,
    title: pr.title,
    body: pr.body ?? '',
    author: pr.user?.login ?? 'unknown',
    htmlUrl: pr.html_url,
    state: merged ? 'merged' : pr.state === 'closed' ? 'closed' : 'open',
    draft: pr.draft === true,
    baseBranch: pr.base.ref,
    baseSha: pr.base.sha,
    headBranch: pr.head.ref,
    headSha: pr.head.sha,
    // A deleted fork has no repository any more; it was someone else's all the same.
    fromFork: pr.head.repo?.full_name !== pr.base.repo.full_name,
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    closedAt: pr.closed_at,
    mergedAt: pr.merged_at,
    // While a pull request is open, GitHub reports a temporary test merge here.
    mergeSha: merged ? pr.merge_commit_sha : null,
  };
}

const truncate = (value: string, max: number) =>
  value.length <= max ? value : `${value.slice(0, max - 1)}…`;

/** Production factory used by the provider registry. */
export function createGitHubGateway(token: string): GitHubGateway {
  return createGitHubGatewayWith(token);
}

/** Factory with injectable Octokit / fetch / sleep (tests and tooling). */
export function createGitHubGatewayWith(
  token: string,
  options: GitHubGatewayOptions = {},
): GitHubGateway {
  if (!token) throw toGitHubError(new Error('no GitHub token is configured'), 'authenticate');
  const octokit = withCompleteAnswers(options.octokit ?? createOctokit({ ...options, token }));
  const fetchImpl =
    options.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));

  const call = async <T>(action: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      throw toGitHubError(err, action, token);
    }
  };

  /** The address is signed and short-lived, so it must be requested without our token. */
  const openStorage = async (url: string): Promise<ReadableStream<Uint8Array> | null> => {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) });
    if (response.ok) return response.body;
    const { status } = response;
    throw Object.assign(new Error(`artifact download returned ${status}`), { status });
  };

  const findWebhook = async (owner: string, repo: string, url: string): Promise<number | null> => {
    const { data } = await octokit.rest.repos.listWebhooks({ owner, repo, per_page: 100 });
    return data.find((hook) => hook.config.url === url)?.id ?? null;
  };

  return {
    async getAuthenticatedUser() {
      return call('get authenticated user', async () => {
        const { data } = await octokit.rest.users.getAuthenticated();
        return { login: data.login, id: data.id };
      });
    },

    async getRepository(owner, name) {
      return call(`get repository ${owner}/${name}`, async () => {
        const { data } = await octokit.rest.repos.get({ owner, repo: name });
        return {
          id: data.id,
          fullName: data.full_name,
          defaultBranch: data.default_branch,
          htmlUrl: data.html_url,
          private: data.private,
          canAdmin: data.permissions?.admin === true,
        };
      });
    },

    async getPullRequest(owner, name, number) {
      try {
        const { data } = await octokit.rest.pulls.get({ owner, repo: name, pull_number: number });
        return toPullRequestInfo(data);
      } catch (err) {
        if (githubStatusOf(err) === 404) return null;
        throw toGitHubError(err, `get pull request ${owner}/${name}#${number}`, token);
      }
    },

    async listOpenPullRequests(owner, name) {
      return call(`list pull requests of ${owner}/${name}`, async () => {
        const { data } = await octokit.rest.pulls.list({
          owner,
          repo: name,
          state: 'open',
          sort: 'updated',
          direction: 'desc',
          per_page: 100,
        });
        return data.map(toPullRequestInfo);
      });
    },

    async createWebhook(owner, name, input) {
      try {
        const { data } = await octokit.rest.repos.createWebhook({
          owner,
          repo: name,
          name: 'web',
          active: true,
          events: [...input.events].sort(),
          config: { url: input.url, secret: input.secret, content_type: 'json', insecure_ssl: '0' },
        });
        return { hookId: data.id };
      } catch (err) {
        // GitHub may have created it although its answer got lost. A second request is then refused,
        // and without the id nobody could ever remove the webhook. The address is the proof that it
        // is this one, so callers use an address for one secret only.
        const status = githubStatusOf(err);
        const isUnclear = status === null || status === 422 || status >= 500;
        const hookId = isUnclear
          ? await findWebhook(owner, name, input.url).catch(() => null)
          : null;
        if (hookId !== null) return { hookId };
        throw toGitHubError(err, `create webhook on ${owner}/${name}`, token);
      }
    },

    async deleteWebhook(owner, name, hookId) {
      try {
        await octokit.rest.repos.deleteWebhook({ owner, repo: name, hook_id: hookId });
      } catch (err) {
        // Already gone (deleted by hand or repository removed): the desired end state holds.
        if (githubStatusOf(err) === 404) return;
        throw toGitHubError(err, `delete webhook on ${owner}/${name}`, token);
      }
    },

    async setCommitStatus(
      owner: string,
      name: string,
      sha: string,
      input: { state: CommitState; context: string; description: string; targetUrl?: string },
    ) {
      await call(`set commit status on ${owner}/${name}`, async () => {
        await octokit.rest.repos.createCommitStatus({
          owner,
          repo: name,
          sha,
          state: input.state,
          context: input.context,
          description: truncate(input.description, MAX_STATUS_DESCRIPTION),
          ...(input.targetUrl ? { target_url: input.targetUrl } : {}),
        });
      });
    },

    async upsertPullRequestComment(owner, name, prNumber, marker, body) {
      const fullBody = body.includes(marker) ? body : `${marker}\n${body}`;
      return call(`publish comment on ${owner}/${name}#${prNumber}`, async () => {
        let existingId: number | null = null;
        let pages = 0;
        for await (const page of octokit.paginate.iterator(octokit.rest.issues.listComments, {
          owner,
          repo: name,
          issue_number: prNumber,
          per_page: COMMENTS_PER_PAGE,
        })) {
          if (++pages > MAX_COMMENT_PAGES) {
            throw unprocessable(
              `${owner}/${name}#${prNumber} has more than ${MAX_COMMENT_PAGES * COMMENTS_PER_PAGE} comments, too many to look for the one to update. No other one was added, because that would happen after every result`,
            );
          }
          const match = page.data.find(
            (c) => typeof c.body === 'string' && c.body.includes(marker),
          );
          if (match) {
            existingId = match.id;
            break;
          }
        }
        if (existingId !== null) {
          await octokit.rest.issues.updateComment({
            owner,
            repo: name,
            comment_id: existingId,
            body: fullBody,
          });
          return { commentId: existingId };
        }
        const { data } = await octokit.rest.issues.createComment({
          owner,
          repo: name,
          issue_number: prNumber,
          body: fullBody,
        });
        return { commentId: data.id };
      });
    },

    async dispatchWorkflow(owner, name, workflowFile, ref, inputs) {
      await call(`dispatch workflow ${workflowFile} on ${owner}/${name}`, async () => {
        await octokit.rest.actions.createWorkflowDispatch({
          owner,
          repo: name,
          workflow_id: workflowFile,
          ref,
          inputs,
        });
      });
    },

    async findWorkflowRun(owner, name, workflowFile, correlationId) {
      return call(`list workflow runs of ${workflowFile} on ${owner}/${name}`, async () => {
        const { data } = await octokit.rest.actions.listWorkflowRuns({
          owner,
          repo: name,
          workflow_id: workflowFile,
          event: 'workflow_dispatch',
          per_page: 50,
        });
        const runs = [...data.workflow_runs].sort(
          (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id,
        );
        const match = runs.find(
          (r) =>
            (r.display_title ?? '').includes(correlationId) ||
            (r.name ?? '').includes(correlationId),
        );
        return match ? toRunInfo(match) : null;
      });
    },

    async getWorkflowRun(owner, name, runId) {
      return call(`get workflow run ${runId} on ${owner}/${name}`, async () => {
        const { data } = await octokit.rest.actions.getWorkflowRun({
          owner,
          repo: name,
          run_id: runId,
        });
        return toRunInfo(data);
      });
    },

    async downloadRunArtifact(owner, name, runId, artifactName) {
      return call(
        `download artifact ${artifactName} of run ${runId} on ${owner}/${name}`,
        async () => {
          const { data } = await octokit.rest.actions.listWorkflowRunArtifacts({
            owner,
            repo: name,
            run_id: runId,
            per_page: 100,
            name: artifactName,
          });
          const artifact = data.artifacts
            .filter((a) => a.name === artifactName && !a.expired)
            .sort((a, b) => b.id - a.id)[0];
          if (!artifact) return null;
          const what = `Artifact ${artifactName} of workflow run ${runId}`;
          if (artifact.size_in_bytes > MAX_ARTIFACT_BYTES) {
            throw archiveTooLarge(what, MAX_ARTIFACT_BYTES);
          }
          try {
            const response = await octokit.rest.actions.downloadArtifact({
              owner,
              repo: name,
              artifact_id: artifact.id,
              archive_format: 'zip',
              // Octokit would return a download that breaks off as an empty file.
              request: { parseSuccessResponseBody: false },
            });
            // Some fetch stacks surface the redirect to the storage instead of following it.
            const { location } = response.headers as { location?: string };
            const body = location
              ? await openStorage(location)
              : (response.data as ReadableStream<Uint8Array> | null);
            return await readArchive(body, what, MAX_ARTIFACT_BYTES);
          } catch (err) {
            const status = githubStatusOf(err);
            if (status === 404 || status === 410) return null;
            throw err;
          }
        },
      );
    },
  };
}
