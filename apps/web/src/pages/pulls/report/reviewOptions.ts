import type { ApprovalAction, ApprovalDTO } from '@bifrost/shared';
import type { ButtonProps } from '@/components/ui';
import { hasRole, type Actor } from '@/data/actor';
import type { PullRequestReport } from '@/data/types';
import { acceptedByOverride, decisionOf, isReady, listOf } from './verdict';

/** One kind of review that makes sense for this person and this decision. */
export interface ReviewOption {
  action: ApprovalAction;
  label: string;
  /** What recording it does. */
  effect: string;
  submit: string;
  done: string;
  variant: ButtonProps['variant'];
  /** Why it cannot be recorded right now, or null when it can. */
  barred: string | null;
}

/** What somebody last said about the commit on screen. Earlier words of theirs count no longer. */
export function standingReviews({ approvals }: PullRequestReport): ApprovalDTO[] {
  const people = new Set<string>();
  // Newest first, as the API sends them.
  return approvals.filter((a) => {
    if (a.stale || people.has(a.user.id)) return false;
    people.add(a.user.id);
    return true;
  });
}

/**
 * A review that cannot be recorded by this person at all is left out. One that only has to wait
 * stays, with the reason, because the person would look for it.
 */
export function reviewOptions(
  report: PullRequestReport,
  me: Actor,
  isLive: boolean,
): ReviewOption[] {
  const { approvalState: state, progress, risk } = report;
  if (!hasRole(me, 'reviewer')) return [];
  const decision = decisionOf(report);
  const holder = state.blockedBy && state.blockedBy.user.id !== me.id ? state.blockedBy : null;
  const wait = progress ? 'Wait until the checks have finished.' : null;

  const options: ReviewOption[] = [];
  if (isReady(decision) || (progress && !decision))
    options.push({
      action: 'approve',
      label: 'Approve',
      effect: holder
        ? `Counts towards the approvals, but ${holder.user.name} still holds this commit back.`
        : state.required - state.validApprovals <= 1
          ? 'Releases this commit. It is the last approval the policy asks for.'
          : `Counts as one of the ${state.required} approvals the policy asks for.`,
      submit: 'Record approval',
      done: 'Approval recorded',
      variant: 'primary',
      barred: wait ?? (state.canApprove ? null : state.reason),
    });
  options.push(
    {
      action: 'request_changes',
      label: 'Request changes',
      effect: 'Holds this commit back. The next commit clears it.',
      submit: 'Request changes',
      done: 'Changes requested',
      variant: 'primary',
      barred: wait,
    },
    {
      action: 'block',
      label: 'Block',
      effect: 'Stops this commit, whatever the checks say. The next commit clears it.',
      submit: 'Block this commit',
      done: 'Commit blocked',
      variant: 'danger',
      barred: wait,
    },
  );
  if (hasRole(me, 'admin') && !isReady(decision))
    options.push({
      action: 'override_approve',
      label: 'Override the decision',
      effect: holder
        ? `${holder.user.name} holds this commit back, and an override does not change that.`
        : overrideEffect(report, isLive),
      submit: 'Override and approve',
      done: 'Override recorded',
      variant: 'danger',
      barred:
        wait ??
        (state.approvedForRelease
          ? 'This commit is already released by an override.'
          : decision && !risk
            ? 'The evidence for this decision is no longer stored. Run the checks again first.'
            : null),
    });
  return options;
}

/** An override is not a blank cheque, so it says what is accepted with it. */
function overrideEffect(report: PullRequestReport, isLive: boolean): string {
  const decision = decisionOf(report);
  if (!decision)
    return 'Releases this commit before anything is known about it. Whatever the checks find later ends the override.';
  const ids = acceptedByOverride(report).map((e) => e.evidenceId);
  const releases = `Releases this ${decision === 'BLOCKED' ? 'blocked' : 'incomplete'} commit in your name${ids.length > 0 ? ` and accepts ${listOf(ids)}` : ''}.`;
  return isLive
    ? `${releases} If a later run finds anything else, the override ends.`
    : `${releases} The decision stays on record.`;
}
