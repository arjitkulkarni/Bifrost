import { ArrowDown } from 'lucide-react';
import { Link } from 'react-router';
import { DecisionBadge, EmptyState, Panel } from '@/components/ui';
import { cn } from '@/lib/cn';
import { pluralize } from '@/lib/format';
import { repoName } from '../graph/parts';
import type { PullPreview } from './openPulls';

/** "2 of 4 open pull requests would change decision", in one place so that bar and panel agree. */
export function previewSentence(previews: readonly PullPreview[]): string {
  const changing = previews.filter((p) => p.changes).length;
  if (previews.length === 0) return 'No open pull request to assess.';
  if (changing === 0) {
    const moved = previews.filter((p) => p.before.score !== p.after.score).length;
    return moved === 0
      ? 'No open pull request changes decision or score.'
      : `${pluralize(moved, 'score changes', 'scores change')}, but no decision does.`;
  }
  return `${changing} of ${previews.length} open pull ${
    previews.length === 1 ? 'request' : 'requests'
  } would change decision.`;
}

interface PolicyPreviewProps {
  previews: readonly PullPreview[];
  dirty: boolean;
}

/** The open pull requests, assessed again under the draft on every change. */
export function PolicyPreview({ previews, dirty }: PolicyPreviewProps) {
  return (
    <Panel
      id="policy-preview"
      title={`Open pull requests under this ${dirty ? 'draft' : 'policy'}`}
      description={dirty ? undefined : 'Change something to see which decisions would move.'}
      padded={false}
    >
      <p
        role="status"
        className={cn(
          'border-b border-line px-4 py-3 text-sm font-medium text-ink sm:px-5',
          !dirty && 'sr-only',
        )}
      >
        {dirty ? previewSentence(previews) : ''}
      </p>
      {previews.length === 0 ? (
        <EmptyState
          className="py-8"
          title="No open pull requests"
          description="The policy applies to the next pull request of this project."
        />
      ) : (
        <ul className="divide-y divide-line">
          {previews.map(({ pull, before, after, changes }) => (
            <li
              key={pull.pullRequestId}
              className={cn(
                'px-4 py-3 transition-colors duration-200 sm:px-5',
                changes && 'bg-accent-dim',
              )}
            >
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <Link
                    to={`/app/pull-requests/${pull.pullRequestId}`}
                    className="line-clamp-2 text-sm font-medium text-ink-2 underline-offset-4 hover:text-ink hover:underline"
                  >
                    {pull.title}
                  </Link>
                  <p className="nums mt-0.5 text-[0.8125rem] text-ink-muted">
                    {repoName(pull.repoFullName)} #{pull.number}
                    {pull.running && ', run in progress'}
                  </p>
                </div>
                <ScoreChange from={before.score} to={after.score} />
              </div>
              <div className="mt-2 flex flex-col items-start gap-1">
                <DecisionBadge decision={before.decision} className={cn(changes && 'opacity-70')} />
                {changes && (
                  <>
                    <ArrowDown aria-hidden className="ml-2 size-3.5 text-ink-muted" />
                    <span className="sr-only">would become</span>
                    <DecisionBadge decision={after.decision} className="animate-pop-in" />
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function ScoreChange({ from, to }: { from: number; to: number }) {
  return (
    <p className="nums shrink-0 text-right text-sm">
      <span className="sr-only">Score </span>
      {from !== to && (
        <>
          <s className="text-ink-muted no-underline">{from}</s>
          <span className="text-ink-muted"> to </span>
        </>
      )}
      <span className="text-base font-semibold text-ink">{to}</span>
    </p>
  );
}
