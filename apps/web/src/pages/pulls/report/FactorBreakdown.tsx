import { useState } from 'react';
import type { EvidenceRecordDTO, FactorScore, RiskAssessmentDTO } from '@bifrost/shared';
import { Panel } from '@/components/ui';
import { FACTOR_QUESTIONS } from '@/data/policy';
import { cn } from '@/lib/cn';
import { Cited } from './links';
import { LimitMarks, type ScoreLimits } from './ScoreMeter';

const points = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ''));

export interface FactorBreakdownProps {
  risk: RiskAssessmentDTO;
  evidence: readonly EvidenceRecordDTO[];
  limits: ScoreLimits | null;
}

/**
 * The score as one bar built from its factors, and the same factors as a list. Pointing at either
 * marks the other, which is the quickest way to see what a score is made of.
 */
export function FactorBreakdown({ risk, evidence, limits }: FactorBreakdownProps) {
  const [active, setActive] = useState<string | null>(null);
  const contributing = risk.factors.filter((f) => f.contribution > 0);
  const dimmed = (f: FactorScore) => active !== null && active !== f.key;

  return (
    <Panel
      id="factors"
      title={`Score: ${risk.score} of 100`}
      description="Each factor is scored from 0 to 100 and multiplied by its weight in the policy."
      padded={false}
    >
      <div className="px-4 pt-5 pb-3 sm:px-5">
        <div className="relative">
          {/* The list below holds the same numbers, so the bar is a picture for sighted readers. */}
          <div aria-hidden className="flex h-9 w-full rounded-md bg-surface-3">
            {contributing.map((f) => (
              <div
                key={f.key}
                onPointerEnter={() => setActive(f.key)}
                onPointerLeave={() => setActive(null)}
                title={`${f.name}: ${points(f.contribution)} points`}
                className={cn(
                  'grid min-w-0 place-items-center border-r-2 border-surface bg-accent text-sm font-semibold text-on-accent first:rounded-l-md last:rounded-r last:border-r-0',
                  'transition-[width,opacity] duration-250 ease-out-soft',
                  dimmed(f) && 'opacity-35',
                )}
                style={{ width: `${f.contribution}%` }}
              >
                {f.contribution >= 2.5 && f.key}
              </div>
            ))}
          </div>
          <div className="pt-3">{limits ? <LimitMarks limits={limits} /> : null}</div>
        </div>
      </div>

      <ul className="divide-y divide-line border-t border-line">
        {risk.factors.map((f) => (
          <li
            key={f.key}
            onPointerEnter={() => setActive(f.key)}
            onPointerLeave={() => setActive(null)}
            className={cn(
              'grid gap-x-6 gap-y-2 px-4 py-4 transition-colors duration-150 sm:px-5 md:grid-cols-[minmax(0,17rem)_minmax(0,1fr)_11rem]',
              active === f.key && 'bg-surface-2',
            )}
          >
            <div className="flex gap-3">
              <span
                aria-hidden
                className={cn(
                  'grid size-7 shrink-0 place-items-center rounded text-sm font-semibold',
                  f.contribution > 0 ? 'bg-accent text-on-accent' : 'bg-surface-3 text-ink-muted',
                )}
              >
                {f.key}
              </span>
              <div className="min-w-0">
                <h3 className="text-sm leading-5 font-semibold">{f.name}</h3>
                <p className="mt-0.5 text-[0.8125rem] leading-5 text-ink-muted">
                  {FACTOR_QUESTIONS[f.key]}
                </p>
              </div>
            </div>
            <ul className="space-y-1 text-sm text-ink-4 max-md:pl-10">
              {f.rationale.map((text) => (
                <li key={text}>
                  <Cited evidence={evidence}>{text}</Cited>
                </li>
              ))}
            </ul>
            <p className="nums text-sm max-md:pl-10 md:text-right">
              {f.applicable ? (
                <>
                  <span className="text-ink-muted">
                    {f.score} × {points(f.weight)} ={' '}
                  </span>
                  <span className="font-semibold text-ink">{points(f.contribution)}</span>
                </>
              ) : (
                <span className="text-ink-muted">Does not apply</span>
              )}
            </p>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
