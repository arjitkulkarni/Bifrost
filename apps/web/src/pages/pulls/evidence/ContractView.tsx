import { useState, type ReactNode } from 'react';
import { CircleX, Link2 } from 'lucide-react';
import { Badge, Button, Code } from '@/components/ui';
import type { ContractReading } from '@/components/domain/evidence/readings';
import { cn } from '@/lib/cn';
import { formatNumber, pluralize } from '@/lib/format';
import { StatusIcon } from '../report/links';
import { CodePlace } from './CodePlace';
import { Note, Places, Rows, Section } from './parts';
import { compareShapes, withMissing, type ShapeLine } from './shape';
import { ShapeDiff } from './ShapeDiff';

/** What a response was, what it is now, and the code in other places that depends on it. */
export function ContractView({ reading }: { reading: ContractReading }) {
  return (
    <>
      <Findings findings={reading.findings} />
      {reading.about === 'removed_endpoint' && <RemovedEndpoint reading={reading} />}
      {reading.about === 'unclear_endpoint' && <Candidates endpoints={reading.candidates} />}
      {reading.about === 'fields' && <Response reading={reading} />}
      <Callers reading={reading} />
      {/* Calls without a counterpart were not matched, and a removed one says it in its summary. */}
      {reading.inferred && (reading.about === 'fields' || reading.about === 'unclear_endpoint') && (
        <Note className="flex gap-2">
          <Link2 aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            Matched by path. The base URL of the call is not known, so it may go to another service.
          </span>
        </Note>
      )}
    </>
  );
}

// ── what is wrong ──

function Findings({ findings }: Pick<ContractReading, 'findings'>) {
  if (findings.length === 0) return null;
  return (
    <Section title="What does not fit any more">
      <Rows items={findings} noun="findings" keyOf={({ field, text }, i) => `${field}${text}${i}`}>
        {({ status, field, text, places }) => (
          <div className="flex gap-2.5">
            <StatusIcon status={status} className="mt-0.5" />
            <div className="min-w-0 space-y-1">
              <p className="text-ink [overflow-wrap:anywhere]">
                <FieldMarked name={field}>{text}</FieldMarked>
              </p>
              <Places places={places} />
            </div>
          </div>
        )}
      </Rows>
    </Section>
  );
}

/** The API names the field inside of its sentence. It is easier to find when it looks like code. */
function FieldMarked({ name, children }: { name: string | null; children: string }) {
  const at = name ? children.indexOf(name) : -1;
  if (!name || at < 0) return children;
  return (
    <>
      {children.slice(0, at)}
      <code className="font-mono text-[0.95em] font-semibold">{name}</code>
      {children.slice(at + name.length)}
    </>
  );
}

// ── the response ──

function Response({ reading }: { reading: ContractReading }) {
  const { endpoint, producer, before, after, renames, missing } = reading;
  const gaps = missing.map((m) => m.field);
  const compared = before && after ? compareShapes(before, after, renames) : null;
  const lines = compared && withMissing(compared, gaps);
  const isSame = before === after;
  const readers = new Map<string, number>();
  for (const { field, places } of [...reading.findings, ...missing])
    if (field) readers.set(field, Math.max(readers.get(field) ?? 0, places.length));
  const formerName = new Map(renames.map((r) => [r.to, r.from]));

  const noteFor = ({ path, change }: ShapeLine): ReactNode => {
    const count = readers.get(path);
    if (change === 'missing') return 'the response does not have it';
    if (change === 'removed' && count) return `read in ${pluralize(count, 'place')}`;
    const former = change === 'added' && formerName.get(path);
    return former ? (
      <>
        perhaps <code className="font-mono">{former.split('.').pop()}</code> under a new name
      </>
    ) : null;
  };

  return (
    <Section
      title={
        <>
          Response of <code className="font-mono text-[0.95em] font-medium">{endpoint}</code>
        </>
      }
      aside={producer && <CodePlace place={producer} />}
    >
      {lines ? (
        <ShapeDiff
          lines={lines}
          noteFor={noteFor}
          label={`Fields in the response of ${endpoint}`}
        />
      ) : (
        <TwoTexts reading={reading} />
      )}
      {isSame && lines && (
        <Note className="mt-2">This pull request does not change the response.</Note>
      )}
    </Section>
  );
}

const isKnown = (text: string | null) => text !== null && text !== 'unknown';

