import type { ApprovalDTO, PullRequestSummaryDTO, RepositoryDTO, Role } from '@bifrost/shared';
import { hasRole, type Actor } from '@/data/actor';
import type { PullRequestReport } from '@/data/types';
import { pluralize, shortSha } from '@/lib/format';
import { decisionOf, inSentence, isReady, listOf, nextStep, type NextStep } from './verdict';

/**
 * The next step for the person who is looking: what has to happen, whether they can do it
 * themselves, and how. What may be approved comes from approvalState alone, so this can never
 * offer something that the API would refuse.
 */

/** Where the branch lives, which decides how a new commit and a merge get known here. */
export interface Home {
  kind: 'sample' | 'local' | 'github';
  /** Whether pushes and merges arrive by themselves. Null while that is not known. */
  reports: boolean | null;
  /** False once the repository was disconnected. Null while that is not known. */
  connected: boolean | null;
}

export function homeOf(
  pull: PullRequestSummaryDTO,
  live: boolean,
  repositories?: readonly RepositoryDTO[],
): Home {
  if (!live) return { kind: 'sample', reports: null, connected: true };
  const repository = repositories?.find((r) => r.id === pull.repositoryId);
  const kind = repository?.provider ?? (pull.htmlUrl ? 'github' : 'local');
  return {
    kind,
    reports: kind === 'local' ? false : repository ? repository.webhookStatus === 'active' : null,
    connected: repositories ? repository !== undefined : null,
  };
}

export type Act =
  | 'push_fix'
  | 'run'
  | 'review'
  | 'override'
  /** Say here that a local pull request was merged or closed. */
  | 'end'
  | 'open_github'
  | 'see_release'
  | 'connect'
  | 'see_system';

export interface Advice {
  title: string;
  /** What a reviewer wrote, shown as a quotation so that it is never taken for our own words. */
  quote: string | null;
  /** Who it rests on, and since when. */
  by: { people: string; at: string } | null;
  /** Sentences in reading order, with `code` in backticks. */
  text: string[];
  /** What this person can do about it, the main thing first. */
  actions: Act[];
  /** Set when nothing is on offer because it takes a higher role. */
  lacking: { what: string; minimum: Role } | null;
}

const advice = (title: string, text: string[], rest: Partial<Advice> = {}): Advice => ({
  title,
  text,
  quote: null,
  by: null,
  actions: [],
  lacking: null,
  ...rest,
});

export function adviseOn(report: PullRequestReport, home: Home, me: Actor): Advice {
  const step = nextStep(report);
  if (step.kind !== 'finished' && home.connected === false) return disconnected(report, me);
  switch (step.kind) {
    case 'running':
      return running(step, me);
    case 'start':
      return start(report, step, me);
    case 'finished':
      return finished(report, home);
    case 'answer_review':
      return answerReview(report, step, home, me);
    case 'apply_fix':
      return advice(
        `Prepared fix: ${lowerFirst(step.fix.title)}`,
        ['Pushing it moves the branch to a new commit and runs every check again.'],
        allowed(me, 'developer', 'Pushing a fix', ['push_fix']),
      );
    case 'get_evidence':
      return getEvidence(report, step, me);
    case 'rework':
      return rework(report, home, me);
    case 'approve':
      return approve(report, step, me);
    case 'merge':
      return merge(report, step, home, me);
  }
}

type Step<K extends NextStep['kind']> = Extract<NextStep, { kind: K }>;

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

const allowed = (
  me: Actor,
  minimum: Role,
  what: string,
  actions: Act[],
): Pick<Advice, 'actions' | 'lacking'> =>
  hasRole(me, minimum) ? { actions, lacking: null } : { actions: [], lacking: { what, minimum } };

const RUNNING = 'Running the checks';

function disconnected({ pullRequest }: PullRequestReport, me: Actor): Advice {
  return advice(
    `${pullRequest.repoFullName} is no longer connected`,
    ['This report stays as it is. To check a new commit, connect the repository again.'],
    allowed(me, 'admin', 'Connecting a repository', ['connect']),
  );
}

/** A run that is on its way needs nothing from anybody. */
function running({ progress }: Step<'running'>, me: Actor): Advice {
  if (!progress.stalled) return advice('', []);
  const mayStart = hasRole(me, 'developer');
  return advice(
    'Nothing has picked this commit up for a minute',
    [
      mayStart
        ? 'Run the checks again. If that does not start them, the background work of the server is not running.'
        : 'A developer can start the checks again.',
    ],
    {
      actions: [
        ...(mayStart ? (['run'] as const) : []),
        ...(hasRole(me, 'admin') ? (['see_system'] as const) : []),
      ],
    },
  );
}

