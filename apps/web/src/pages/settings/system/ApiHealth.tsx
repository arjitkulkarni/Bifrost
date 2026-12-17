import { useState } from 'react';
import { CircleCheck, CircleX, RefreshCw } from 'lucide-react';
import { Button, Spinner, Switch } from '@/components/ui';
import { humanize } from '@/lib/format';
import { FactRow, Section } from '../Section';
import { formatMs, LatencyStrip } from './LatencyStrip';
import { INTERVAL_MS, useProbes, type Probe } from './useProbes';

const clock = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium' });

export interface ApiHealthProps {
  /** Asks for the rest of the tab again, together with a check by hand. */
  onCheck: () => void;
}

/** Whether the API answers and how fast, measured from this browser. */
export function ApiHealth({ onCheck }: ApiHealthProps) {
  const [auto, setAuto] = useState(true);
  const probes = useProbes(auto);
  const history = probes.data ?? [];
  const latest = history.at(-1);
  return (
    <Section
      title="Is the API up?"
      description="Each check asks the API for its health and times the answer from your browser."
    >
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <ApiState probe={latest} />
        <Button
          size="sm"
          icon={<RefreshCw aria-hidden />}
          loading={probes.isFetching && !auto}
          onClick={() => {
            void probes.refetch();
            onCheck();
          }}
        >
          Check now
        </Button>
      </div>
      <div className="mt-5">
        <LatencyStrip probes={history} />
      </div>
      <Switch
        className="mt-4"
        checked={auto}
        onCheckedChange={setAuto}
        label={`Check every ${INTERVAL_MS / 1000} seconds`}
        description="Pauses while this browser tab is in the background."
      />
      {latest?.health && (
        <dl className="mt-6">
          <FactRow name="Version">{latest.health.version}</FactRow>
          <FactRow name="Database">{humanize(latest.database ?? 'unknown')}</FactRow>
          <FactRow name="Clock on the server">
            <span className="nums">{clock.format(new Date(latest.health.time))}</span>
            <span className="text-ink-muted">, shown in your time zone</span>
          </FactRow>
        </dl>
      )}
      {history.length > 0 && <ProbeTable probes={history} />}
    </Section>
  );
}

function ApiState({ probe }: { probe: Probe | undefined }) {
  return (
    <p role="status" className="flex items-center gap-2.5 text-lg font-semibold">
      {!probe ? (
        <>
          <Spinner className="size-5" />
          Asking
        </>
      ) : probe.ms !== null ? (
        <>
          <CircleCheck aria-hidden className="size-5 text-success-fg" />
          Answering
          {/* Outside the announcement: a new number every few seconds is noise when read out. */}
          <span aria-hidden className="nums text-sm font-normal text-ink-muted">
            in {formatMs(probe.ms)}
          </span>
        </>
      ) : (
        <>
          <CircleX aria-hidden className="size-5 text-danger-fg" />
          Not answering
        </>
      )}
    </p>
  );
}

function ProbeTable({ probes }: { probes: Probe[] }) {
  return (
    <details className="mt-5 text-sm">
      <summary className="w-fit cursor-pointer text-ink-3 hover:text-ink">
        Show the checks as a list
      </summary>
      <ol
        tabIndex={0}
        aria-label="Checks, newest first"
        className="nums mt-2 max-h-48 overflow-y-auto rounded-md border border-line bg-surface px-3 py-1"
      >
        {[...probes].reverse().map((probe) => (
          <li
            key={probe.at}
            className="flex justify-between border-b border-line py-1.5 text-ink-3 last:border-b-0"
          >
            <span>{clock.format(probe.at)}</span>
            <span>{probe.ms === null ? 'No answer' : formatMs(probe.ms)}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
