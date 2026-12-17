import { useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { Link } from 'react-router';
import type { AuditLogDTO } from '@bifrost/shared';
import { sampleHref } from '@/app/workspaceChoice';
import { CopyButton, Field, Input } from '@/components/ui';
import { useIsLive } from '@/data/hooks';
import { formatNumber } from '@/lib/format';
import { shortHash } from './chain';

export interface ChainNotesProps {
  entries: readonly AuditLogDTO[];
  /** How many entries come before the loaded ones. */
  earlier: number;
}

/** How the log is kept from being changed, and what a hash chain does not protect against. */
export function ChainNotes({ entries, earlier }: ChainNotesProps) {
  const isLive = useIsLive();
  const head = entries.at(-1)!;
  return (
    <div className="mt-8 grid gap-x-10 gap-y-6 border-t border-line pt-5 text-sm text-ink-4 lg:grid-cols-2">
      <Note title="How changes are prevented">
        {isLive ? (
          <p>
            The API can add entries and read them. It has no request that edits or deletes one, its
            data model refuses both, and the database accepts every number once. So an entry can
            only be changed by somebody with direct access to the database, and a check notices
            that: text that was edited, an entry that was taken out, one that was exchanged.{' '}
            <Link
              to={sampleHref('/app/audit')}
              className="font-medium text-accent-fg underline-offset-4 hover:underline"
            >
              Change an entry in the sample workspace
            </Link>{' '}
            to see a chain break.
          </p>
        ) : (
          <p>
            These entries are made up, and your browser hashes them by the same rules as the API.
            Changing one is possible only here, to show what a check finds. In the workspace of an
            organisation the API has no request that edits or deletes an entry.
          </p>
        )}
      </Note>
      <Note title="What a check cannot notice">
        <p>
          Somebody who cuts off the newest entries, or rewrites an entry and every hash after it,
          leaves a chain that holds. A hash that you keep somewhere else shows both. The latest one,
          of entry {formatNumber(head.seq)}, is{' '}
          <span className="inline-flex items-center gap-0.5 align-middle">
            <code className="text-ink-2">{shortHash(head.hash)}</code>
            <CopyButton value={head.hash} what="latest hash" />
          </span>
        </p>
        <KeptHash entries={entries} earlier={earlier} />
      </Note>
    </div>
  );
}

const Note = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="min-w-0 max-w-[68ch]">
    <h2 className="mb-1 text-sm font-semibold">{title}</h2>
    {children}
  </section>
);

const HASH = /^[0-9a-f]{64}$/;

function KeptHash({ entries, earlier }: ChainNotesProps) {
  const [text, setText] = useState('');
  // Copied from this page or from a document, it can come with spaces between the groups.
  const hash = text.replace(/\s+/g, '').toLowerCase();
  const isWrong = /[^0-9a-f]/.test(hash) || hash.length > 64;
  const found = HASH.test(hash) ? entries.find((entry) => entry.hash === hash) : null;
  return (
    <Field
      className="mt-4"
      label="Look for a hash you kept"
      hint={
        hash && !isWrong && hash.length < 64
          ? `${hash.length} of 64 digits`
          : 'All 64 digits of a hash that was the latest one at the time.'
      }
      error={isWrong ? 'A hash has 64 digits from 0 to 9 and a to f.' : undefined}
    >
      <Input
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
        autoComplete="off"
        className="font-mono sm:text-[0.8125rem]"
      />
      <div role="status">
        {found && (
          <p className="mt-2 flex gap-2 text-ink-3">
            <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success-fg" />
            Entry {formatNumber(found.seq)} has this hash. If the chain holds, everything up to that
            entry is as it was when you kept it.
          </p>
        )}
        {found === undefined && (
          <p className="mt-2 flex gap-2 text-ink-3">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-fg" />
            {earlier > 0
              ? `None of the entries loaded here has this hash. The ${formatNumber(earlier)} before them may.`
              : 'No entry has this hash. It belongs to another organisation, or the log was rewritten or cut off since you kept it.'}
          </p>
        )}
      </div>
    </Field>
  );
}
