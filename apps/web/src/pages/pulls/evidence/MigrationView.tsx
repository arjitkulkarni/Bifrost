import { Badge, StatusBadge, Table, TBody, TD, TH, THead, TR } from '@/components/ui';
import { operationWords } from '@/components/domain/evidenceFacts';
import type {
  MigrationOperation,
  MigrationReading,
  MigrationStepRun,
  SchemaReading,
} from '@/components/domain/evidence/readings';
import { EMPTY, formatDuration, formatNumber } from '@/lib/format';
import { StatusIcon } from '../report/links';
import { CodePlace } from './CodePlace';
import { Note, Rows, Section } from './parts';
import { ShapeDiff } from './ShapeDiff';
import type { LineChange, ShapeLine } from './shape';

/** A migration: what it changes, the code that still needs the old data, and whether it ran. */
export function MigrationView({ reading }: { reading: MigrationReading }) {
  const { file, change, operations, operationsTotal, findings, findingsTotal, runs } = reading;
  const side = change === 'removed' ? 'base' : 'head';
  return (
    <>
      {operations.length > 0 ? (
        <Section
          title={change === 'removed' ? 'What the removed migration did' : 'What it does'}
          aside={file && <CodePlace place={{ repoKey: null, file, line: null }} side={side} />}
        >
          <Rows
            items={operations}
            total={operationsTotal}
            noun="steps"
            keyOf={(o, i) => `${o.kind}${o.line}${i}`}
          >
            {(operation) => (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Operation operation={operation} />
                {file && operation.line && (
                  <CodePlace place={{ repoKey: null, file, line: operation.line }} side={side}>
                    {`line ${operation.line}`}
                  </CodePlace>
                )}
              </div>
            )}
          </Rows>
        </Section>
      ) : (
        file && (
          <Section
            title="The migration"
            aside={<CodePlace place={{ repoKey: null, file, line: null }} side={side} />}
          >
            <Note>Its steps could not be read from the file.</Note>
          </Section>
        )
      )}
      {findings.length > 0 && (
        <Section title="What to look at">
          <Rows
            items={findings}
            total={findingsTotal}
            noun="findings"
            keyOf={(f, i) => `${f.rule}${i}`}
          >
            {({ status, message, uses, usesTotal }) => (
              <div className="flex gap-2.5">
                <StatusIcon status={status} className="mt-0.5" />
                <div className="min-w-0 space-y-1.5">
                  <p className="text-ink-2 [overflow-wrap:anywhere]">{message}</p>
                  {uses.length > 0 && <Uses uses={uses} total={usesTotal} />}
                </div>
              </div>
            )}
          </Rows>
        </Section>
      )}
      {runs ? <Runs runs={runs} /> : <Note>{notExecuted(reading)}</Note>}
      {runs && reading.hasDown === false && (
        <Note>This migration has no way back: it defines no down step.</Note>
      )}
    </>
  );
}

function notExecuted({ hasDown, findings }: MigrationReading) {
  const read = 'The migration was read, not executed.';
  // A missing way back is one of the findings above, in the words of the check.
  if (hasDown) return `${read} It has a down step.`;
  return hasDown === false && findings.every((f) => f.rule !== 'no_rollback')
    ? `${read} It has no down step.`
    : read;
}

function Operation({ operation }: { operation: MigrationOperation }) {
  const { verb, target } = operationWords(operation);
  return (
    <>
      <span className="min-w-0 text-ink-2">
        {verb}{' '}
        {target && (
          <code className="font-mono font-medium text-ink [overflow-wrap:anywhere]">{target}</code>
        )}
      </span>
      {operation.destructive &&
        (verb.startsWith('Removes') ? (
          <Badge tone="danger">Removes data</Badge>
        ) : (
          <Badge tone="warning">Changes existing data</Badge>
        ))}
    </>
  );
}

const USE: Record<string, string> = {
  read: 'read here',
  write: 'written here',
  model: 'declared here',
};

