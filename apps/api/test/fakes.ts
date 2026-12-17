import type { FileChange, FileMap, RepoSnapshot } from '@bifrost/engine';
import type { RunnerResults } from '@bifrost/shared';
import type { Providers } from '../src/context';
import type {
  AiGenerateInput,
  AiGenerateResult,
  AiProvider,
  BranchInfo,
  GitHubGateway,
  PullRequestInfo,
  RepoRef,
  RunnerDispatchInput,
  RunnerPollResult,
  SourceProvider,
  ValidationRunner,
  VercelGateway,
  WorkflowRunInfo,
} from '../src/providers/types';

/**
 * In-memory fakes for every external boundary. Tests register these as the default providers
 * (see setup.ts) and script their behaviour per test. Nothing here touches the network.
 */

// ── Source control ─────────────────────────────────────────────────────
export class FakeSourceProvider implements SourceProvider {
  readonly kind: 'github' | 'local';
  private commits = new Map<string, Map<string, FileMap>>(); // repoKey → sha → files
  private refs = new Map<string, Map<string, string>>(); // repoKey → ref → sha
  private mergeBases = new Map<string, string>(); // repoKey@base...head → sha
  /** repoKey → error thrown by every call for that repository (no access, deleted, network). */
  unavailable = new Map<string, Error>();

  constructor(kind: 'github' | 'local' = 'github') {
    this.kind = kind;
  }

  /** Register a commit's full file map; optionally point refs (branch names) at it. */
  addCommit(repoKey: string, sha: string, files: FileMap, refs: string[] = []): this {
    if (!this.commits.has(repoKey)) this.commits.set(repoKey, new Map());
    if (!this.refs.has(repoKey)) this.refs.set(repoKey, new Map());
    this.commits.get(repoKey)!.set(sha, { ...files });
    for (const ref of refs) this.refs.get(repoKey)!.set(ref, sha);
    return this;
  }

  /** Without this, the base commit itself counts as the point where the pull request started. */
  setMergeBase(repoKey: string, baseSha: string, headSha: string, mergeBaseSha: string): this {
    this.mergeBases.set(`${repoKey}@${baseSha}...${headSha}`, mergeBaseSha);
    return this;
  }

  reset(): void {
    this.commits.clear();
    this.refs.clear();
    this.mergeBases.clear();
    this.unavailable.clear();
  }

  private assertAvailable(repoKey: string): void {
    const error = this.unavailable.get(repoKey);
    if (error) throw error;
  }

  private files(repoKey: string, sha: string): FileMap {
    this.assertAvailable(repoKey);
    const files = this.commits.get(repoKey)?.get(sha);
    if (!files) throw new Error(`FakeSourceProvider: unknown commit ${repoKey}@${sha}`);
    return files;
  }

  async mergeBase(repo: RepoRef, baseSha: string, headSha: string): Promise<string> {
    this.assertAvailable(repo.repoKey);
    return this.mergeBases.get(`${repo.repoKey}@${baseSha}...${headSha}`) ?? baseSha;
  }

  async listBranches(repo: RepoRef): Promise<BranchInfo[]> {
    this.assertAvailable(repo.repoKey);
    return [...(this.refs.get(repo.repoKey) ?? [])].map(([name, sha]) => ({
      name,
      sha,
      subject: `Last commit of ${name}`,
      author: 'Test Author',
      committedAt: '2026-01-01T00:00:00.000Z',
      ahead: name === repo.defaultBranch ? 0 : 1,
    }));
  }

  async resolveRef(repo: RepoRef, ref: string): Promise<string> {
    this.assertAvailable(repo.repoKey);
    const sha =
      this.refs.get(repo.repoKey)?.get(ref) ??
      (this.commits.get(repo.repoKey)?.has(ref) ? ref : null);
    if (!sha) throw new Error(`FakeSourceProvider: unknown ref ${repo.repoKey}@${ref}`);
    return sha;
  }

  async getSnapshot(repo: RepoRef, sha: string): Promise<RepoSnapshot> {
    return { repoKey: repo.repoKey, ref: sha, sha, files: { ...this.files(repo.repoKey, sha) } };
  }

