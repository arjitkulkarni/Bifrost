import { Hand } from 'lucide-react';
import { useProject } from '@/data/hooks';
import type { PullRequestReport, RunProgress } from '@/data/types';
import { DECISION_LOOK } from '@/components/ui';
import { pluralize } from '@/lib/format';
import { DecisionPlate } from './DecisionPlate';
import { EvidenceStrip } from './EvidenceStrip';
import { Lead } from './Lead';
import { EvidenceRef, JumpLink, toTab } from './links';
import { NextStepBar } from './NextStepBar';
import { ScoreMeter } from './ScoreMeter';
import { decisionOf, mainReason, mergeAnswer, tally } from './verdict';

const STAGE_WORD: Record<RunProgress['stage'], string> = {
  waiting: 'In the queue',
  reading: 'Reading',
  checking: 'Checking',
  deciding: 'Deciding',
};

/**
 * The top of a report: may this be merged, why, and what to do now. The next step comes before the
 * score and the checks in the document, so that it is on the first screen of a phone as well.
 */
export function DecisionPanel({ report }: { report: PullRequestReport }) {
  const { pullRequest, risk, progress, provisional } = report;
  const project = useProject(pullRequest.projectId);
  const reason = mainReason(report);
  const answer = mergeAnswer(report);
  const decision = decisionOf(report);
  const { done, planned } = tally(report);
  // Until the change has been read nobody knows how many checks there will be.
  const counted =
    progress?.stage === 'waiting' || progress?.stage === 'reading' || planned === null
      ? undefined
      : `${done} of ${planned} reported`;

  return (
    <section
      aria-label="Decision"
      className="grid overflow-hidden rounded-xl border border-line bg-surface sm:grid-cols-[auto_minmax(0,1fr)] xl:grid-cols-[auto_minmax(0,1fr)_19.5rem]"
    >
      <div className="px-4 pt-4 sm:py-6 sm:pr-0 sm:pl-6">
        <DecisionPlate
          decision={decision}
          deciding={progress !== null}
          note={answer}
          stage={progress ? STAGE_WORD[progress.stage] : undefined}
          progress={counted}
        />
      </div>
      <div
        key={progress?.stage ?? risk?.inputHash ?? 'none'}
        className="settle min-w-0 px-4 py-5 sm:px-6"
      >
        <Lead report={report} reason={reason} />
      </div>
      <div className="col-span-full border-y border-line xl:row-start-2">
        <NextStepBar report={report} />
      </div>
      <div className="col-span-full px-4 pt-5 sm:px-6 xl:col-span-1 xl:col-start-3 xl:row-start-1 xl:py-6 xl:pl-0">
        <ScoreMeter
          risk={risk}
          limits={project.data?.policy ?? null}
          state={!progress ? 'final' : provisional ? 'so_far' : 'last'}
        />
        {risk && <Coverage risk={risk} />}
      </div>
      <div className="col-span-full px-4 py-5 sm:px-6 xl:row-start-3">
        <EvidenceStrip report={report} />
        <ByHand report={report} />
      </div>
      <p className="sr-only" aria-live="polite">
        {progress
          ? `Validation in progress${counted ? `, ${counted}` : ''}.`
          : [
              ...(decision ? [`Decision: ${DECISION_LOOK[decision].label}`] : []),
              reason.headline,
              ...(answer ? [answer] : []),
            ].join('. ') + '.'}
      </p>
    </section>
  );
}

function Coverage({ risk }: { risk: NonNullable<PullRequestReport['risk']> }) {
  const { covered, total } = risk.impactCoverage;
  return (
    <p className="mt-2 text-sm text-ink-4">
      {total === 0
        ? 'No mapped component is affected. '
        : `${covered} of ${pluralize(total, 'affected component')} validated. `}
      <JumpLink to={toTab('risk')} jump="risk" className="inline-block">
        See the calculation
      </JumpLink>
    </p>
  );
}

/** A decision that rests on a typed-in result looks like any other, so it is said next to the checks. */
function ByHand({ report }: { report: PullRequestReport }) {
  const ids = report.overriddenEvidenceIds;
  if (ids.length === 0 || report.progress) return null;
  return (
    <div className="mt-3 flex gap-2.5 text-sm text-ink-3">
      <Hand aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-fg" />
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        {ids.map((id) => (
          <EvidenceRef key={id} id={id} evidence={report.evidence} />
        ))}
        {ids.length === 1 ? 'was set' : 'were set'} by hand, and the decision follows{' '}
        {ids.length === 1 ? 'it' : 'them'}. Run the checks again to bring the reported{' '}
        {ids.length === 1 ? 'result' : 'results'} back.
      </p>
    </div>
  );
}
