import type { ReactNode } from 'react';

export type Row = [term: ReactNode, value: ReactNode];

/** A two-column record, the common form of every artefact. */
export function Rows({ rows, wide }: { rows: Row[]; wide?: boolean }) {
  return (
    <dl>
      {rows.map(([term, value], i) => (
        <div
          key={i}
          className={`grid gap-4 border-b border-line py-2 text-sm leading-5 last:border-b-0 ${
            wide ? 'grid-cols-[9rem_minmax(0,1fr)]' : 'grid-cols-[6rem_minmax(0,1fr)]'
          }`}
        >
          <dt className="text-ink-muted">{term}</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere] text-ink-2">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Code, paths and commits inside a record. */
export const Mono = ({ children }: { children: ReactNode }) => (
  <span className="font-mono text-xs">{children}</span>
);
