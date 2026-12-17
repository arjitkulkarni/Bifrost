import {
  CircleDot,
  Flag,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  Play,
  Scale,
  UserRoundCheck,
  type LucideIcon,
} from 'lucide-react';
import type { Decision, TimelineEventDTO } from '@bifrost/shared';
import { DECISION_LOOK } from '@/components/ui';
import type { PullRequestReport } from '@/data/types';
import { cn } from '@/lib/cn';
import { formatDate, formatDateTime, formatDuration } from '@/lib/format';

const ICON: Record<string, LucideIcon> = {
  opened: GitPullRequest,
  commit: GitCommitHorizontal,
  validation_started: Play,
  validation_finished: CircleDot,
  decision: Scale,
  approval: UserRoundCheck,
  merged: GitMerge,
  closed: GitPullRequestClosed,
  outcome: Flag,
};

const TONE: Record<string, string> = {
  success: 'border-success-strong text-success-fg',
  danger: 'border-danger text-danger-fg',
  warning: 'border-warning text-warning-fg',
  neutral: 'border-(--ui-control-line) text-ink-muted',
};

const clock = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', hour12: false });

/** The timeline writes decisions as their enum value; people read the words. */
function readable(event: TimelineEventDTO): { title: string; tone: string } {
  const decision = event.type === 'decision' ? event.title.replace(/^Decision: /, '') : null;
  const look = decision ? DECISION_LOOK[decision as Decision] : undefined;
  return look
    ? { title: `Decision: ${look.label.toLowerCase()}`, tone: TONE[look.tone]! }
    : { title: event.title, tone: 'border-line text-ink-muted' };
}

/** Everything that happened to the pull request, newest first. */
export function TimelineTab({ report }: { report: PullRequestReport }) {
  const events = [...report.timeline].reverse();
  const opened = report.timeline[0]?.at;
  let day = '';
  return (
    <ol className="max-w-3xl">
      {events.map((event, i) => {
        const { title, tone } = readable(event);
        const Icon = ICON[event.type] ?? CircleDot;
        const date = formatDate(event.at);
        const newDay = date !== day;
        day = date;
        const since = opened ? Date.parse(event.at) - Date.parse(opened) : 0;
        return (
          <li
            key={`${event.at}${event.type}${i}`}
            className="grid grid-cols-[3.25rem_2rem_minmax(0,1fr)] gap-x-3 sm:grid-cols-[6.5rem_2rem_minmax(0,1fr)] sm:gap-x-4"
          >
            <time
              dateTime={event.at}
              title={formatDateTime(event.at)}
              className="nums pt-1.5 text-right text-[0.8125rem] leading-5 text-ink-muted"
            >
              {newDay && <span className="block font-medium text-ink-3 sm:inline">{date} </span>}
              {clock.format(new Date(event.at))}
            </time>
            <div className="relative flex justify-center">
              {i < events.length - 1 && (
                <span aria-hidden className="absolute top-8 bottom-0 w-px bg-line" />
              )}
              <span
                className={cn(
                  'relative grid size-8 place-items-center rounded-full border bg-surface [&_svg]:size-4',
                  tone,
                )}
              >
                <Icon aria-hidden />
              </span>
            </div>
            <div className="pt-1 pb-7">
              <p className="leading-6 text-ink-3">
                <span className="font-medium text-ink">{title}</span>
                {event.actor && ` by ${event.actor}`}
              </p>
              {event.detail && (
                <p className="mt-0.5 max-w-[60ch] text-sm break-words text-ink-4">{event.detail}</p>
              )}
              {event.type === 'decision' && since > 0 && (
                <p className="nums mt-0.5 text-[0.8125rem] text-ink-muted">
                  {formatDuration(since)} after the pull request was opened
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
