import { ProgressBar } from '@/components/ui';
import type { PullRequestReport, RunProgress } from '@/data/types';
import { cn } from '@/lib/cn';
import { pluralize } from '@/lib/format';
import type { Advice } from './advice';
import { Cited, When } from './links';
import { useAdvice } from './ReportActions';
import { nextStep, tally } from './verdict';

const WORK: Record<RunProgress['stage'], string> = {
  waiting: 'Waiting to start',
  reading: 'Reading the change',
  checking: 'Running the checks',
  deciding: 'Working out the decision',
};

/** The next step in words. The overview says it with the same sentences. */
export function StepText({ report }: { report: PullRequestReport }) {
  const advice = useAdvice(report);
  const step = nextStep(report);
  // A run needs nothing from anybody, unless nothing has picked it up.
  if (step.kind === 'running' && !advice.title)
    return <Progress report={report} progress={step.progress} />;
  return <AdviceText advice={advice} />;
}

function Progress({ report, progress }: { report: PullRequestReport; progress: RunProgress }) {
  const { stage } = progress;
  const { done, planned } = tally(report);
  const counting = stage === 'checking' && planned !== null;
  return (
    <>
      <p className="nums font-semibold text-ink">
        {counting
          ? `${done} of ${pluralize(planned, 'check')} ${planned === 1 ? 'has' : 'have'} a result`
          : WORK[stage]}
      </p>
      <ProgressBar
        className="mt-2 max-w-md"
        label="Checks with a result"
        value={counting ? done : null}
        max={planned ?? undefined}
      />
    </>
  );
}

function AdviceText({ advice: { title, quote, by, text } }: { advice: Advice }) {
  return (
    <>
      <p className="font-semibold text-ink">{title}</p>
      {quote && (
        <blockquote className="mt-1.5 max-w-[76ch] border-l-2 border-line-strong pl-3 [overflow-wrap:anywhere] whitespace-pre-line text-ink-3">
          {quote}
        </blockquote>
      )}
      <p
        className={cn('max-w-[76ch] [overflow-wrap:anywhere] text-ink-4', quote ? 'mt-2' : 'mt-1')}
      >
        {by && (
          <>
            By {by.people}, <When at={by.at} />.{' '}
          </>
        )}
        {/* A branch name in backticks becomes code. There is no evidence to cite here. */}
        <Cited evidence={[]}>{text.join(' ')}</Cited>
      </p>
    </>
  );
}
