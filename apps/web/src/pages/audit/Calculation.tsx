import { useEffect, useState } from 'react';
import { CircleCheck, CircleX, Undo2 } from 'lucide-react';
import type { AuditLogDTO } from '@bifrost/shared';
import { Button, CopyButton, Field, Textarea } from '@/components/ui';
import { pluralize } from '@/lib/format';
import { hashOf, type EntryState } from './chain';
import { showValue } from './describe';
import { countDifferences, HashDigits } from './HashDigits';
import { fieldWords } from './labels';

export interface CalculationProps {
  entry: AuditLogDTO;
  /** Exactly the text that is hashed for the entry. */
  content: string;
  state: EntryState;
  /** The entry as it was before the tamper demonstration changed it, if it is this one. */
  original: AuditLogDTO | null;
}

/** The sum behind one hash, to follow and to play with. */
export function Calculation({ entry, state, original, content }: CalculationProps) {
  const [text, setText] = useState(content);
  const [asked, setAsked] = useState(false);
  const [hash, setHash] = useState<string | null>(null);
  const edited = text !== content;
  // Until someone checks, the page must not give away whether an entry still matches.
  const revealed = asked || edited || state === 'matches' || state === 'broken';

  useEffect(() => {
    if (!revealed) return;
    let current = true;
    void hashOf(entry.prevHash, text).then((next) => current && setHash(next));
    return () => {
      current = false;
    };
  }, [revealed, entry.prevHash, text]);

  return (
    <section aria-label="How the hash is calculated" className="min-w-0">
      <h3 className="text-sm font-semibold">
        Its hash covers the previous hash and everything the entry says
      </h3>

      <div className="mt-4 grid gap-5">
        <div>
          <p className="mb-1 text-sm font-medium text-ink-2">
            {entry.seq === 1
              ? 'Previous hash (the first entry starts from zeros)'
              : `Previous hash, from entry ${entry.seq - 1}`}
          </p>
          <HashDigits value={entry.prevHash} className="text-ink-4" />
        </div>

        <Field
          label="The text that is hashed"
          hint="Change one character and watch the result. This is a scratch copy, nothing is stored."
          aside={
            edited && (
              <button
                type="button"
                onClick={() => setText(content)}
                className="inline-flex items-center gap-1.5 font-medium text-accent-fg underline-offset-4 hover:underline"
              >
                <Undo2 aria-hidden className="size-3.5" />
                Undo my edit
              </button>
            )
          }
        >
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={6}
            spellCheck={false}
            className="max-h-80 field-sizing-content font-mono [overflow-wrap:anywhere] sm:text-[0.8125rem]"
          />
        </Field>

        <div>
          <div className="mb-1 flex items-center gap-1">
            <p className="text-sm font-medium text-ink-2">Hash in the log</p>
            <CopyButton value={entry.hash} what="recorded hash" />
          </div>
          <HashDigits value={entry.hash} className="text-ink-2" />
        </div>

        <div>
          <p className="mb-1 text-sm font-medium text-ink-2">Hash calculated now</p>
          {revealed && hash ? (
            <HashDigits value={hash} against={entry.hash} className="text-ink-2" />
          ) : (
            <Button size="sm" onClick={() => setAsked(true)}>
              Calculate the hash of entry {entry.seq}
            </Button>
          )}
          <div role="status" className="mt-2 min-h-12 text-sm">
            {revealed && hash && (
              <Verdict
                same={hash === entry.hash}
                differences={countDifferences(hash, entry.hash)}
                edited={edited}
                entry={entry}
                original={original}
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

interface VerdictProps {
  same: boolean;
  differences: number;
  edited: boolean;
  entry: AuditLogDTO;
  original: AuditLogDTO | null;
}

function Verdict({ same, differences, edited, entry, original }: VerdictProps) {
  if (same) {
    return (
      <p className="flex gap-2 text-ink-3">
        <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success-fg" />
        The two hashes are the same, so this entry says what it said when it was recorded.
      </p>
    );
  }
  if (edited) {
    return (
      <p className="flex gap-2 text-ink-3">
        <CircleX aria-hidden className="mt-0.5 size-4 shrink-0 text-danger-fg" />
        Your edit changed {pluralize(differences, 'digit')} out of 64. Small changes cannot hide.
      </p>
    );
  }
  const changed = original
    ? Object.keys(entry.metadata).filter(
        (key) => showValue(entry.metadata[key]) !== showValue(original.metadata[key]),
      )
    : [];
  return (
    <div className="flex gap-2 text-ink-3">
      <CircleX aria-hidden className="mt-0.5 size-4 shrink-0 text-danger-fg" />
      <div>
        <p>The hashes differ, so this entry was changed after it was recorded.</p>
        {changed.map((key) => (
          <p key={key} className="mt-1 text-ink-muted">
            The chain shows that it changed but not what it said. This demo kept the original:{' '}
            {fieldWords(key)}{' '}
            {original && key in original.metadata ? (
              <>
                was <code className="text-ink-2">{showValue(original.metadata[key])}</code>, and now
                reads <code className="text-danger-fg">{showValue(entry.metadata[key])}</code>.
              </>
            ) : (
              <>was not there.</>
            )}
          </p>
        ))}
      </div>
    </div>
  );
}