function start({ pullRequest }: PullRequestReport, step: Step<'start'>, me: Actor): Advice {
  const actions = allowed(me, 'developer', RUNNING, ['run']);
  if (step.failure)
    return advice(
      'Run the checks again',
      ['When the reason is out of the way, the same commit can be analysed again.'],
      actions,
    );
  return pullRequest.decision
    ? advice(
        'Run the checks again',
        ['A new run brings the evidence back. Until then the decision cannot be overridden.'],
        actions,
      )
    : advice(
        'This commit has not been checked',
        ['Run the checks to get evidence and a decision.'],
        actions,
      );
}

/** How a change to the branch gets checked. */
function newCommit({ pullRequest, overriddenEvidenceIds }: PullRequestReport, home: Home) {
  const { headBranch, repoFullName } = pullRequest;
  if (home.kind === 'sample')
    return overriddenEvidenceIds.length > 0
      ? 'A result was set by hand. Run the checks again to bring the reported one back.'
      : 'The sample has no prepared fix for this one, and nobody can push to it.';
  if (home.kind === 'local')
    return `Commit the change to \`${headBranch}\` in ${repoFullName}, then run the checks again.`;
  if (home.reports === false)
    return `Push the change to \`${headBranch}\`, then run the checks again. No webhook reports pushes to ${repoFullName}.`;
  return home.reports
    ? `Push the change to \`${headBranch}\`. GitHub reports it and the checks start by themselves.`
    : `Push the change to \`${headBranch}\`.`;
}

/** Where nobody reports a new commit, there is something to press after it. */
function runAfterCommit(report: PullRequestReport, home: Home, me: Actor): Act[] {
  const needed =
    home.kind === 'sample' ? report.overriddenEvidenceIds.length > 0 : home.reports === false;
  return needed && hasRole(me, 'developer') ? ['run'] : [];
}

/** Somebody released this commit, and then the checks found something they had not seen. */
export function lapsedOverride(report: PullRequestReport): ApprovalDTO | null {
  if (isReady(decisionOf(report)) || report.approvalState.approvedForRelease) return null;
  const newest = new Set<string>();
  for (const approval of report.approvals) {
    if (approval.stale || newest.has(approval.user.id)) continue;
    newest.add(approval.user.id);
    if (approval.action === 'override_approve') return approval;
  }
  return null;
}

const lapsed = (report: PullRequestReport) => {
  const override = lapsedOverride(report);
  return override && !report.approvalState.blockedBy
    ? [`The override by ${override.user.name} does not cover what the checks say now.`]
    : [];
};

const overrideHint = (me: Actor) =>
  hasRole(me, 'admin')
    ? 'You can also release it as it is, with a comment.'
    : 'An admin can also release it as it is, with a comment.';

const overrideAct = (me: Actor): Act[] => (hasRole(me, 'admin') ? ['override'] : []);

function rework(report: PullRequestReport, home: Home, me: Actor): Advice {
  return advice(
    'The author has to change the code',
    [...lapsed(report), newCommit(report, home), overrideHint(me)],
    { actions: [...runAfterCommit(report, home, me), ...overrideAct(me)] },
  );
}

function getEvidence(
  report: PullRequestReport,
  { missing }: Step<'get_evidence'>,
  me: Actor,
): Advice {
  const names = [...new Set(missing.map((e) => inSentence(e.checkName)))];
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  const { actions, lacking } = allowed(me, 'developer', RUNNING, ['run']);
  return advice(
    names.length > 0 ? `Get a result for ${listOf(shown)}` : 'Get the missing results',
    [
      ...lapsed(report),
      names.length === 1
        ? 'The check is required, so the decision stays incomplete until it reports.'
        : 'These checks are required, so the decision stays incomplete until they report.',
      ...(hasRole(me, 'admin') ? [overrideHint(me)] : []),
    ],
    { actions: [...actions, ...overrideAct(me)], lacking },
  );
}

