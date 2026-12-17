import { useMemo, useState } from 'react';
import { buttonClass } from '@/components/ui/buttonClass';
import { ForDevelopers } from '../ForDevelopers';
import { DecisionMark, type Mark } from '../icons';
import { MEANING } from '../plain';
import { Checks } from './Checks';
import { Lessons } from './Lessons';
import { LESSONS, START, assess, plainReasons, recorded, withWeight, type Setup } from './model';
import { Tower } from './Tower';
import { Weights } from './Weights';
import './playground.css';

/** The engine's own risk model with every input in reach. Nothing here is worked out beforehand. */
export default function Playground() {
  const [setup, setSetup] = useState<Setup>(START);
  const [found, setFound] = useState<ReadonlySet<string>>(new Set());
  const [showWords, setShowWords] = useState(false);
  const result = useMemo(() => assess(setup), [setup]);

  const apply = (next: Setup) => {
    setSetup(next);
    const reached = LESSONS.filter((l) => l.found(assess(next), next)).map((l) => l.id);
    if (reached.some((id) => !found.has(id))) setFound(new Set([...found, ...reached]));
  };
  const setOutcome = (id: string, mark: Mark) =>
    apply({ ...setup, outcomes: { ...setup.outcomes, [id]: mark } });

  return (
    <div>
      <Lessons found={found} onShow={(lesson) => apply(lesson.example)} />

      <div className="mt-10 grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,29rem)] lg:items-start">
        <div className="min-w-0 lg:sticky lg:top-20">
          <Tower result={result} outcomes={setup.outcomes} />
          <div aria-live="polite" className="border-t border-line pt-5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <DecisionMark decision={result.decision} size="lg" />
              <span className="nums text-sm text-ink-3">
                Risk <span className="text-base font-semibold text-ink">{result.score}</span> of 100
              </span>
            </div>
            <p className="mt-3 text-base font-medium text-ink">{MEANING[result.decision]}</p>
            <ul className="mt-1.5 min-h-[7rem] space-y-1 text-sm leading-6 text-ink-3">
              {plainReasons(result, setup.outcomes).map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </div>
          <ForDevelopers
            label="the reasons in the engine's own words"
            open={showWords}
            onToggle={setShowWords}
          >
            <ul className="space-y-1.5 text-sm leading-6 [overflow-wrap:anywhere] text-ink-3">
              {result.decisionReasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </ForDevelopers>
        </div>

        <div className="min-w-0">
          {/* On a phone the picture scrolls away, so the decision travels with the controls. */}
          <div
            aria-hidden
            className="sticky top-14 z-10 -mx-4 mb-4 flex items-center justify-between gap-4 border-y border-line bg-surface px-4 py-2 lg:hidden"
          >
            <DecisionMark decision={result.decision} />
            <span className="nums text-sm text-ink-3">Risk {result.score}</span>
          </div>
          <h3 className="text-base font-semibold">The checks</h3>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink-3">
            Start from:
            <button
              type="button"
              onClick={() => apply(recorded('renamed'))}
              className={buttonClass('secondary', 'sm')}
            >
              The first version
            </button>
            <button
              type="button"
              onClick={() => apply(recorded('both'))}
              className={buttonClass('secondary', 'sm')}
            >
              The fix
            </button>
          </div>
          <Checks outcomes={setup.outcomes} onChange={setOutcome} />
          <p className="mt-2 text-[0.8125rem] leading-5 text-ink-muted">
            Two more checks passed both times and always count as passed here.
          </p>

          <h3 className="mt-9 text-base font-semibold">How much each topic counts</h3>
          <p className="mt-1 text-sm leading-6 text-ink-3">
            The letters are the ones on the blocks. Every team can set this for itself. It changes
            the risk score, and it never opens a gate that a failed check has closed.
          </p>
          <Weights
            factors={result.factors}
            outcomes={setup.outcomes}
            onChange={(key, value) =>
              apply({ ...setup, weights: withWeight(setup.weights, key, value) })
            }
          />
        </div>
      </div>
    </div>
  );
}
