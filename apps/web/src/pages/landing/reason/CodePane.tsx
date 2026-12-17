import { highlight } from '../highlight';
import { spotId, type Excerpt } from './code';

/** One repository's side: its name, and the lines that matter with their real line numbers. */
export function CodePane({
  repository,
  role,
  excerpts,
  added,
  broken,
  spot,
}: {
  repository: string;
  role: string;
  excerpts: Excerpt[];
  /** Lines that this commit changed. */
  added?: RegExp;
  /** An expression that no longer has a value. */
  broken?: RegExp;
  /** The line that somebody asked to see. */
  spot: string | null;
}) {
  return (
    <figure className="overflow-hidden rounded-lg border border-line bg-canvas shadow-card">
      <figcaption className="flex items-baseline justify-between gap-4 border-b border-line bg-surface px-4 py-2.5">
        <span className="font-mono text-[0.8125rem] font-medium text-ink">{repository}</span>
        <span className="text-xs text-ink-muted">{role}</span>
      </figcaption>
      {excerpts.map(({ file, from, lines }) => (
        <div key={`${file}:${from}`} className="border-b border-line py-3 last:border-b-0">
          <p className="px-4 pb-1.5 font-mono text-2xs text-ink-muted">{file}</p>
          <pre
            tabIndex={0}
            aria-label={`${repository} ${file}, from line ${from}`}
            className="overflow-x-auto text-[0.8125rem] leading-[1.45rem]"
          >
            <code className="block w-max min-w-full">
              {lines.map((text, i) => {
                const id = spotId({ file, line: from + i });
                const lost = broken?.test(text);
                return (
                  <span
                    key={`${id}:${text}`}
                    data-spot={id}
                    data-shown={spot === id || undefined}
                    className={`rs-code ${lost ? 'bg-danger-tint' : added?.test(text) ? 'rs-added' : ''}`}
                  >
                    <span aria-hidden className="rs-number">
                      {from + i}
                    </span>
                    <span className="text-ink-2">{highlight(text)}</span>
                    {lost && <span className="rs-flag">undefined</span>}
                    {'\n'}
                  </span>
                );
              })}
            </code>
          </pre>
        </div>
      ))}
    </figure>
  );
}
