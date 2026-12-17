import { z } from 'zod';
import { badRequest } from '../../lib/errors';

/**
 * The parts of GitHub's payloads that are used. Everything else is dropped here, so a new field can
 * neither break nor influence anything.
 */

const id = z.number().int().positive();
const commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, 'expected a full commit id');
const time = z.iso.datetime({ offset: true }).transform((text) => new Date(text));
const name = z.string().min(1).max(500);
const account = z.object({ login: z.string().max(200) }).nullish();
/** These become links that other people click. */
const webAddress = z
  .string()
  .max(2_000)
  .regex(/^https?:\/\//i);

const repository = z.object({ id, full_name: name, default_branch: name.optional() });
export type PayloadRepository = z.output<typeof repository>;

/** What all events have in common. Webhooks of an organisation also report what has no repository. */
export const anyEvent = z.object({
  action: z.string().max(100).nullish(),
  repository: repository.nullish(),
});

export const pullRequestEvent = z.object({
  action: z.string(),
  number: id,
  repository,
  pull_request: z.object({
    state: z.enum(['open', 'closed']),
    title: z.string(),
    body: z.string().nullish(),
    html_url: webAddress,
    /** Null when the account was deleted. */
    user: account,
    created_at: time,
    updated_at: time,
    closed_at: time.nullish(),
    merged_at: time.nullish(),
    merged: z.boolean().nullish(),
    merge_commit_sha: commit.nullish(),
    base: z.object({ ref: name, sha: commit }),
    /** The repository is null when the fork was deleted. */
    head: z.object({ ref: name, sha: commit, repo: z.object({ id }).nullish() }),
  }),
  /** For `edited`: the fields that changed. `base` when the target branch is another one now. */
  changes: z.object({ base: z.unknown() }).partial().nullish(),
});
export type PullRequestEvent = z.output<typeof pullRequestEvent>;

export const pushEvent = z.object({
  ref: name,
  deleted: z.boolean().nullish(),
  repository: repository.required(),
});
export type PushEvent = z.output<typeof pushEvent>;

export const workflowRunEvent = z.object({
  action: z.string(),
  repository: repository.required(),
  workflow_run: z.object({
    id,
    /** Such as `.github/workflows/build.yml`. */
    path: name,
    /** What started the workflow. */
    event: name,
    head_branch: name.nullish(),
    display_title: z.string().nullish(),
    conclusion: z.string().max(50).nullish(),
    html_url: webAddress,
  }),
});
export type WorkflowRunEvent = z.output<typeof workflowRunEvent>;

export const deploymentStatusEvent = z.object({
  repository,
  deployment: z.object({
    id,
    sha: commit,
    environment: name,
    creator: account,
  }),
  deployment_status: z.object({
    state: z.string().max(50),
    /** Where the result can be opened. `target_url` is the page with the log. */
    environment_url: z.string().max(2_000).nullish(),
  }),
});
export type DeploymentStatusEvent = z.output<typeof deploymentStatusEvent>;

export const isForm = (contentType: string | undefined): boolean =>
  /^application\/x-www-form-urlencoded\b/i.test(contentType ?? '');

/** GitHub sends JSON, or a form with the JSON in it, which is the default for webhooks made by hand. */
export function parsePayload(body: Buffer, contentType: string | undefined): unknown {
  const text = body.toString('utf8');
  const json = isForm(contentType) ? new URLSearchParams(text).get('payload') : text;
  try {
    return JSON.parse(json ?? '');
  } catch {
    throw badRequest('The body is not JSON. Choose the content type application/json on GitHub.');
  }
}
