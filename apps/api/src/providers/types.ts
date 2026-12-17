import type { FileChange, RepoSnapshot } from '@bifrost/engine';
import type { AiAnalysisOutput, RunnerRequest, RunnerResults } from '@bifrost/shared';

/**
 * Provider boundaries. Every external system sits behind one of these interfaces so the
 * pipeline can be tested end to end with fakes, and so a local-development implementation
 * (local git, sandboxed local runner) can stand in for GitHub without code changes.
 */

/** Enough to address a repository through any provider. Tokens are decrypted per call, never cached. */
export interface RepoRef {
  provider: 'github' | 'local';
  repoKey: string;
  fullName: string;
  owner: string;
  name: string;
  defaultBranch: string;
  /** Local provider only. */
  localPath?: string | null;
  /** GitHub token to use for this call (organisation integration or server fallback). */
  token?: string | null;
}

export interface SnapshotOptions {
  /** Max files to load; extra files are skipped and the snapshot is marked truncated. */
  maxFiles?: number;
  /** Max bytes per file. */
  maxFileBytes?: number;
}

export interface BranchInfo {
  name: string;
  sha: string;
  /** Subject line of the last commit. */
  subject: string;
  author: string | null;
  committedAt: string | null;
  /** Commits the branch has and the default branch does not. */
  ahead: number;
}

export interface SourceProvider {
  readonly kind: 'github' | 'local';
  /** Resolve a branch/tag/sha to a full commit sha. */
  resolveRef(repo: RepoRef, ref: string): Promise<string>;
  /**
   * The commit a pull request started from. It is the base side of every comparison: work that
   * reached the base branch after the fork would otherwise look removed by the pull request.
   */
  mergeBase(repo: RepoRef, baseSha: string, headSha: string): Promise<string>;
  /** Branches, newest commit first. Only local repositories have it; GitHub lists pull requests. */
  listBranches?(repo: RepoRef): Promise<BranchInfo[]>;
  /** Load the text files of a repository at a commit (source, config, migrations, manifests). */
  getSnapshot(repo: RepoRef, sha: string, options?: SnapshotOptions): Promise<RepoSnapshot>;
  /** Files changed between two commits (three-dot / merge-base semantics, like a PR diff). */
  getChangedFiles(repo: RepoRef, baseSha: string, headSha: string): Promise<FileChange[]>;
  /** Read one file at a ref; null when it does not exist. */
  readFile(repo: RepoRef, ref: string, path: string): Promise<string | null>;
}

export type CommitState = 'pending' | 'success' | 'failure' | 'error';

export interface WorkflowRunInfo {
  id: number;
  name: string | null;
  displayTitle: string | null;
  status: string | null;
  conclusion: string | null;
  headSha: string;
  htmlUrl: string;
  createdAt: string;
}

export interface PullRequestInfo {
  number: number;
  title: string;
  body: string;
  author: string;
  htmlUrl: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  baseBranch: string;
  baseSha: string;
  headBranch: string;
  headSha: string;
  /** The head is in another repository, or that repository has been deleted. */
  fromFork: boolean;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  mergedAt: string | null;
  mergeSha: string | null;
}

/** GitHub REST operations Bifröst performs. Constructed per token. */
export interface GitHubGateway {
  /** Null when the pull request does not exist. */
  getPullRequest(owner: string, name: string, number: number): Promise<PullRequestInfo | null>;
  /** Most recently updated first, at most 100. */
  listOpenPullRequests(owner: string, name: string): Promise<PullRequestInfo[]>;
  getAuthenticatedUser(): Promise<{ login: string; id: number }>;
  getRepository(
    owner: string,
    name: string,
  ): Promise<{
    id: number;
    fullName: string;
    defaultBranch: string;
    htmlUrl: string;
    private: boolean;
    canAdmin: boolean;
  }>;
  createWebhook(
    owner: string,
    name: string,
    input: { url: string; secret: string; events: string[] },
  ): Promise<{ hookId: number }>;
  deleteWebhook(owner: string, name: string, hookId: number): Promise<void>;
  setCommitStatus(
    owner: string,
    name: string,
    sha: string,
    input: { state: CommitState; context: string; description: string; targetUrl?: string },
  ): Promise<void>;
  /** Create or update the single Bifröst comment on a PR, found by a hidden HTML marker. */
  upsertPullRequestComment(
    owner: string,
    name: string,
    prNumber: number,
    marker: string,
    body: string,
  ): Promise<{ commentId: number }>;
  dispatchWorkflow(
    owner: string,
    name: string,
    workflowFile: string,
    ref: string,
    inputs: Record<string, string>,
  ): Promise<void>;
  /** Find the workflow run whose display title contains `correlationId`. */
  findWorkflowRun(
    owner: string,
    name: string,
    workflowFile: string,
    correlationId: string,
  ): Promise<WorkflowRunInfo | null>;
  getWorkflowRun(owner: string, name: string, runId: number): Promise<WorkflowRunInfo>;
  /** Download an artifact of a run as zip bytes; null when absent or expired. */
  downloadRunArtifact(
    owner: string,
    name: string,
    runId: number,
    artifactName: string,
  ): Promise<Uint8Array | null>;
}

export interface VercelGateway {
  /** Environment variable NAMES per target (production/preview/development). Values are never requested. */
  listEnvKeys(projectId: string): Promise<Record<string, string[]>>;
  getProject(projectId: string): Promise<{ id: string; name: string }>;
}

export interface RunnerDispatchInput {
  runId: string;
  correlationId: string;
  repo: RepoRef;
  headRef: string;
  headSha: string;
  request: RunnerRequest;
  workflowFile: string;
}

export type RunnerPollResult =
  | { state: 'pending'; externalRunId?: string; externalRunUrl?: string }
  | { state: 'completed'; results: RunnerResults; externalRunId?: string; externalRunUrl?: string }
  | { state: 'failed'; error: string; externalRunId?: string; externalRunUrl?: string };

/** Executes runner checks in isolation. Bifröst never runs PR code in the API process. */
export interface ValidationRunner {
  readonly kind: 'github_actions' | 'local';
  dispatch(
    input: RunnerDispatchInput,
  ): Promise<{ externalRunId?: string; externalRunUrl?: string }>;
  poll(input: RunnerDispatchInput & { externalRunId?: string | null }): Promise<RunnerPollResult>;
}

export interface AiGenerateInput {
  /** System prompt (rules) and user content (structured evidence JSON). */
  system: string;
  user: string;
  /** JSON Schema for structured output (strict). */
  jsonSchema: Record<string, unknown>;
  schemaName: string;
  model?: string;
  /** Used as xAI safety_identifier / for logs; must not be PII. */
  safetyIdentifier?: string;
}

export interface AiGenerateResult {
  output: AiAnalysisOutput | unknown;
  rawText: string;
  model: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    cachedInputTokens: number;
  };
  latencyMs: number;
  attempts: number;
}

export interface AiProvider {
  readonly name: 'grok';
  isConfigured(): boolean;
  generate(input: AiGenerateInput): Promise<AiGenerateResult>;
}
