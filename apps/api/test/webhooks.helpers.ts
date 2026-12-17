import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AuditLog, PullRequest, Repository, WebhookDelivery } from '../src/db/models';
import type { PullRequestClosedInput } from '../src/modules/pipeline/service';
import {
  createProjectFixture,
  createRepositoryFixture,
  loginAs,
  testApp,
  type TestSession,
} from './helpers';

/**
 * Plays GitHub: the payloads have the fields, the nesting and the order of those that GitHub sends,
 * including the many that nobody here needs.
 */

export const ENDPOINT = '/api/v1/webhooks/github';
export const REPOSITORY = { id: 186853002, fullName: 'acme/customer-api' };
export const sha = (digit: string) => digit.repeat(40);

const person = (login: string, id: number, type = 'User') => ({
  login,
  id,
  node_id: 'MDQ6VXNlcjIxMDMxMDY3',
  avatar_url: `https://avatars1.githubusercontent.com/u/${id}?v=4`,
  gravatar_id: '',
  url: `https://api.github.com/users/${login}`,
  html_url: `https://github.com/${login}`,
  type,
  site_admin: false,
});

export interface RepositoryInput {
  id?: number;
  fullName?: string;
  defaultBranch?: string;
  fork?: boolean;
}

export function repositoryPayload(input: RepositoryInput = {}) {
  const { id, fullName, defaultBranch, fork } = {
    ...REPOSITORY,
    defaultBranch: 'main',
    fork: false,
    ...input,
  };
  const [owner = '', name = ''] = fullName.split('/');
  return {
    id,
    node_id: 'MDEwOlJlcG9zaXRvcnkxODY4NTMwMDI=',
    name,
    full_name: fullName,
    private: true,
    owner: person(owner, 21031067, 'Organization'),
    html_url: `https://github.com/${fullName}`,
    description: null,
    fork,
    url: `https://api.github.com/repos/${fullName}`,
    created_at: '2019-05-15T15:19:25Z',
    updated_at: '2026-01-02T08:00:00Z',
    pushed_at: '2026-01-02T08:00:00Z',
    clone_url: `https://github.com/${fullName}.git`,
    language: 'TypeScript',
    archived: false,
    visibility: 'private',
    default_branch: defaultBranch,
  };
}

const sender = person('mara', 5001);

export interface PullInput {
  number?: number;
  repository?: RepositoryInput;
  title?: string;
  body?: string | null;
  user?: string | null;
  /** Null: the fork was deleted. */
  headRepository?: RepositoryInput | null;
  headBranch?: string;
  headSha?: string;
  baseBranch?: string;
  baseSha?: string;
  openedAt?: string;
  /** When the event happened. */
  at?: string;
  state?: 'open' | 'closed';
  merged?: boolean;
  closedAt?: string;
  mergeSha?: string | null;
  changes?: Record<string, unknown>;
  draft?: boolean;
}

export const T = (minutes: number, seconds = 0) =>
  new Date(Date.UTC(2026, 0, 5, 9, minutes, seconds)).toISOString().replace('.000Z', 'Z');

export function pullRequestPayload(action: string, input: PullInput = {}) {
  const repository = repositoryPayload(input.repository);
  const number = input.number ?? 12;
  const at = input.at ?? T(0);
  const state = input.state ?? (action === 'closed' ? 'closed' : 'open');
  const closedAt = state === 'closed' ? (input.closedAt ?? at) : null;
  const merged = input.merged ?? false;
  const headSha = input.headSha ?? sha('a');
  const url = `https://github.com/${repository.full_name}/pull/${number}`;
  return {
    action,
    number,
    pull_request: {
      url: `https://api.github.com/repos/${repository.full_name}/pulls/${number}`,
      id: 279147437,
      node_id: 'MDExOlB1bGxSZXF1ZXN0Mjc5MTQ3NDM3',
      html_url: url,
      diff_url: `${url}.diff`,
      number,
      state,
      locked: false,
      title: input.title ?? 'Rename loyaltyPoints to points',
      user: input.user === null ? null : person(input.user ?? 'tobias', 5002),
      body: input.body === undefined ? 'The web app reads the new name.' : input.body,
      created_at: input.openedAt ?? T(0),
      updated_at: at,
      closed_at: closedAt,
      merged_at: merged ? closedAt : null,
      merge_commit_sha: input.mergeSha === undefined ? sha('e') : input.mergeSha,
      assignee: null,
      assignees: [],
      requested_reviewers: [],
      labels: [],
      milestone: null,
      draft: input.draft ?? false,
      head: {
        label: 'acme:topic',
        ref: input.headBranch ?? 'topic',
        sha: headSha,
        user: person('tobias', 5002),
        repo:
          input.headRepository === null
            ? null
            : repositoryPayload(input.headRepository ?? input.repository),
      },
      base: {
        label: 'acme:main',
        ref: input.baseBranch ?? 'main',
        sha: input.baseSha ?? sha('b'),
        user: person('acme', 21031067, 'Organization'),
        repo: repository,
      },
      author_association: 'MEMBER',
      merged,
      mergeable: null,
      merged_by: merged ? sender : null,
      comments: 0,
      commits: 1,
      additions: 3,
      deletions: 2,
      changed_files: 1,
    },
    ...(input.changes && { changes: input.changes }),
    ...(action === 'synchronize' && { before: sha('0'), after: headSha }),
    repository,
    organization: { login: 'acme', id: 21031067, url: 'https://api.github.com/orgs/acme' },
    sender,
  };
}

