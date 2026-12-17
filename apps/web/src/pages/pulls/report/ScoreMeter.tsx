import type { RiskAssessmentDTO } from '@bifrost/shared';
import { RiskBandBadge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { formatScore } from '@/lib/format';

export interface ScoreLimits {
  warnAtScore: number;
  blockAtScore: number | null;
}

/** The limits of the policy as marks on a 0 to 100 track. */
export function LimitMarks({ limits }: { limits: ScoreLimits }) {
  const marks = [
    { at: limits.warnAtScore, name: 'Warn' },
    ...(limits.blockAtScore === null ? [] : [{ at: limits.blockAtScore, name: 'Block' }]),
  ];
  return (
    <div aria-hidden className="relative h-5 text-xs text-ink-muted">
      {marks.map(({ at, name }) => (
        <span
          key={name}
          className={cn('nums absolute top-0.5 whitespace-nowrap', at > 50 ? 'pr-1.5' : 'pl-1.5')}
          style={at > 50 ? { right: `${100 - at}%` } : { left: `${at}%` }}
        >
          {name} {at}
        </span>
      ))}
      {marks.map(({ at, name }) => (
        <span
          key={`${name}-line`}
          className="absolute -top-3 h-6 w-px bg-ink-muted"
          style={{ left: `${at}%` }}
        />
      ))}
    </div>
  );
}

export const BAND_FILL = {
  low: 'bg-success-strong',
  moderate: 'bg-warning',
  high: 'bg-orange',
  critical: 'bg-danger',
} as const;

/**
 * final:  the score of the decision.
 * so_far: checks are still reporting, and missing evidence counts as risk until it arrives.
 * last:   a rerun is in progress and this is what the last complete run came to.
 */
export type ScoreState = 'final' | 'so_far' | 'last';

const SCORE_WORDS: Record<ScoreState, string> = {
  final: 'risk, of 100',
  so_far: 'risk so far',
  last: 'risk in the last run',
};

export interface ScoreMeterProps {
  /** Null before the first decision. */
  risk: RiskAssessmentDTO | null;
  limits: ScoreLimits | null;
  state?: ScoreState;
}

export function ScoreMeter({ risk, limits, state = 'final' }: ScoreMeterProps) {
  const settled = state === 'final' && risk !== null;
  return (
    <div>
      <div className="flex items-end justify-between gap-3">
        <p className="nums text-[2rem] leading-9 font-semibold tracking-[-0.03em]">
          {risk && (
            <span className={settled ? undefined : 'text-ink-muted'}>
              {formatScore(risk.score)}
            </span>
          )}
          <span
            className={cn('text-sm font-normal tracking-normal text-ink-muted', risk && 'ml-1.5')}
          >
            {risk ? SCORE_WORDS[state] : 'No risk score yet'}
          </span>
        </p>
        {settled && <RiskBandBadge band={risk.band} className="mb-1" />}
      </div>
      <div className="relative mt-2.5 h-1.5 rounded-full bg-surface-3">
        {risk && (
          <div
            className={cn(
              'h-full min-w-1.5 rounded-full transition-[width,background-color] duration-500 ease-out-soft',
              settled ? BAND_FILL[risk.band] : 'bg-ink-muted',
            )}
            style={{ width: `${risk.score}%` }}
          />
        )}
      </div>
      {limits ? <LimitMarks limits={limits} /> : <div className="h-5" />}
    </div>
  );
}