  async getChangedFiles(repo: RepoRef, baseSha: string, headSha: string): Promise<FileChange[]> {
    const base = this.files(repo.repoKey, baseSha);
    const head = this.files(repo.repoKey, headSha);
    const changes: FileChange[] = [];
    for (const [path, content] of Object.entries(head)) {
      if (!(path in base)) changes.push({ repoKey: repo.repoKey, path, status: 'added' });
      else if (base[path] !== content)
        changes.push({ repoKey: repo.repoKey, path, status: 'modified' });
    }
    for (const path of Object.keys(base)) {
      if (!(path in head)) changes.push({ repoKey: repo.repoKey, path, status: 'removed' });
    }
    return changes.sort((a, b) => a.path.localeCompare(b.path));
  }

  async readFile(repo: RepoRef, ref: string, path: string): Promise<string | null> {
    const sha = await this.resolveRef(repo, ref).catch(() => ref);
    return this.commits.get(repo.repoKey)?.get(sha)?.[path] ?? null;
  }
}

// ── GitHub ─────────────────────────────────────────────────────────────
export interface GitHubCall {
  method: string;
  args: unknown[];
}

export class FakeGitHubGateway implements GitHubGateway {
  calls: GitHubCall[] = [];
  statuses: Array<{
    owner: string;
    name: string;
    sha: string;
    state: string;
    context: string;
    description: string;
    targetUrl?: string;
  }> = [];
  comments = new Map<string, { commentId: number; body: string }>(); // `${owner}/${name}#${pr}` → comment
  dispatches: Array<{
    owner: string;
    name: string;
    workflowFile: string;
    ref: string;
    inputs: Record<string, string>;
  }> = [];
  workflowRuns: WorkflowRunInfo[] = [];
  artifacts = new Map<number, Uint8Array>(); // runId → zip bytes
  canAdmin = true;
  pullRequests = new Map<string, PullRequestInfo>(); // `${owner}/${name}#${number}` → pull request
  /** Method name → error it throws, to play an outage or a missing permission. */
  errors: Partial<Record<keyof GitHubGateway, Error>> = {};
  private nextId = 1000;

  private record(method: keyof GitHubGateway, ...args: unknown[]) {
    this.calls.push({ method, args });
    const error = this.errors[method];
    if (error) throw error;
  }

  /** Register an open pull request; pass what the test cares about. */
  addPullRequest(
    fullName: string,
    input: Partial<PullRequestInfo> & { number: number; headSha: string },
  ): PullRequestInfo {
    const pr: PullRequestInfo = {
      title: `Pull request ${input.number}`,
      body: '',
      author: 'octo-author',
      htmlUrl: `https://github.com/${fullName}/pull/${input.number}`,
      state: 'open',
      draft: false,
      baseBranch: 'main',
      baseSha: 'base',
      headBranch: `feature-${input.number}`,
      fromFork: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      closedAt: null,
      mergedAt: null,
      mergeSha: null,
      ...input,
    };
    this.pullRequests.set(`${fullName}#${input.number}`, pr);
    return pr;
  }

  async getPullRequest(owner: string, name: string, number: number) {
    this.record('getPullRequest', owner, name, number);
    return this.pullRequests.get(`${owner}/${name}#${number}`) ?? null;
  }
  async listOpenPullRequests(owner: string, name: string) {
    this.record('listOpenPullRequests', owner, name);
    return [...this.pullRequests]
      .filter(([key, pr]) => key.startsWith(`${owner}/${name}#`) && pr.state === 'open')
      .map(([, pr]) => pr);
  }

