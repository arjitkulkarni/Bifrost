import type { CSSProperties } from 'react';
import type { FactorScore, RiskFactorKey } from '@bifrost/shared';
import { PLAIN_FACTORS } from '../plain';
import { toneOf, type Outcomes } from './model';

/** More than that for one factor, and the others hardly count any more. */
const MOST = 60;

/** Factor by factor: score times weight gives the height of the block with the same letter. */
export function Weights({
  factors,
  outcomes,
  onChange,
}: {
  factors: FactorScore[];
  outcomes: Outcomes;
  onChange: (key: RiskFactorKey, weight: number) => void;
}) {
  return (
    <ul className="mt-3 border-t border-line">
      {factors.map((f) => {
        const percent = Math.round(f.weight * 100);
        return (
          <li key={f.key} className="pg-weight border-b border-line py-2">
            <span className="flex items-center gap-2 text-sm text-ink-2">
              <span aria-hidden className="pg-letter" data-tone={toneOf(f, outcomes)}>
                {f.key}
              </span>
              {PLAIN_FACTORS[f.key]}
            </span>
            <input
              type="range"
              aria-label={`How much “${PLAIN_FACTORS[f.key]}” counts`}
              aria-valuetext={`${percent}%`}
              max={MOST}
              value={Math.min(MOST, percent)}
              onChange={(e) => onChange(f.key, Number(e.target.value) / 100)}
              className="ui-range"
              style={{ '--fill': `${(Math.min(MOST, percent) / MOST) * 100}%` } as CSSProperties}
            />
            <span className="nums text-right text-[0.8125rem] whitespace-nowrap text-ink-muted">
              {f.score} × {percent}% ={' '}
              <span className="inline-block min-w-7 font-semibold text-ink">
                {Math.round(f.contribution * 10) / 10}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