export interface Delivery {
  event: string;
  payload: unknown;
  secret?: string;
  hookId?: number;
  deliveryId?: string;
  path?: string;
  /** Sent instead of the payload. */
  raw?: string;
  form?: boolean;
  /** Undefined leaves a header out. */
  headers?: Record<string, string | undefined>;
}

/** Signs and sends one request the way GitHub does. */
export function deliver(delivery: Delivery) {
  const { event, payload, secret = 'secret-of-acme', hookId = 12345678 } = delivery;
  const json = delivery.raw ?? JSON.stringify(payload);
  const body = delivery.form ? new URLSearchParams({ payload: json }).toString() : json;
  const repository = (payload as { repository?: { id?: number } } | null)?.repository;
  const headers = {
    Accept: '*/*',
    'Content-Type': delivery.form ? 'application/x-www-form-urlencoded' : 'application/json',
    'User-Agent': 'GitHub-Hookshot/044aadd',
    'X-GitHub-Delivery': delivery.deliveryId ?? randomUUID(),
    'X-GitHub-Event': event,
    'X-GitHub-Hook-ID': String(hookId),
    'X-GitHub-Hook-Installation-Target-ID': String(repository?.id ?? 21031067),
    'X-GitHub-Hook-Installation-Target-Type': repository ? 'repository' : 'organization',
    'X-Hub-Signature': `sha1=${createHmac('sha1', secret).update(body).digest('hex')}`,
    'X-Hub-Signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    ...delivery.headers,
  };
  const call = request(testApp()).post(delivery.path ?? ENDPOINT);
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) call.set(name, value);
  }
  return call.send(body);
}

export interface Connected {
  session: TestSession;
  projectId: string;
  repositoryId: string;
  secret: string;
  hookId: number;
}

/** An organisation that has connected the repository, with a webhook and a secret of its own. */
export async function connect(
  input: {
    secret?: string | null;
    hookId?: number | null;
    githubRepoId?: number | null;
    fullName?: string;
    session?: TestSession;
  } = {},
): Promise<Connected> {
  const session = input.session ?? (await loginAs('owner'));
  const project = await createProjectFixture(session);
  const secret = input.secret === undefined ? 'secret-of-acme' : input.secret;
  const hookId = input.hookId === undefined ? 12345678 : input.hookId;
  const githubRepoId = input.githubRepoId === undefined ? REPOSITORY.id : input.githubRepoId;
  const repository = await createRepositoryFixture(session, project._id, {
    fullName: input.fullName ?? REPOSITORY.fullName,
    ...(secret !== null && { webhookSecret: secret }),
    ...(hookId !== null && { hookId }),
    ...(githubRepoId !== null && { githubRepoId }),
  });
  return {
    session,
    projectId: String(project._id),
    repositoryId: String(repository._id),
    secret: secret ?? '',
    hookId: hookId ?? 0,
  };
}

export const pullRequestOf = ({ repositoryId }: Connected, number = 12) =>
  PullRequest.findOne({ repositoryId, number }).lean();
export const webhookOf = async ({ repositoryId }: Connected) =>
  (await Repository.findById(repositoryId).lean())!.webhook;
export const deliveriesOf = ({ repositoryId }: Connected) =>
  WebhookDelivery.find({ repositoryId }).sort({ receivedAt: 1 }).lean();
export const pushesInAudit = ({ session }: Connected) =>
  AuditLog.find({
    organizationId: session.organizationId,
    action: 'pull_request.synchronized',
  })
    .sort({ seq: 1 })
    .lean();

/** What the pipeline does with the row when a pull request ends; everything else is its business. */
export async function closeRow(input: PullRequestClosedInput): Promise<void> {
  await PullRequest.updateOne(
    { _id: input.pullRequestId },
    {
      $set: {
        githubState: input.merged ? 'merged' : 'closed',
        closedAt: input.closedAt,
        mergedAt: input.merged ? input.closedAt : null,
        mergeSha: input.mergeSha,
      },
    },
  );
}

/** Plays a pipeline that has finished with the current commit. */
export const reported = (connected: Connected, state = 'reported') =>
  PullRequest.updateMany(
    { repositoryId: connected.repositoryId },
    { $set: { pipelineState: state } },
  );
