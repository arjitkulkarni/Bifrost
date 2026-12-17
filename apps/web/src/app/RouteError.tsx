import { Link, useLocation, useRouteError } from 'react-router';
import { buttonClass } from '@/components/ui/buttonClass';

/** Wording differs per browser when a lazily loaded file cannot be fetched. */
const CHUNK_ERROR =
  /dynamically imported module|importing a module script failed|unable to preload css|error loading/i;

/**
 * Error boundary for every route. Inside the app it replaces only the page, so the navigation
 * keeps working. It is part of the entry chunk on purpose: it must show when downloading another
 * chunk is the thing that failed. The technical message is shown because this is a tool for
 * engineers, who can act on it or paste it into a report.
 */
export function RouteError() {
  const error = useRouteError();
  const inApp = useLocation().pathname.startsWith('/app');
  const message = error instanceof Error ? error.message : String(error);
  const outdated = CHUNK_ERROR.test(message);
  const Root = inApp ? 'div' : 'main';
  return (
    <Root
      role="alert"
      className={`mx-auto max-w-xl px-4 ${inApp ? 'py-20' : 'grid min-h-dvh content-center py-16'}`}
    >
      <h1 className="display-title text-[2rem]">
        {outdated ? 'This page could not be downloaded' : 'This page stopped working'}
      </h1>
      <p className="mt-3 text-ink-4">
        {outdated
          ? 'The connection dropped, or a newer version was published while this tab was open. Reload to get the current version.'
          : 'An error in the page code stopped it from rendering. Reloading often clears it. Your sample workspace is saved in this browser and is not affected.'}
      </p>
      <pre className="mt-5 overflow-x-auto rounded-md border border-line bg-surface-2 p-3 text-[0.8125rem] whitespace-pre-wrap text-ink-3">
        {message}
      </pre>
      <div className="mt-6 flex flex-wrap gap-2">
        <button
          type="button"
          className={buttonClass('primary')}
          onClick={() => window.location.reload()}
        >
          Reload the page
        </button>
        <Link to={inApp ? '/app' : '/'} className={buttonClass()}>
          {inApp ? 'Open the overview' : 'Go to the start page'}
        </Link>
      </div>
    </Root>
  );
}
