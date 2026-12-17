import { useEffect, useState } from 'react';
import { Link2, Link2Off } from 'lucide-react';
import { buttonClass } from '@/components/ui/buttonClass';
import { ENTRIES, firstBroken, resealAt, sealAll, type Sealed } from './chain';

/** Edit an entry and try to get away with it. Real SHA-256, run in the browser. */
export function HashChain() {
  const [chain, setChain] = useState<Sealed[]>([]);
  const [broken, setBroken] = useState(-1);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    let current = true;
    void sealAll(ENTRIES).then((sealed) => current && setChain(sealed));
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    void firstBroken(chain).then((index) => current && setBroken(index));
    return () => {
      current = false;
    };
  }, [chain]);

  const edit = (index: number, text: string) => {
    setTouched(true);
    setChain(chain.map((e, i) => (i === index ? { ...e, text } : e)));
  };
  const reset = () => {
    setTouched(false);
    void sealAll(ENTRIES).then(setChain);
  };
  const whole = broken === -1;

  return (
    <div className="rounded-lg border border-line bg-canvas p-4 sm:p-5">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <p aria-live="polite" className="text-sm text-ink-3">
          {!whole ? (
            <>
              <span className="font-medium text-danger-fg">Entry {broken + 1} does not fit.</span>{' '}
              Seal it again and see what happens to the one after it.
            </>
          ) : touched ? (
            <>
              <span className="font-medium text-ink">The chain fits again,</span> but every hash
              from the changed entry on is new. Anyone who kept the old last hash will notice.
            </>
          ) : (
            'Change the text of an entry, for example the score in the first one.'
          )}
        </p>
        <div className="flex gap-2">
          {!whole && (
            <button
              type="button"
              onClick={() => void resealAt(chain, broken).then(setChain)}
              className={buttonClass('secondary', 'sm')}
            >
              Seal entry {broken + 1} again
            </button>
          )}
          {touched && (
            <button type="button" onClick={reset} className={buttonClass('ghost', 'sm')}>
              Restore
            </button>
          )}
        </div>
      </div>
      <ol className="mt-3">
        {chain.map((entry, i) => {
          const bad = i === broken;
          const doubtful = !whole && i > broken;
          const Icon = bad ? Link2Off : Link2;
          return (
            <li
              key={entry.seq}
              className="grid items-center gap-x-5 gap-y-1.5 border-t border-line py-2.5 md:grid-cols-[1.25rem_minmax(0,1fr)_auto]"
            >
              <Icon
                aria-hidden
                className={`size-4 max-md:hidden ${bad ? 'text-danger-fg' : doubtful ? 'text-ink-muted' : 'text-success-fg'}`}
              />
              <label className="flex min-w-0 items-center gap-3 max-sm:flex-col max-sm:items-stretch max-sm:gap-1">
                <span className="w-40 shrink-0 font-mono text-xs text-ink-muted">
                  <span className="sr-only">Entry {entry.seq}: </span>
                  {entry.action}
                </span>
                <input
                  value={entry.text}
                  onChange={(e) => edit(i, e.target.value)}
                  spellCheck={false}
                  className={`h-8 w-full min-w-0 rounded-md border bg-surface px-2.5 text-base text-ink sm:text-sm ${
                    bad ? 'border-danger-fg' : 'border-(--ui-control-line)'
                  }`}
                />
              </label>
              <span className="nums flex items-center gap-3 font-mono text-xs text-ink-muted">
                <span>
                  after <span className="text-ink-3">{entry.prevHash.slice(0, 8)}</span>
                </span>
                <span>
                  seal <span className="text-ink-3">{entry.hash.slice(0, 8)}</span>
                </span>
                <span
                  className={`w-20 text-right font-sans text-[0.8125rem] font-medium ${
                    bad ? 'text-danger-fg' : doubtful ? 'text-ink-muted' : 'text-success-fg'
                  }`}
                >
                  {bad ? 'Broken' : doubtful ? 'Not checked' : 'Fits'}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
