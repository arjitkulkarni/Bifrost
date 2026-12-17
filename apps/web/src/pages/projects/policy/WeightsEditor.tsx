import { useState } from 'react';
import { Lock, LockOpen } from 'lucide-react';
import type { RiskFactorKey, RiskPolicy } from '@bifrost/shared';
import { IconButton, Slider } from '@/components/ui';
import { FACTOR_NAMES, FACTOR_QUESTIONS, RISK_FACTOR_KEYS } from '@/data/policy';
import { cn } from '@/lib/cn';
import { rebalance, toPercents, toWeights } from './weights';

interface WeightsEditorProps {
  weights: RiskPolicy['weights'];
  onChange: (weights: RiskPolicy['weights']) => void;
  disabled: boolean;
}

/** Six weights that always share 100%. Raising one takes from the others unless they are locked. */
export function WeightsEditor({ weights, onChange, disabled }: WeightsEditorProps) {
  const percents = toPercents(weights);
  const [locked, setLocked] = useState<ReadonlySet<RiskFactorKey>>(new Set());
  const [active, setActive] = useState<RiskFactorKey | null>(null);

  const toggleLock = (key: RiskFactorKey) =>
    setLocked((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <div className="@container">
      <div
        role="img"
        aria-label={RISK_FACTOR_KEYS.map((k) => `${FACTOR_NAMES[k]} ${percents[k]}%`).join(', ')}
        className="flex h-9 gap-0.5 overflow-hidden rounded-md"
      >
        {RISK_FACTOR_KEYS.map((key) => (
          <div
            key={key}
            className={cn(
              'flex min-w-0 items-center justify-center gap-1 overflow-hidden text-xs font-medium transition-[flex-grow,background-color,color] duration-200 ease-out-soft',
              key === active ? 'bg-accent text-on-accent' : 'bg-surface-3 text-ink-3',
            )}
            style={{ flexGrow: percents[key], flexBasis: 0 }}
          >
            {percents[key] >= 5 && <span className="font-mono">{key}</span>}
            {percents[key] >= 10 && (
              <span
                className={cn('nums', percents[key] >= 15 ? '@max-md:hidden' : '@max-xl:hidden')}
              >
                {percents[key]}%
              </span>
            )}
          </div>
        ))}
      </div>
      <p className="mt-2 font-mono text-xs leading-5 text-ink-muted">
        R ={' '}
        {RISK_FACTOR_KEYS.map((key, i) => (
          <span key={key} className={cn(key === active && 'text-accent-fg')}>
            {i > 0 && ' + '}
            <span className="whitespace-nowrap">
              {(percents[key] / 100).toFixed(2)}&middot;{key}
            </span>
          </span>
        ))}
      </p>
      <ul className="mt-5 divide-y divide-line border-y border-line">
        {RISK_FACTOR_KEYS.map((key) => {
          const isLocked = locked.has(key);
          return (
            <li
              key={key}
              onPointerEnter={() => setActive(key)}
              onPointerLeave={() => setActive(null)}
              onFocus={() => setActive(key)}
              onBlur={() => setActive(null)}
              className="grid grid-cols-[1.25rem_minmax(0,1fr)_3rem_2rem] items-center gap-x-3 py-3 @xl:grid-cols-[1.25rem_minmax(0,1.1fr)_minmax(8rem,1fr)_3rem_2rem]"
            >
              <span aria-hidden className="font-mono text-sm text-ink-muted">
                {key}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium text-ink">{FACTOR_NAMES[key]}</span>
                <span className="block text-[0.8125rem] leading-5 text-ink-muted">
                  {FACTOR_QUESTIONS[key]}
                </span>
              </span>
              <span className="@max-xl:order-last @max-xl:col-span-full @max-xl:mt-1">
                <Slider
                  aria-label={`${FACTOR_NAMES[key]} weight`}
                  value={percents[key]}
                  formatValue={(v) => `${v}%`}
                  disabled={disabled || isLocked}
                  onValueChange={(value) =>
                    onChange(toWeights(rebalance(percents, key, value, locked)))
                  }
                />
              </span>
              <span className="nums text-right text-sm font-medium text-ink">{percents[key]}%</span>
              <IconButton
                label={
                  isLocked
                    ? `Unlock ${FACTOR_NAMES[key].toLowerCase()}`
                    : `Lock ${FACTOR_NAMES[key].toLowerCase()} at ${percents[key]}%`
                }
                size="sm"
                aria-pressed={isLocked}
                disabled={disabled}
                onClick={() => toggleLock(key)}
                className={cn(!isLocked && 'text-ink-muted')}
              >
                {isLocked ? <Lock aria-hidden /> : <LockOpen aria-hidden />}
              </IconButton>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-[0.8125rem] leading-5 text-ink-muted">
        The weights always add up to 100%. Raise one and the others give way in proportion to their
        size. Lock a weight to keep it where it is.
      </p>
    </div>
  );
}