  async getAuthenticatedUser() {
    this.record('getAuthenticatedUser');
    return { login: 'octo-tester', id: 42 };
  }
  async getRepository(owner: string, name: string) {
    this.record('getRepository', owner, name);
    return {
      id: 9000 + name.length,
      fullName: `${owner}/${name}`,
      defaultBranch: 'main',
      htmlUrl: `https://github.com/${owner}/${name}`,
      private: false,
      canAdmin: this.canAdmin,
    };
  }
  async createWebhook(
    owner: string,
    name: string,
    input: { url: string; secret: string; events: string[] },
  ) {
    this.record('createWebhook', owner, name, { ...input, secret: '[redacted]' });
    return { hookId: this.nextId++ };
  }
  async deleteWebhook(owner: string, name: string, hookId: number) {
    this.record('deleteWebhook', owner, name, hookId);
  }
  async setCommitStatus(
    owner: string,
    name: string,
    sha: string,
    input: { state: string; context: string; description: string; targetUrl?: string },
  ) {
    this.record('setCommitStatus', owner, name, sha, input);
    this.statuses.push({ owner, name, sha, ...input });
  }
  async upsertPullRequestComment(
    owner: string,
    name: string,
    prNumber: number,
    _marker: string,
    body: string,
  ) {
    this.record('upsertPullRequestComment', owner, name, prNumber);
    const key = `${owner}/${name}#${prNumber}`;
    const existing = this.comments.get(key);
    const commentId = existing?.commentId ?? this.nextId++;
    this.comments.set(key, { commentId, body });
    return { commentId };
  }
  async dispatchWorkflow(
    owner: string,
    name: string,
    workflowFile: string,
    ref: string,
    inputs: Record<string, string>,
  ) {
    this.record('dispatchWorkflow', owner, name, workflowFile, ref, inputs);
    this.dispatches.push({ owner, name, workflowFile, ref, inputs });
  }
  async findWorkflowRun(owner: string, name: string, workflowFile: string, correlationId: string) {
    this.record('findWorkflowRun', owner, name, workflowFile, correlationId);
    return this.workflowRuns.find((r) => r.displayTitle?.includes(correlationId)) ?? null;
  }
  async getWorkflowRun(owner: string, name: string, runId: number) {
    this.record('getWorkflowRun', owner, name, runId);
    const run = this.workflowRuns.find((r) => r.id === runId);
    if (!run) throw new Error(`FakeGitHubGateway: unknown run ${runId}`);
    return run;
  }
  async downloadRunArtifact(owner: string, name: string, runId: number, artifactName: string) {
    this.record('downloadRunArtifact', owner, name, runId, artifactName);
    return this.artifacts.get(runId) ?? null;
  }
}

// ── Vercel ─────────────────────────────────────────────────────────────
export class FakeVercelGateway implements VercelGateway {
  envKeys: Record<string, Record<string, string[]>> = {}; // projectId → target → keys
  error: Error | null = null;
  async listEnvKeys(projectId: string) {
    if (this.error) throw this.error;
    return this.envKeys[projectId] ?? { production: [], preview: [], development: [] };
  }
  async getProject(projectId: string) {
    if (this.error) throw this.error;
    return { id: projectId, name: `vercel-${projectId}` };
  }
}

// ── Runner ─────────────────────────────────────────────────────────────
export class FakeRunner implements ValidationRunner {
  readonly kind: 'github_actions' | 'local';
  dispatched: RunnerDispatchInput[] = [];
  /** Results to return on poll, keyed by run id; a function can compute them from the request. */
  results = new Map<string, RunnerResults>();
  resultFactory: ((input: RunnerDispatchInput) => RunnerResults) | null = null;
  pendingPolls = 0;
  dispatchError: Error | null = null;
  pollError: Error | null = null;
  /** The runner reports that the whole run failed, for example because the workflow was cancelled. */
  failure: string | null = null;

  constructor(kind: 'github_actions' | 'local' = 'github_actions') {
    this.kind = kind;
  }

  async dispatch(input: RunnerDispatchInput) {
    if (this.dispatchError) throw this.dispatchError;
    this.dispatched.push(input);
    return {
      externalRunId: `fake-${input.runId}`,
      externalRunUrl: `https://runner.test/runs/${input.runId}`,
    };
  }

  async poll(
    input: RunnerDispatchInput & { externalRunId?: string | null },
  ): Promise<RunnerPollResult> {
    if (this.pollError) throw this.pollError;
    if (this.failure)
      return {
        state: 'failed',
        error: this.failure,
        externalRunId: input.externalRunId ?? undefined,
      };
    if (this.pendingPolls > 0) {
      this.pendingPolls--;
      return { state: 'pending', externalRunId: input.externalRunId ?? undefined };
    }
    const results = this.results.get(input.runId) ?? this.resultFactory?.(input);
    if (!results) return { state: 'failed', error: 'FakeRunner: no results configured' };
    return { state: 'completed', results, externalRunId: input.externalRunId ?? undefined };
  }
}

