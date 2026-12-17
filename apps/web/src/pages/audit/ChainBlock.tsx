import { memo, type CSSProperties, type ReactNode } from 'react';
import type { AuditLogDTO } from '@bifrost/shared';
import { useIsLive } from '@/data/hooks';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { shortHash, type EntryState } from './chain';
import { describeEntry } from './describe';
import { ENTRY_LOOK } from './entryState';
import { actorName } from './labels';

const place = (seq: number, after: number) => ({ '--i': seq, '--after': after }) as CSSProperties;

/** A solid from three faces: the others can never be seen from where the camera stands. */
const Faces = ({ children }: { children?: ReactNode }) => (
  <>
    <div className="chain-face chain-top" />
    <div className="chain-face chain-side" />
    <div className="chain-face chain-front">{children}</div>
  </>
);

const LINK = { x: 4, y: 7, width: 50, height: 26, rx: 13 };

/** One flat link of the chain: a dark rim, the metal, and a line of light on it. */
const Ring = () => (
  <g className="chain-ring">
    <rect {...LINK} className="chain-rim" />
    <rect {...LINK} className="chain-metal" />
    <rect {...LINK} className="chain-light" />
  </g>
);

/** Hangs on the next block, so that it goes with that block when the chain breaks. */
const LinkIn = () => (
  <svg viewBox="0 0 58 40" className="chain-link chain-link-in">
    <Ring />
  </svg>
);

/** The link fixed to this block, and the one seen edge-on that joins it to the next. */
const LinkOut = () => (
  <svg viewBox="0 0 120 40" className="chain-link chain-link-out">
    <Ring />
    <g className="chain-joint">
      <rect x="39" y="15" width="48" height="10" rx="5" className="chain-bar" />
      <path d="M45 18h36" className="chain-light" />
    </g>
  </svg>
);

const Hashes = ({
  previous,
  hash,
  broken,
}: {
  previous: string;
  hash: string;
  broken?: boolean;
}) => (
  <dl className="mt-auto flex justify-between gap-2 border-t border-line pt-1.5 font-mono text-[0.6875rem] leading-4">
    <div>
      <dt className="font-sans text-ink-muted">previous</dt>
      <dd className="text-ink-3">{previous}</dd>
    </div>
    <div className="text-right">
      <dt className="font-sans text-ink-muted">hash</dt>
      <dd className={broken ? 'font-medium text-danger-fg' : 'text-ink-3'}>{hash}</dd>
    </div>
  </dl>
);

const EntryNumber = ({ seq, className }: { seq: number; className: string }) => (
  <span className={cn('nums font-mono text-xs font-medium', className)}>#{seq}</span>
);

export interface ChainBlockProps {
  entry: AuditLogDTO;
  state: EntryState;
  /** How many places after the break this entry comes; 0 when the chain holds here. */
  after: number;
  /** The hash to print: the recorded one, or what comes out now when that differs. */
  hash: string;
  onPick: (seq: number) => void;
}

export const ChainBlock = memo(function ChainBlock({
  entry,
  state,
  after,
  hash,
  onPick,
}: ChainBlockProps) {
  const isLive = useIsLive();
  const look = ENTRY_LOOK[state];
  return (
    <div
      className="chain-slot"
      data-state={state}
      data-loose={after > 0 || undefined}
      style={place(entry.seq, after)}
    >
      <div className="chain-sag">
        <div className="chain-shadow" />
        {entry.seq > 1 && <LinkIn />}
        <div className="chain-block" onClick={() => onPick(entry.seq)}>
          <Faces>
            <div className="flex items-center justify-between gap-2 text-xs">
              <EntryNumber seq={entry.seq} className="text-ink" />
              <span className={cn('inline-flex items-center gap-1 font-medium', look.text)}>
                <look.icon className="size-3.5" />
                {look.label}
              </span>
            </div>
            <p className="mt-2 line-clamp-2 text-[0.9375rem] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">
              {describeEntry(entry, isLive).title}
            </p>
            <p className="mt-1 flex text-xs text-ink-muted">
              <span className="truncate">{actorName(entry.actor)}</span>
              <span className="shrink-0">, {formatDate(entry.createdAt)}</span>
            </p>
            <Hashes
              previous={shortHash(entry.prevHash)}
              hash={shortHash(hash)}
              broken={state === 'broken'}
            />
          </Faces>
        </div>
      </div>
      <LinkOut />
    </div>
  );
});

/** A block too fast to read, placed relative to the middle so that it moves without React. */
export const BlankBlock = ({ offset, state }: { offset: number; state: EntryState }) => (
  <div className="chain-slot" data-blank data-state={state} style={place(offset, 0)}>
    <LinkIn />
    <div className="chain-block">
      <Faces />
    </div>
    <LinkOut />
  </div>
);

interface OutlineProps {
  seq: number;
  state: 'next' | 'missing' | 'earlier';
  after?: number;
  linked?: 'in' | 'out';
  children: ReactNode;
}

/** A place in the chain without an entry: dashed edges and no body. */
const Outline = ({ seq, state, after = 0, linked, children }: OutlineProps) => (
  <div
    className="chain-slot"
    data-state={state}
    data-loose={after > 0 || undefined}
    style={place(seq, after)}
  >
    <div className="chain-sag">
      {linked === 'in' && <LinkIn />}
      <div className="chain-block">
        <Faces>{children}</Faces>
      </div>
    </div>
    {linked === 'out' && <LinkOut />}
  </div>
);

/** Where the chain goes on: the next entry does not exist, but its first line is already fixed. */
export const NextBlock = ({
  seq,
  previous,
  after,
}: {
  seq: number;
  previous: string;
  after: number;
}) => (
  <Outline seq={seq} state="next" after={after} linked="in">
    <EntryNumber seq={seq} className="text-ink-muted" />
    <p className="mt-2 text-sm leading-5 text-ink-muted">
      The next change anyone makes in the workspace
    </p>
    <Hashes previous={shortHash(previous)} hash="to come" />
  </Outline>
);

/** Every entry gets the next number, so a number without an entry means that one was taken out. */
export const MissingBlock = ({ seq, after }: { seq: number; after: number }) => (
  <Outline seq={seq} state="missing" after={after}>
    <EntryNumber seq={seq} className="text-danger-fg" />
    <p className="mt-2 text-sm leading-5 text-ink-3">There is no entry with this number</p>
  </Outline>
);

/** Stands in front of the part that is loaded. */
export const EarlierBlock = ({ seq }: { seq: number }) => (
  <Outline seq={seq} state="earlier" linked="out">
    <EntryNumber seq={seq} className="text-ink-muted" />
    <p className="mt-2 text-sm leading-5 text-ink-muted">
      This entry and the ones before it are not loaded. The log below lists them.
    </p>
  </Outline>
);
