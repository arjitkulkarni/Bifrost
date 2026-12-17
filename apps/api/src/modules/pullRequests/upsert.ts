import { AuditLog, PullRequest, type IPullRequest, type IRepository } from '../../db/models';
import { isDuplicateKeyError } from '../../lib/errors';

/**
 * The one way a pull request gets created or updated, used by the GitHub webhook and by manual
 * analysis.
 *
 * Events arrive late, twice and side by side. So every update names the state it was decided on,
 * and starts over when another request changed that state in between. Nothing here reads first and
 * then writes blindly.
 */

export interface UpsertPullRequestInput {
  repository: Pick<
    IRepository,
    '_id' | 'organizationId' | 'projectId' | 'repoKey' | 'fullName' | 'provider'
  >;
  number: number;
  title: string;
  body: string;
  author: string;
  htmlUrl: string | null;
  baseBranch: string;
  baseSha: string;
  headBranch: string;
  headSha: string;
  fromFork: boolean;
  openedAt: Date;
  /** When this state was current at its source. Older input never replaces newer state. */
  eventAt: Date;
}

export interface UpsertPullRequestResult {
  pullRequest: IPullRequest;
  created: boolean;
  /**
   * The commit differs from the stored one, so earlier results no longer apply. False for a new
   * row, which has no earlier results: look at `created` as well.
   */
  headChanged: boolean;
  /** The input was older than what is stored and nothing was written. */
  stale: boolean;
}

const MAX_ATTEMPTS = 50;
const MAX_TITLE = 500;
const MAX_BODY = 65_536;
const CUT_NOTE = '\n\n[The description is longer and was cut here.]';

const NO_RESULT: IPullRequest['latest'] = {
  headSha: null,
  analysisId: null,
  validationRunId: null,
  assessmentId: null,
  aiAnalysisId: null,
  decision: null,
  riskScore: null,
  riskBand: null,
  impactCoveragePercent: null,
  affectedComponents: 0,
  decidedAt: null,
};

/** For open pull requests; a closed one that arrives here was reopened. */
export async function upsertPullRequest(
  input: UpsertPullRequestInput,
): Promise<UpsertPullRequestResult> {
  const { organizationId, _id: repositoryId } = input.repository;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const stored = await PullRequest.findOne({
      organizationId,
      repositoryId,
      number: input.number,
    }).lean<IPullRequest>();
    if (!stored) {
      const pullRequest = await insertPullRequest(input);
      if (pullRequest) return { pullRequest, created: true, headChanged: false, stale: false };
      continue; // Someone else inserted it just now.
    }

    const unchanged = { pullRequest: stored, created: false, headChanged: false };
    if (await isOutdated(stored, input)) return { ...unchanged, stale: true };
    const next = stateFrom(input);
    if (isSame(stored, next)) return { ...unchanged, stale: false };

    const headChanged = stored.headSha !== next.headSha;
    const updated = await PullRequest.findOneAndUpdate(
      {
        _id: stored._id,
        organizationId,
        headSha: stored.headSha,
        githubState: stored.githubState,
        lastEventAt: stored.lastEventAt,
      },
      {
        $set: headChanged
          ? { ...next, latest: NO_RESULT, pipelineState: 'received', pipelineError: null }
          : next,
      },
      { returnDocument: 'after' },
    ).lean<IPullRequest>();
    if (updated) return { pullRequest: updated, created: false, headChanged, stale: false };
  }
  throw new Error(`Pull request #${input.number} kept changing while it was being stored`);
}

/** Null when the number is taken, which a guessed number of a local repository can be. */
export async function insertPullRequest(
  input: UpsertPullRequestInput,
): Promise<IPullRequest | null> {
  try {
    const created = await PullRequest.create({
      ...stateFrom(input),
      organizationId: input.repository.organizationId,
      projectId: input.repository.projectId,
      repositoryId: input.repository._id,
      number: input.number,
      openedAt: input.openedAt,
      pipelineState: 'received',
      latest: NO_RESULT,
    });
    return created.toObject();
  } catch (err) {
    if (isDuplicateKeyError(err)) return null;
    throw err;
  }
}

async function isOutdated(stored: IPullRequest, input: UpsertPullRequestInput): Promise<boolean> {
  // A merged pull request cannot be reopened, so whatever still calls it open was sent before.
  if (stored.githubState === 'merged') return true;
  const at = input.eventAt.getTime();
  if (stored.githubState === 'closed' && stored.closedAt && at <= stored.closedAt.getTime()) {
    return true;
  }
  const known = stored.lastEventAt.getTime();
  if (at !== known || stored.headSha === input.headSha) return at < known;
  // GitHub's times have a resolution of one second, so they cannot order two commits of the same
  // second. The audit log can: a commit it names already is the earlier one, delivered again.
  const seen = await AuditLog.exists({
    organizationId: stored.organizationId,
    'target.type': 'pull_request',
    'target.id': String(stored._id),
    'metadata.headSha': input.headSha,
  });
  return seen !== null;
}

type State = ReturnType<typeof stateFrom>;

/** Everything the source decides about an open pull request. */
function stateFrom(input: UpsertPullRequestInput) {
  return {
    repoKey: input.repository.repoKey,
    repoFullName: input.repository.fullName,
    title: cutTitle(input.title, input.number),
    body: cutBody(input.body),
    author: input.author.trim() || 'unknown',
    // Shown as a link to other people, so nothing but a web address may get in.
    htmlUrl: input.htmlUrl && /^https?:\/\//i.test(input.htmlUrl) ? input.htmlUrl : null,
    baseBranch: input.baseBranch,
    baseSha: input.baseSha,
    headBranch: input.headBranch,
    headSha: input.headSha,
    fromFork: input.fromFork,
    githubState: 'open' as const,
    closedAt: null,
    mergedAt: null,
    mergeSha: null,
    lastEventAt: input.eventAt,
  };
}

/** A repeated delivery must not make the pull request look as if it had just been updated. */
function isSame(stored: IPullRequest, next: State): boolean {
  return (Object.keys(next) as Array<keyof State>).every((key) => {
    const [a, b] = [stored[key], next[key]];
    return a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;
  });
}

// Update validators do not run on findOneAndUpdate, so the limits of the schema are applied here.
function cutTitle(title: string, number: number): string {
  const text = title.trim() || `Pull request #${number}`;
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1)}…` : text;
}

const cutBody = (body: string): string =>
  body.length > MAX_BODY ? body.slice(0, MAX_BODY - CUT_NOTE.length) + CUT_NOTE : body;