const KIND_CATEGORY = {
  typecheck: 'typecheck',
  unit_tests: 'tests',
  integration_tests: 'integration',
  build: 'build',
  migration_up_down: 'database_migration',
} as const;

/** All runner checks passed, mirroring the request. */
export function passingResults(input: RunnerDispatchInput): RunnerResults {
  const now = new Date().toISOString();
  return {
    protocolVersion: 1,
    runId: input.runId,
    repoKey: input.request.repoKey,
    headSha: input.headSha,
    startedAt: now,
    finishedAt: now,
    environment: { runner: 'fake', nodeVersion: process.version },
    checks: input.request.checks.map((c) => ({
      checkId: c.checkId,
      kind: c.kind,
      category: KIND_CATEGORY[c.kind],
      status: 'passed' as const,
      command: c.command,
      exitCode: 0,
      durationMs: 5,
      summary: `${c.kind} passed`,
      tests:
        c.kind === 'unit_tests' || c.kind === 'integration_tests'
          ? { total: 3, passed: 3, failed: 0, skipped: 0, failures: [] }
          : undefined,
      logExcerpt: '',
    })),
  };
}

// ── AI ─────────────────────────────────────────────────────────────────
export class FakeAiProvider implements AiProvider {
  readonly name = 'grok' as const;
  configured = false;
  inputs: AiGenerateInput[] = [];
  respond: ((input: AiGenerateInput) => unknown) | null = null;
  error: Error | null = null;

  isConfigured() {
    return this.configured;
  }

  async generate(input: AiGenerateInput): Promise<AiGenerateResult> {
    this.inputs.push(input);
    if (this.error) throw this.error;
    const output = this.respond?.(input) ?? {};
    return {
      output,
      rawText: JSON.stringify(output),
      model: input.model ?? 'grok-fake',
      usage: { inputTokens: 1200, outputTokens: 400, reasoningTokens: 0, cachedInputTokens: 0 },
      latencyMs: 12,
      attempts: 1,
    };
  }
}

// ── Bundle ─────────────────────────────────────────────────────────────
export interface Fakes {
  githubSource: FakeSourceProvider;
  localSource: FakeSourceProvider;
  github: FakeGitHubGateway;
  vercel: FakeVercelGateway;
  githubRunner: FakeRunner;
  localRunner: FakeRunner;
  ai: FakeAiProvider;
  fetchCalls: Array<{ url: string; init?: RequestInit }>;
  /** Responses for providers().fetch, matched by URL prefix. Unmatched URLs → 404. */
  fetchRoutes: Array<{
    prefix: string;
    status: number;
    body: unknown;
    headers?: Record<string, string>;
  }>;
  now: Date | null;
}

export function createFakes(): Fakes {
  return {
    githubSource: new FakeSourceProvider('github'),
    localSource: new FakeSourceProvider('local'),
    github: new FakeGitHubGateway(),
    vercel: new FakeVercelGateway(),
    githubRunner: new FakeRunner('github_actions'),
    localRunner: new FakeRunner('local'),
    ai: new FakeAiProvider(),
    fetchCalls: [],
    fetchRoutes: [],
    now: null,
  };
}

export function providersFromFakes(f: Fakes): Providers {
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    f.fetchCalls.push({ url, init });
    const route = f.fetchRoutes.find((r) => url.startsWith(r.prefix));
    if (!route) return new Response('not found', { status: 404 });
    const body = typeof route.body === 'string' ? route.body : JSON.stringify(route.body);
    return new Response(body, {
      status: route.status,
      headers: { 'content-type': 'application/json', ...route.headers },
    });
  }) as typeof fetch;
  return {
    source: (kind) => (kind === 'local' ? f.localSource : f.githubSource),
    github: () => f.github,
    vercel: () => f.vercel,
    runner: (kind) => (kind === 'local' ? f.localRunner : f.githubRunner),
    ai: () => f.ai,
    fetch: fakeFetch,
    now: () => f.now ?? new Date(),
  };
}
