import { Link } from 'react-router';
import { Code, ErrorState, Skeleton } from '@/components/ui';
import { useIsLive, useServerMeta } from '@/data/hooks';
import { Notice } from '../Notice';
import { FactRow, Section } from '../Section';
import { SourceNote } from '../SourceNote';
import { ApiHealth } from './ApiHealth';
import { BackgroundWork } from './BackgroundWork';
import { serverFacts } from './serverFacts';

/** What the running server says about itself, asked for while you look. */
export function SystemTab() {
  const live = useIsLive();
  const meta = useServerMeta();

  return (
    <>
      {!live && (
        <SourceNote kind="live" className="mb-5">
          answers from the running API, asked for while this tab is open. Nothing here is sample
          data.
        </SourceNote>
      )}
      {meta.data?.features.inMemoryDatabase && (
        <Notice
          tone="warning"
          title="This server keeps everything in memory"
          className="mb-7 max-w-4xl"
        >
          {live
            ? 'Accounts, repositories, decisions and the audit log are gone when it restarts.'
            : 'Accounts and their organisations are gone when it restarts. The sample workspace is not, because it lives in this browser.'}{' '}
          Whoever runs the server keeps them by setting <code>MONGODB_URI</code> to a database.
        </Notice>
      )}

      <ApiHealth onCheck={() => void meta.refetch()} />
      {live && <BackgroundWork workerMode={meta.data?.features.workerMode} />}

      <Section
        title="What this server can do"
        description="Set by whoever runs it. The API says whether something is set and never sends the value."
      >
        {meta.data ? (
          <dl>
            {serverFacts(meta.data, live).map(({ name, value, meaning, tab }) => (
              <FactRow key={name} name={name}>
                <span className="font-medium">{value}</span>
                {meaning && <span className="text-ink-muted">. {meaning}</span>}
                {tab && (
                  <>
                    {' '}
                    <Link
                      to={`?tab=${tab.value}`}
                      className="text-accent-fg underline-offset-4 hover:underline"
                    >
                      {tab.label}
                    </Link>
                  </>
                )}
              </FactRow>
            ))}
          </dl>
        ) : meta.isError ? (
          <ErrorState
            title="The API did not say how it is set up"
            error={meta.error}
            onRetry={() => void meta.refetch()}
          />
        ) : (
          <Skeleton className="h-56" />
        )}
        {meta.data && (
          <details className="mt-5 text-sm">
            <summary className="w-fit cursor-pointer text-ink-3 hover:text-ink">
              Show the answer of GET /api/v1/meta
            </summary>
            <Code block copy="answer" className="mt-2">
              {JSON.stringify(meta.data, null, 2)}
            </Code>
          </details>
        )}
      </Section>
    </>
  );
}
