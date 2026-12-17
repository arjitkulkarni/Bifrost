import { MarkIcon, type Mark } from '../icons';
import { PLAIN_CHECKS } from '../plain';
import type { Result } from '../recorded';
import { CHECKS, type Outcomes } from './model';

const WORDS: Record<Mark, string> = {
  passed: 'Passed',
  failed: 'Failed',
  warning: 'Warning',
  unknown: 'No result',
};
const RECORDED: Record<Mark, string> = {
  passed: 'passed',
  failed: 'failed',
  warning: 'raised a warning',
  unknown: 'had no result',
};
/** The stored data was only read about. It can raise a warning, and nothing in it can fail. */
const optionsOf = (r: Result): Mark[] => ['passed', r.required ? 'failed' : 'warning', 'unknown'];

/** The recorded results as switches. A changed one says so, because nothing ran to prove it. */
export function Checks({
  outcomes,
  onChange,
}: {
  outcomes: Outcomes;
  onChange: (id: string, mark: Mark) => void;
}) {
  return (
    <ul className="mt-2 border-t border-line">
      {CHECKS.map((r) => {
        const mark = outcomes[r.id]!;
        const { name, says } = PLAIN_CHECKS[r.id]!;
        return (
          <li key={r.id} className="border-b border-line py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <p className="flex items-center gap-2 text-sm font-medium text-ink">
                <MarkIcon mark={mark} />
                {name}
                {!r.required && <span className="font-normal text-ink-muted">optional</span>}
              </p>
              <fieldset className="pg-options" data-mark={mark}>
                <legend className="sr-only">Result of {name}</legend>
                {optionsOf(r).map((option) => (
                  <label key={option}>
                    <input
                      type="radio"
                      name={`outcome-${r.id}`}
                      checked={option === mark}
                      onChange={() => onChange(r.id, option)}
                    />
                    {WORDS[option]}
                  </label>
                ))}
              </fieldset>
            </div>
            <p className="mt-1 text-[0.8125rem] leading-5 [overflow-wrap:anywhere] text-ink-muted">
              {says[mark] ?? `You changed this. In the recording it ${RECORDED[r.renamed[0]]}.`}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