/** For a response that is not one object, or too large to be stored whole. */
function TwoTexts({ reading }: { reading: ContractReading }) {
  const { before, after, removed, added, retyped } = reading;
  if (!isKnown(before) && !isKnown(after))
    return <Note>The fields of this response could not be read from the code.</Note>;
  const changes = [
    { word: 'Removed', fields: removed },
    { word: 'Added', fields: added },
    { word: 'Type changed', fields: retyped.map((r) => `${r.field}: ${r.from} → ${r.to}`) },
  ].filter((change) => change.fields.length > 0);
  return (
    <div className="space-y-3">
      <dl className="grid gap-3 text-[0.8125rem] sm:grid-cols-2">
        {[
          ['Before', before],
          ['After this change', after],
        ].map(([label, text]) => (
          <div key={label} className="min-w-0">
            <dt className="mb-1 text-ink-muted">{label}</dt>
            <dd>
              {isKnown(text!) ? (
                <Code block wrap className="[&_pre]:max-h-64">
                  {text!}
                </Code>
              ) : (
                <span className="text-ink-muted">Could not be read from the code</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {changes.map(({ word, fields }) => (
        <p key={word} className="flex flex-wrap items-baseline gap-1.5 text-[0.8125rem]">
          <span className="text-ink-muted">{word}</span>
          {fields.map((field) => (
            <Code key={field} wrap>
              {field}
            </Code>
          ))}
        </p>
      ))}
    </div>
  );
}

// ── calls without a response to compare ──

function RemovedEndpoint({ reading }: { reading: ContractReading }) {
  const { endpoint, producer, after, renames, before } = reading;
  // Without proof that it is gone, the summary says that it may still exist.
  const isGone = after !== 'unknown';
  const lines = before ? compareShapes(before, before) : null;
  return (
    <>
      <Section title={isGone ? 'The endpoint is gone' : 'The endpoint was not found any more'}>
        <ul className="overflow-hidden rounded-md border border-line py-1 font-mono text-[0.8125rem] leading-5">
          <EndpointLine
            endpoint={endpoint}
            mark={isGone ? '−' : '?'}
            spoken={isGone ? 'Removed: ' : 'Not found: '}
            className={isGone ? 'bg-danger-tint text-danger-fg' : 'hatch'}
          >
            {producer && <CodePlace place={producer} side="base" />}
          </EndpointLine>
          {renames.map(({ to }) => (
            <EndpointLine
              key={to}
              endpoint={to}
              mark="+"
              spoken="Added: "
              className="bg-success-tint text-success-fg"
            >
              <span className="font-sans text-xs">perhaps its replacement</span>
            </EndpointLine>
          ))}
        </ul>
      </Section>
      {lines && (
        <Section title="What it returned">
          <ShapeDiff lines={lines} label={`Fields that ${endpoint} returned`} />
        </Section>
      )}
    </>
  );
}

function EndpointLine({
  endpoint,
  mark,
  spoken,
  className,
  children,
}: {
  endpoint: string | null;
  mark: string;
  spoken: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <li
      className={cn('flex flex-wrap items-baseline justify-between gap-x-6 px-3 py-1', className)}
    >
      <span className="flex min-w-0 gap-2.5">
        <span aria-hidden className="w-2 shrink-0 select-none">
          {mark}
        </span>
        <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">
          <span className="sr-only">{spoken}</span>
          {endpoint}
        </span>
      </span>
      <span className="min-w-0 pl-4.5 sm:pl-0">{children}</span>
    </li>
  );
}

function Candidates({ endpoints }: { endpoints: readonly string[] }) {
  if (endpoints.length === 0) return null;
  return (
    <Section title="Endpoints this call could mean">
      <Rows items={endpoints} noun="endpoints" keyOf={(text) => text}>
        {(text) => {
          // "acme/customer-api GET /api/users/:param"
          const [, repository, endpoint] = /^(\S+\/\S+) ([A-Z]+ .+)$/.exec(text) ?? [];
          return (
            <span className="flex flex-wrap gap-x-4 [overflow-wrap:anywhere]">
              <code className="font-mono text-ink">{endpoint ?? text}</code>
              {repository && <span className="text-ink-muted">{repository}</span>}
            </span>
          );
        }}
      </Rows>
    </Section>
  );
}

// ── who relies on it ──

function Callers({ reading }: { reading: ContractReading }) {
  const { callers, consumer, about, methods } = reading;
  const all: ContractReading['callers'] =
    callers.length > 0 || !consumer ? callers : [{ place: consumer, reads: [], code: null }];
  const broken = new Set(
    [...reading.findings, ...reading.missing].flatMap(({ status, field }) =>
      status === 'failed' && field ? [field] : [],
    ),
  );
  if (all.length === 0)
    return (
      <Section title="Who calls it">
        <Note>No call to this endpoint was found in the connected repositories.</Note>
      </Section>
    );
  return (
    <Section
      title={about === 'unserved_call' ? 'Where it is called' : 'Who calls it'}
      tour="callers"
    >
      <Rows items={all} noun="callers" keyOf={(c, i) => `${c.place.file}${c.place.line}${i}`}>
        {({ place, reads, code }) => (
          <div className="space-y-1.5">
            <CodePlace place={place} />
            {code && (
              <code className="block font-mono text-ink [overflow-wrap:anywhere]">{code}</code>
            )}
            {reads.length > 0 && <Reads fields={reads} broken={broken} />}
          </div>
        )}
      </Rows>
      {methods.length > 0 && (
        <p className="mt-2 flex flex-wrap items-center gap-1.5 text-[0.8125rem] text-ink-muted">
          This path only answers to
          {methods.map((method) => (
            <Code key={method}>{method}</Code>
          ))}
        </p>
      )}
    </Section>
  );
}

const MAX_FIELDS = 16;

/** The sample names the expression, "user.name", and the API the path in the response. */
const isBroken = (read: string, broken: ReadonlySet<string>) =>
  broken.has(read) || broken.has(read.slice(read.indexOf('.') + 1));

function Reads({ fields, broken }: { fields: readonly string[]; broken: ReadonlySet<string> }) {
  const [all, setAll] = useState(false);
  // What is missing comes first, or a long list would hide it.
  const sorted = [...fields].sort((a, b) => +isBroken(b, broken) - +isBroken(a, broken));
  const shown = all ? sorted : sorted.slice(0, MAX_FIELDS);
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-ink-muted">
      reads
      {shown.map((field) =>
        isBroken(field, broken) ? (
          <Badge
            key={field}
            tone="danger"
            icon={<CircleX aria-hidden />}
            className="h-auto min-h-6 font-mono font-normal whitespace-normal [overflow-wrap:anywhere]"
          >
            {field}
            <span className="sr-only">, which does not fit any more</span>
          </Badge>
        ) : (
          <Code key={field} wrap>
            {field}
          </Code>
        ),
      )}
      {shown.length < sorted.length && (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
          {formatNumber(sorted.length - shown.length)} more
        </Button>
      )}
    </p>
  );
}
