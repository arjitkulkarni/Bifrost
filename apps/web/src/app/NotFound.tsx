import { Link, useLocation } from 'react-router';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';

/**
 * 404, used both inside the app shell and on its own. The drawing is the logo's bridge with its
 * span missing: the path was typed, but nothing is on the other side.
 */
export default function NotFound() {
  const { pathname } = useLocation();
  const inApp = pathname.startsWith('/app');
  const Root = inApp ? 'div' : 'main';
  return (
    <Root
      className={cn(
        'mx-auto flex max-w-xl flex-col items-center justify-center px-4 text-center',
        inApp ? 'py-20' : 'min-h-dvh py-16',
      )}
    >
      <svg viewBox="0 0 240 96" fill="none" aria-hidden className="mb-8 w-56 text-ink">
        <path
          d="M24 70C24 46 40 28 66 20"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path
          d="M78 17c13-3 27-4 42-4 56 0 96 20 96 57"
          stroke="var(--ui-control-line)"
          strokeWidth="2"
          strokeDasharray="2 8"
          strokeLinecap="round"
        />
        <circle cx="24" cy="80" r="8" stroke="currentColor" strokeWidth="3" />
        <circle
          cx="216"
          cy="80"
          r="8"
          stroke="var(--ui-control-line)"
          strokeWidth="2"
          strokeDasharray="3 4"
        />
      </svg>
      <h1 className="display-title text-[2rem]">This page does not exist</h1>
      <p className="mt-3 text-ink-4">
        Nothing is served at{' '}
        <code className="rounded bg-surface-3 px-1.5 py-0.5 text-[0.8125em] break-all">
          {pathname}
        </code>
        . The link may be old, or the address may have a typo.
      </p>
      <div className="mt-7 flex flex-wrap justify-center gap-2">
        <Button asChild variant="primary">
          <Link to="/app">Open the overview</Link>
        </Button>
        <Button asChild>
          <Link to="/">Go to the start page</Link>
        </Button>
      </div>
    </Root>
  );
}
