import { ArrowUpRight } from 'lucide-react';
import type { PreviewReading } from '@/components/domain/evidence/readings';
import { StatusIcon } from '../report/links';
import { formatDuration } from '@/lib/format';
import { Note, Rows, Section } from './parts';

type Route = PreviewReading['routes'][number];

/** Requests that were sent to the preview deployment of the commit, and what came back. */
export function PreviewView({ reading: { deployment, routes } }: { reading: PreviewReading }) {
  // Only an address is worth a link. The sample names its deployment in words.
  const href = deployment && /^https?:\/\//.test(deployment) ? deployment : null;
  return (
    <Section
      title="Requested routes"
      aside={
        href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-xs text-accent-fg underline-offset-4 [overflow-wrap:anywhere] hover:underline"
          >
            {href.replace(/^https?:\/\//, '')}
            <ArrowUpRight aria-hidden className="ml-1 inline size-3" />
          </a>
        ) : (
          deployment
        )
      }
    >
      {!deployment && (
        <Note className="mb-2">There was no deployment to send the requests to.</Note>
      )}
      {routes.length > 0 ? (
        <Rows items={routes} noun="routes" max={10} keyOf={(r, i) => `${r.path}${i}`}>
          {(route) => <RouteRow route={route} />}
        </Rows>
      ) : (
        <Note>No route is declared for the preview check.</Note>
      )}
    </Section>
  );
}

function RouteRow({ route }: { route: Route }) {
  const { path, expected, status, durationMs, missingKeys, error } = route;
  const isWrong = status !== null && expected !== null && status !== expected;
  const isFine = status !== null && !isWrong && missingKeys.length === 0 && !error;
  return (
    <div className="flex gap-2.5">
      <StatusIcon
        status={status === null ? 'not_run' : isFine ? 'passed' : 'failed'}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline justify-between gap-x-4">
          <code className="min-w-0 font-mono text-ink [overflow-wrap:anywhere]">{path}</code>
          <span className="nums text-ink-muted">
            {status === null ? (
              'No answer'
            ) : (
              <>
                <span className={isWrong ? 'font-semibold text-danger-fg' : 'text-ink-2'}>
                  {status}
                </span>
                {expected !== null && (isWrong ? ` instead of ${expected}` : ' as declared')}
              </>
            )}
            {durationMs !== null && `, ${formatDuration(durationMs)}`}
          </span>
        </p>
        {missingKeys.length > 0 && (
          <p className="text-danger-fg [overflow-wrap:anywhere]">
            Missing in the answer: {missingKeys.join(', ')}
          </p>
        )}
        {error && !isWrong && missingKeys.length === 0 && (
          <p className="text-ink-4 [overflow-wrap:anywhere]">{error}</p>
        )}
      </div>
    </div>
  );
}