function answerReview(
  report: PullRequestReport,
  { review }: Step<'answer_review'>,
  home: Home,
  me: Actor,
): Advice {
  const mine = review.user.id === me.id;
  const did = review.action === 'block' ? 'blocked this commit' : 'asked for changes';
  return advice(
    `${mine ? 'You' : review.user.name} ${did}`,
    [
      ...(home.kind === 'sample' ? [] : [newCommit(report, home)]),
      mine
        ? 'A new commit clears your review. You can also replace it with another one.'
        : `A new commit clears this review, or ${review.user.name} replaces it with another one.`,
    ],
    {
      quote: review.comment.trim() || null,
      actions: [
        ...(home.kind === 'sample' ? [] : runAfterCommit(report, home, me)),
        ...(mine && hasRole(me, 'reviewer') ? (['review'] as const) : []),
      ],
    },
  );
}

function approve(
  report: PullRequestReport,
  { stale, stillNeeded }: Step<'approve'>,
  me: Actor,
): Advice {
  const { canApprove, reason, required } = report.approvalState;
  const iApproved = report.approvals.some((a) => !a.stale && a.user.id === me.id);
  const hasWarnings = decisionOf(report) === 'READY_WITH_WARNINGS';
  return advice(
    `${pluralize(stillNeeded, 'approval')} still needed`,
    [
      stale
        ? `${stale.user.name} approved \`${shortSha(stale.headSha)}\`. The branch has moved since, so that approval no longer counts.`
        : hasWarnings
          ? 'The checks left warnings. A person has to weigh them before this is released.'
          : 'The checks are done. A person has to agree before this is released.',
      ...(!canApprove && reason
        ? [reason, ...(iApproved ? ['Somebody else has to approve it as well.'] : [])]
        : stillNeeded > 1
          ? [`The policy asks for ${required}, each from another person.`]
          : ['Your approval is enough.']),
    ],
    { actions: canApprove ? ['review'] : [] },
  );
}

function merge(report: PullRequestReport, { by }: Step<'merge'>, home: Home, me: Actor): Advice {
  const { headBranch, baseBranch, repoFullName, htmlUrl } = report.pullRequest;
  const ready = isReady(decisionOf(report));
  const how =
    home.kind === 'sample'
      ? `It can be merged into \`${baseBranch}\` in the repository.`
      : home.kind === 'local'
        ? `Merge \`${headBranch}\` into \`${baseBranch}\` in ${repoFullName}, then mark it as merged here.`
        : home.reports === false
          ? `Merge it on GitHub, then run the checks again here. No webhook reports merges in ${repoFullName}, and the run notices it.`
          : 'Merge it on GitHub. The merge is reported here and creates the release.';
  return advice(
    by.length === 0
      ? 'Nothing more is needed before the merge'
      : ready
        ? 'Approved for release'
        : 'Released by override',
    [...(by.length === 0 ? ['The policy of this project asks for no approval.'] : []), how],
    {
      by:
        by.length > 0 ? { people: listOf(by.map((a) => a.user.name)), at: by[0]!.createdAt } : null,
      ...(home.kind === 'local'
        ? allowed(me, 'developer', 'Marking it as merged', ['end'])
        : {
            actions: [
              ...(htmlUrl ? (['open_github'] as const) : []),
              ...(home.kind === 'github' ? runAfterCommit(report, home, me) : []),
            ],
          }),
    },
  );
}

function finished(report: PullRequestReport, home: Home): Advice {
  const { pullRequest, approvalState, timeline } = report;
  const merged = pullRequest.githubState === 'merged';
  const end = timeline.findLast((event) => event.type === (merged ? 'merged' : 'closed'));
  const decision = decisionOf(report);
  const kept = `This report is kept as it was when the pull request was ${merged ? 'merged' : 'closed'}, with the policy that applied then.`;
  const against = !merged
    ? null
    : !decision
      ? 'It was merged before there was a decision.'
      : !approvalState.approvedForRelease
        ? `It was merged without the ${isReady(decision) ? 'approval the policy asks for' : 'override that this decision would have needed'}.`
        : null;
  return advice(
    merged ? 'Merged' : 'Closed without merging',
    [
      ...(against ? [against] : []),
      kept,
      ...(!merged && home.kind === 'local'
        ? [`Analysing \`${pullRequest.headBranch}\` again starts a new pull request.`]
        : []),
    ],
    {
      by: end?.actor ? { people: end.actor, at: end.at } : null,
      actions: merged ? ['see_release'] : pullRequest.htmlUrl ? ['open_github'] : [],
    },
  );
}
