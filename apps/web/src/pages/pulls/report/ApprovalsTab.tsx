import { useEffect, useRef, useState } from 'react';
import {
  Check,
  MessageSquareWarning,
  OctagonX,
  RefreshCw,
  ShieldAlert,
  UserRoundCheck,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { ApprovalAction, ApprovalDTO } from '@bifrost/shared';
import { useHasRole } from '@/components/domain/permissions';
import { Badge, DECISION_LOOK, EmptyState, IconButton, Panel } from '@/components/ui';
import type { PullRequestReport } from '@/data/types';
import { cn } from '@/lib/cn';
import { pluralize, shortSha } from '@/lib/format';
import { lapsedOverride } from './advice';
import { ApprovalForm } from './ApprovalForm';
import { When } from './links';
import { standingReviews } from './reviewOptions';
import { decisionOf, isReady } from './verdict';

/** Who agreed to release this commit, who did not, and the form to add to it. */
export function ApprovalsTab({ report }: { report: PullRequestReport }) {
  const { approvals, pullRequest } = report;
  const mayReview = useHasRole('reviewer');
  const [overtaken, setOvertaken] = useState<string | null>(null);
  const standing = standingReviews(report);
  const lapsed = lapsedOverride(report);
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="min-w-0 space-y-5">
        <ApprovalState report={report} />
        {overtaken && <Overtaken why={overtaken} onDismiss={() => setOvertaken(null)} />}
        {pullRequest.githubState === 'open' && mayReview && (
          <ApprovalForm report={report} onOvertaken={setOvertaken} />
        )}
      </div>
      <Panel title="Reviews" padded={false}>
        {approvals.length === 0 ? (
          <EmptyState
            icon={<UserRoundCheck aria-hidden />}
            title={
              pullRequest.githubState === 'open'
                ? 'Nobody has reviewed this yet'
                : 'Nobody reviewed this'
            }
            description="Reviews are kept here with the commit they were given for."
          />
        ) : (
          <ol className="divide-y divide-line">
            {approvals.map((a) => (
              <Review
                key={a.id}
                approval={a}
                headSha={pullRequest.headSha}
                status={
                  a.stale
                    ? 'stale'
                    : !standing.includes(a)
                      ? 'replaced'
                      : a === lapsed
                        ? 'lapsed'
                        : 'counts'
                }
              />
            ))}
          </ol>
        )}
      </Panel>
    </div>
  );
}

/** Somebody was faster. It stays until it is dismissed, because the form above it has changed. */
function Overtaken({ why, onDismiss }: { why: string; onDismiss: () => void }) {
  const notice = useRef<HTMLDivElement>(null);
  // The form can be gone with the state that allowed it, and the focus with it.
  useEffect(() => {
    if (document.activeElement === document.body) notice.current?.focus();
  }, [why]);
  return (
    <div
      ref={notice}
      tabIndex={-1}
      role="alert"
      className="flex items-start gap-2.5 rounded-lg bg-warning-tint py-3 pr-2 pl-4 text-sm text-ink-2 outline-none"
    >
      <RefreshCw aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-fg" />
      <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="font-semibold">Your review was not recorded.</span> {why} This page shows
        the state as it is now.
      </p>
      <IconButton label="Dismiss" size="sm" className="-mt-1.5" onClick={onDismiss}>
        <X aria-hidden />
      </IconButton>
    </div>
  );
}

function ApprovalState({ report }: { report: PullRequestReport }) {
  const { approvalState: state, pullRequest, approvals } = report;
  const decision = decisionOf(report);
  const ready = isReady(decision);
  const isOpen = pullRequest.githubState === 'open';
  const title = state.approvedForRelease
    ? ready
      ? 'Approved for release'
      : 'Released by override'
    : !isOpen
      ? 'Not approved for release'
      : state.blockedBy
        ? `Held back by ${state.blockedBy.user.name}`
        : !ready && !report.progress
          ? 'Only an override can release this commit'
          : `${state.validApprovals} of ${pluralize(state.required, 'approval')} recorded`;
  const hasStale = approvals.some((a) => a.stale);
  return (
    <div>
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mt-1 max-w-[60ch] text-ink-4">
        {isOpen ? (
          <>
            {/* Written by the API for this person: their role, the decision, the run, their review. */}
            {!state.approvedForRelease && state.reason && `${state.reason} `}
            Reviews belong to one commit, so a new commit asks for new ones.
          </>
        ) : (
          `The pull request is ${pullRequest.githubState}, and its reviews stay as they were then.`
        )}
        {hasStale && ' The ones that are struck out were given for an earlier commit.'}
      </p>
    </div>
  );
}

const ACTION: Record<ApprovalAction, { word: string; icon: LucideIcon; tone: string }> = {
  approve: { word: 'approved', icon: Check, tone: 'bg-success-tint text-success-fg' },
  request_changes: {
    word: 'asked for changes',
    icon: MessageSquareWarning,
    tone: 'bg-warning-tint text-warning-fg',
  },
  block: { word: 'blocked the release', icon: OctagonX, tone: 'bg-danger-tint text-danger-fg' },
  override_approve: {
    word: 'overrode the decision and approved',
    icon: ShieldAlert,
    tone: 'bg-orange-tint text-orange-fg',
  },
};

type Status = 'counts' | 'stale' | 'replaced' | 'lapsed';

const WHY_NOT: Record<Exclude<Status, 'counts'>, (headSha: string) => string> = {
  stale: (headSha) =>
    `The branch is now at ${shortSha(headSha)}, which this review does not speak about.`,
  replaced: () => 'The same person gave another review for this commit later.',
  lapsed: () => 'The checks found something afterwards that this override does not cover.',
};

function Review({
  approval: a,
  headSha,
  status,
}: {
  approval: ApprovalDTO;
  headSha: string;
  status: Status;
}) {
  const { word, icon: Icon, tone } = ACTION[a.action];
  const counts = status === 'counts';
  return (
    <li className={cn('flex gap-3 px-4 py-4 sm:px-5', !counts && 'hatch')}>
      <span
        aria-hidden
        className={cn(
          'grid size-8 shrink-0 place-items-center rounded-full [&_svg]:size-4',
          counts ? tone : 'bg-surface-3 text-ink-muted',
        )}
      >
        <Icon />
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <p className={cn('text-ink-3', status === 'stale' && 'line-through decoration-ink-muted')}>
          <span className="font-semibold text-ink">{a.user.name}</span> {word}
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-ink-muted">
          <span>{a.role}</span>
          <When at={a.createdAt} />
          <span>
            commit <span className="font-mono">{shortSha(a.headSha)}</span>
          </span>
          {a.decisionAtTime && (
            <span>decision then: {DECISION_LOOK[a.decisionAtTime].label.toLowerCase()}</span>
          )}
        </p>
        {a.comment && (
          <p className="mt-2 max-w-[60ch] [overflow-wrap:anywhere] whitespace-pre-line text-ink-3">
            {a.comment}
          </p>
        )}
        {!counts && (
          <p className="mt-2 text-[0.8125rem] leading-5 text-ink-4">
            <Badge dashed className="mr-2 bg-surface">
              No longer counts
            </Badge>
            {WHY_NOT[status](headSha)}
          </p>
        )}
      </div>
    </li>
  );
}
