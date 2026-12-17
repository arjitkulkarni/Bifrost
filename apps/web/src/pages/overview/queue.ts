import type { PullRequestReport, RunProgress } from '@/data/types';
import { pluralize, shortSha } from '@/lib/format';
import { reportPath } from '../pulls/report/links';
import { asSentence, mainReason, needsReviewer, nextStep, tally } from '../pulls/report/verdict';

/** Splits the open pull requests by who has to act, and says in one line why each one is stuck. */

export interface QueueSplit {
  /** A review, a fix or missing evidence would move these. A run in progress stays in view. */
  mine: PullRequestReport[];
  /** The author has to answer a review, or the change only has to be merged. */
  others: PullRequestReport[];
}

export function splitQueue(reports: readonly PullRequestReport[]): QueueSplit {
  const mine: PullRequestReport[] = [];
  const others: PullRequestReport[] = [];
  for (const report of reports)
    (needsReviewer(report) || nextStep(report).kind === 'running' ? mine : others).push(report);
  return { mine, others };
}

/**
 * Being analysed, and never decided before. Only the report can tell: a new commit takes the
 * decision off the list entry, but the report remembers the one before it.
 */
export const isFirstRun = ({ progress, risk, earlierDecision, pullRequest }: PullRequestReport) =>
  progress !== null && risk === null && !earlierDecision && pullRequest.decision === null;

const people = (names: string[]) => new Intl.ListFormat('en').format(names);

function whereItIs(report: PullRequestReport, { stage, stalled }: RunProgress): string {
  if (stalled) return 'Nothing has started on it for a minute';
  if (stage === 'waiting') return 'Waiting to start';
  if (stage === 'deciding') return 'The decision is being worked out';
  const { done, planned } = tally(report);
  return stage === 'reading' || planned === null
    ? 'The change is being read'
    : `${done} of ${pluralize(planned, 'check')} ${planned === 1 ? 'has' : 'have'} a result`;
}

export function stuckBecause(report: PullRequestReport): string {
  const step = nextStep(report);
  switch (step.kind) {
    case 'running':
      return whereItIs(report, step.progress);
    case 'approve':
      return step.stale
        ? `${step.stale.user.name} approved ${shortSha(step.stale.headSha)}, then the branch moved`
        : `${pluralize(step.stillNeeded, 'approval')} still needed`;
    case 'answer_review':
      return `${step.review.user.name} ${step.review.action === 'block' ? 'blocked it' : 'asked for changes'}. ${asSentence(step.review.comment)}`;
    case 'merge':
      return step.by.length > 0
        ? `Approved by ${people(step.by.map((a) => a.user.name))}. It can be merged.`
        : 'Needs no approval. It can be merged.';
    case 'finished':
      return 'Nothing left to do';
    default:
      return mainReason(report).headline;
  }
}

/** Where the main button of a waiting pull request leads, and what it says. */
export function doorway(
  report: PullRequestReport,
  mayReview: boolean,
): { label: string; to: string } {
  const path = reportPath(report.pullRequest.id);
  switch (nextStep(report).kind) {
    case 'running':
      return { label: 'Watch the checks', to: path };
    case 'approve':
      return mayReview
        ? { label: 'Review and approve', to: `${path}?tab=approvals` }
        : { label: 'Open the report', to: path };
    case 'apply_fix':
      return { label: 'Open the report and fix', to: path };
    default:
      return { label: 'Open the report', to: path };
  }
}

/** Running the checks again is what moves it on: they failed to run, or nothing picked them up. */
export function isWorthRunningAgain(report: PullRequestReport): boolean {
  const step = nextStep(report);
  if (step.kind === 'running') return step.progress.stalled;
  return step.kind === 'start' || step.kind === 'get_evidence';
}
