import { createContext, Fragment, useContext, useEffect, useState, type ReactNode } from 'react';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import type { Place } from '@/components/domain/evidence/readings';
import { cn } from '@/lib/cn';
import { shortRepo } from '../report/nodeWords';
import { fileUrl, type CodeOwner } from './codeUrls';

/** The report whose code is being quoted, and the commits of the record inside of it. */
export interface CodeSource {
  report: CodeOwner;
  headSha?: string;
  baseSha?: string | null;
}
export const CodeSourceContext = createContext<CodeSource | null>(null);

const LONG_NAME = 26;

/**
 * Breaks after a slash, and inside of a name only where nothing else helps. `end` is an icon that
 * stays with the last part: alone on the next line it would look like it belongs to something else.
 */
export function Path({ children, end }: { children: string; end?: ReactNode }) {
  const parts = children.split(/(?<=\/)/);
  const last = parts.pop() ?? '';
  return (
    <span className="[overflow-wrap:anywhere]">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {part}
          <wbr />
        </Fragment>
      ))}
      <span className={cn(last.length <= LONG_NAME && 'whitespace-nowrap')}>
        {last}
        {end}
      </span>
    </span>
  );
}

export interface CodePlaceProps {
  place: Place;
  /** The place only exists before the change, such as a route that was removed. */
  side?: 'head' | 'base';
  className?: string;
  /** Shown instead of the path, for a line of a file that is named right next to it. */
  children?: string;
}

/**
 * A file and line. It opens on GitHub where the repository is there. Everywhere else a click
 * copies it, in the form that the "go to file" box of an editor takes.
 */
export function CodePlace({ place, side = 'head', className, children }: CodePlaceProps) {
  const source = useContext(CodeSourceContext);
  const sha = side === 'base' ? source?.baseSha : source?.headSha;
  const href = source && (side === 'head' || sha) ? fileUrl(source.report, place, sha) : null;
  const location = `${place.file}${place.line ? `:${place.line}` : ''}`;
  const style = cn(
    'group/place max-w-full rounded-sm text-left font-mono text-xs leading-5 underline-offset-4',
    className,
  );
  const labelWith = (icon: ReactNode) =>
    children ? (
      <span className="whitespace-nowrap">
        {children}
        {icon}
      </span>
    ) : (
      <>
        {place.repoKey && <span className="text-ink-muted">{shortRepo(place.repoKey)} / </span>}
        <Path end={icon}>{location}</Path>
      </>
    );
  if (href)
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className={cn(style, 'text-accent-fg hover:underline')}
      >
        {labelWith(<ArrowUpRight aria-hidden className="ml-1 inline size-3 align-[-0.1em]" />)}
        <span className="sr-only"> on GitHub</span>
      </a>
    );
  return <CopiedOnClick value={location} className={style} labelWith={labelWith} />;
}

function CopiedOnClick({
  value,
  labelWith,
  className,
}: {
  value: string;
  labelWith: (icon: ReactNode) => ReactNode;
  className: string;
}) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 1800);
    return () => clearTimeout(timer);
  }, [result]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setResult('copied');
    } catch {
      // No permission, or a page without https. The path can still be selected by hand.
      setResult('failed');
    }
  };
  const Icon = result === 'copied' ? Check : Copy;
  return (
    <>
      <button
        type="button"
        title="Copy this path"
        onClick={() => void copy()}
        className={cn(className, 'text-ink-3 hover:text-ink')}
      >
        {labelWith(
          <Icon
            aria-hidden
            className={cn(
              'ml-1.5 inline size-3 align-[-0.1em]',
              result === 'copied'
                ? 'text-success-fg'
                : 'text-ink-muted opacity-60 group-hover/place:opacity-100',
            )}
          />,
        )}
        {result === 'failed' && <span className="ml-1.5 font-sans text-danger-fg">Not copied</span>}
        <span className="sr-only">, copy this path</span>
      </button>
      <span role="status" className="sr-only">
        {result === 'copied' && `Copied ${value}`}
        {result === 'failed' && 'Could not copy the path. Select the text and copy it by hand.'}
      </span>
    </>
  );
}
