import { useState, type ReactNode } from 'react';
import type { EvidenceRecordDTO, PlannedCheck } from '@bifrost/shared';
import { Button, Code } from '@/components/ui';
import type { CommandReading } from '@/components/domain/evidence/readings';
import { cn } from '@/lib/cn';
import { formatNumber, pluralize } from '@/lib/format';
import { CodePlace } from './CodePlace';
import { compilerErrors, excerptOf, isErrorLine, logLines } from './output';
import { Note, Places, Rows, Section } from './parts';

const MAX_TEST_FILES = 8;

/** What a command reported: tests, the type checker, a build or the migrations going up and down. */
export function CommandView({
  reading,
  record,
  plan,
}: {
  reading: CommandReading;
  record: EvidenceRecordDTO;
  /** The check as it was planned. Unknown for records of an older plan. */
  plan: PlannedCheck | undefined;
}) {
  const { tests, failures, log } = reading;
  const errors = failures.length === 0 ? compilerErrors(log) : [];
  const isExplained = record.status === 'passed' || failures.length + errors.length > 0;
  const testFiles = plan?.testFiles ?? [];
  return (
    <>
      {tests && <Counts tests={tests} />}
      {failures.length > 0 && (
        <Section title="What failed">
          <Rows
            items={failures}
            noun="failures"
            total={tests?.failed}
            keyOf={(f, i) => `${f.place?.file}${f.name}${i}`}
          >
            {({ name, place, message }) => (
              <>
                <p className="font-medium text-ink [overflow-wrap:anywhere]">{name}</p>
                {place && (
                  <p className="mt-0.5">
                    <CodePlace place={place} />
                  </p>
                )}
                {message && (
                  <code className="mt-1.5 block font-mono text-xs leading-5 whitespace-pre-wrap text-danger-fg [overflow-wrap:anywhere]">
                    {message}
                  </code>
                )}
              </>
            )}
          </Rows>
        </Section>
      )}
      {errors.length > 0 && (
        <Section title="Errors">
          <Rows items={errors} noun="errors" keyOf={(e, i) => `${e.place.file}${e.place.line}${i}`}>
            {({ place, message, code }) => (
              <>
                <p className="font-medium text-ink [overflow-wrap:anywhere]">{message}</p>
                <p className="mt-0.5 flex flex-wrap items-baseline gap-x-3">
                  <CodePlace place={place} />
                  <span className="font-mono text-xs text-ink-muted">{code}</span>
                </p>
              </>
            )}
          </Rows>
        </Section>
      )}
      <Output reading={reading} status={record.status} startsOpen={!isExplained} />
      {plan && testFiles.length > 0 && (
        <Section title="Test files that reach the change">
          <Places
            places={testFiles
              .slice(0, MAX_TEST_FILES)
              .map((file) => ({ repoKey: null, file, line: null }))}
          />
          {testFiles.length > MAX_TEST_FILES && (
            <Note className="mt-1">and {formatNumber(testFiles.length - MAX_TEST_FILES)} more</Note>
          )}
        </Section>
      )}
    </>
  );
}

function Counts({ tests }: { tests: NonNullable<CommandReading['tests']> }) {
  const { total, passed, failed, skipped } = tests;
  return (
    <Section
      title={
        <span className="nums">
          {formatNumber(passed)} of {pluralize(total, 'test')} passed
        </span>
      }
      aside={
        <span className="nums">
          {formatNumber(failed)} failed, {formatNumber(skipped)} skipped
        </span>
      }
    >
      <div aria-hidden className="flex h-2 gap-0.5 overflow-hidden rounded-sm">
        {passed > 0 && <span className="bg-success-strong" style={{ flexGrow: passed }} />}
        {failed > 0 && <span className="min-w-1.5 bg-danger" style={{ flexGrow: failed }} />}
        {skipped > 0 && <span className="hatch min-w-1.5" style={{ flexGrow: skipped }} />}
      </div>
    </Section>
  );
}

// ── the command itself ──

const EXCERPT = 16;

function howItEnded({ exitCode, log }: CommandReading, status: EvidenceRecordDTO['status']) {
  if (exitCode !== null) return `ended with exit code ${exitCode}.`;
  return status === 'not_run' && log === null
    ? 'was not run.'
    : 'did not run to its end, so there is no exit code.';
}

/** The command, how it ended and what it printed. The API keeps the end of it, without secrets. */
function Output({
  reading,
  status,
  startsOpen,
}: {
  reading: CommandReading;
  status: EvidenceRecordDTO['status'];
  startsOpen: boolean;
}) {
  const [isOpen, setOpen] = useState(startsOpen);
  const { command, log } = reading;
  return (
    <div className="space-y-2">
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2 text-[0.8125rem] leading-6 text-ink-muted">
        {command && (
          <p>
            <Code wrap>{command}</Code> {howItEnded(reading, status)}
          </p>
        )}
        {log && (
          <Button size="sm" variant="ghost" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
            {isOpen ? 'Hide the output' : 'Show the output'}
          </Button>
        )}
      </div>
      {log && isOpen && <Log lines={logLines(log)} />}
    </div>
  );
}

function Log({ lines }: { lines: string[] }): ReactNode {
  const [all, setAll] = useState(lines.length <= EXCERPT + 4);
  const shown = all ? { lines, from: 0 } : excerptOf(lines, EXCERPT);
  return (
    <div>
      <pre
        tabIndex={0}
        aria-label="End of the output"
        className="max-h-[28rem] overflow-auto rounded-md border border-line bg-surface-2 p-3 font-mono text-xs leading-5 text-ink-3 -outline-offset-2"
      >
        {shown.lines.map((line, i) => (
          <span key={i} className={cn('block min-h-5', isErrorLine(line) && 'text-danger-fg')}>
            {line}
          </span>
        ))}
      </pre>
      {!all && (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-ink-muted">
          Lines {shown.from + 1} to {shown.from + shown.lines.length}
          <Button size="sm" onClick={() => setAll(true)}>
            Show all {formatNumber(lines.length)}
          </Button>
        </p>
      )}
    </div>
  );
}