function Uses({
  uses,
  total,
}: {
  uses: MigrationReading['findings'][number]['uses'];
  total: number;
}) {
  return (
    <ul className="space-y-0.5">
      {uses.map(({ place, how, inferred }, i) => (
        <li key={i} className="flex flex-wrap items-baseline gap-x-3">
          <CodePlace place={place} />
          <span className="text-xs text-ink-muted">
            {inferred ? 'probably ' : ''}
            {(how && USE[how]) ?? 'used here'}
          </span>
        </li>
      ))}
      {total > uses.length && (
        <li className="text-xs text-ink-muted">and {formatNumber(total - uses.length)} more</li>
      )}
    </ul>
  );
}

function Runs({ runs }: { runs: NonNullable<MigrationReading['runs']> }) {
  return (
    <Section title="What happened when it ran">
      <div className="overflow-hidden rounded-md border border-line">
        <Table label="Migration runs">
          <THead>
            <tr>
              <TH>Direction</TH>
              <TH>Result</TH>
              <TH align="right">Documents</TH>
              <TH align="right">Not restored</TH>
              <TH align="right">Time</TH>
            </tr>
          </THead>
          <TBody>
            <RunRow direction="Up" run={runs.up} />
            <RunRow direction="Down" run={runs.down} />
          </TBody>
        </Table>
      </div>
    </Section>
  );
}

function RunRow({ direction, run }: { direction: 'Up' | 'Down'; run: MigrationStepRun | null }) {
  return (
    <TR>
      <TD className="font-medium">{direction}</TD>
      <TD>
        <StatusBadge status={run?.status ?? 'not_run'} />
      </TD>
      <TD numeric>{formatNumber(run?.documents)}</TD>
      <TD numeric className={run?.mismatches ? 'font-semibold text-danger-fg' : undefined}>
        {/* Only the way back can fail to restore something. */}
        {direction === 'Up' ? EMPTY : formatNumber(run?.mismatches)}
      </TD>
      <TD numeric>{formatDuration(run?.durationMs)}</TD>
    </TR>
  );
}

// ── the stored fields that a model declares ──

const COVERAGE = {
  covered: { word: 'Covered by a migration', tone: 'success' },
  not_visible: { word: 'Migration does not show it', tone: 'neutral' },
  none: { word: 'No migration for it', tone: 'warning' },
} as const;

const fieldLine =
  (change: LineChange) =>
  (name: string): ShapeLine => ({
    path: name,
    name,
    optional: false,
    type: '',
    isParent: false,
    depth: 0,
    change,
  });

export function SchemaView({ reading }: { reading: SchemaReading }) {
  const { model, collection, previousCollection, added, removed, risks } = reading;
  const lines = [...removed.map(fieldLine('removed')), ...added.map(fieldLine('added'))];
  return (
    <>
      <Section
        title={
          <>
            Stored fields of{' '}
            <code className="font-mono text-[0.95em] font-medium">{model ?? collection}</code>
          </>
        }
        aside={
          collection && (
            <>
              collection <code className="font-mono">{collection}</code>
              {previousCollection && (
                <>
                  , before <code className="font-mono">{previousCollection}</code>
                </>
              )}
            </>
          )
        }
      >
        {lines.length > 0 ? (
          <ShapeDiff lines={lines} label={`Stored fields of ${model ?? collection}`} />
        ) : (
          <Note>No field was added or removed.</Note>
        )}
      </Section>
      {risks.length > 0 && (
        <Section title="What it means for stored data">
          <Rows items={risks} noun="risks" keyOf={(r, i) => `${r.message}${i}`}>
            {({ message, migration }) => (
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5">
                <p className="min-w-0 flex-1 basis-64 text-ink-2 [overflow-wrap:anywhere]">
                  {message}
                </p>
                {migration && (
                  <Badge tone={COVERAGE[migration].tone}>{COVERAGE[migration].word}</Badge>
                )}
              </div>
            )}
          </Rows>
        </Section>
      )}
      <Note>The model was read, not executed.</Note>
    </>
  );
}
