import { useState, type ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { EvidenceRecordDTO, ValidationRunDTO } from '@bifrost/shared';
import { CopyButton } from '@/components/ui';
import { useIsLive } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { formatDateTime, formatDuration, pluralize, shortSha } from '@/lib/format';
import { isMissing } from '../report/verdict';
import { JumpLink, toNode } from '../report/links';
import { CodePlace } from './CodePlace';
import { commitUrl } from './codeUrls';

const MAX_PARTS = 5;

/** Where a result comes from: the code, the commit, the machine, and what it speaks for. */
export function About({
  record,
  report,
}: {
  record: EvidenceRecordDTO;
  report: PullRequestReport;
}) {
  const live = useIsLive();
  const { source, durationMs } = record;
  const run = report.validationRuns.find((r) => r.id === record.validationRunId);
  const runUrl = record.runUrl ?? (record.executor === 'runner' ? run?.externalRunUrl : null);
  const reason = report.plan?.checks.find((check) => check.checkId === record.key)?.reason;
  const commit = commitUrl(report, record.headSha);

  return (
    <dl className="space-y-3 border-line text-[0.8125rem] leading-5 max-lg:border-t max-lg:pt-5 lg:border-l lg:pl-6">
      {source?.file && (
        <Fact label="Where">
          <CodePlace
            place={{
              repoKey: source.repoKey ?? null,
              file: source.file,
              line: source.line ?? null,
            }}
            side={isOnlyInBase(record) ? 'base' : 'head'}
          />
        </Fact>
      )}
      <Fact label="How">
        {howWords(record, live ? run?.runner : undefined)}
        {runUrl && (
          <a
            href={runUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-0.5 flex items-center gap-1 font-medium text-accent-fg underline-offset-4 hover:underline"
          >
            See the run on GitHub
            <ArrowUpRight aria-hidden className="size-3.5" />
          </a>
        )}
      </Fact>
      {reason && <Fact label="Why this check">{reason}</Fact>}
      <Fact label="Commit">
        <span className="inline-flex items-center gap-0.5">
          {commit ? (
            <a
              href={commit}
              target="_blank"
              rel="noreferrer"
              className="font-mono text-accent-fg underline-offset-4 hover:underline"
            >
              {shortSha(record.headSha)}
              <span className="sr-only"> on GitHub</span>
            </a>
          ) : (
            <span className="font-mono">{shortSha(record.headSha)}</span>
          )}
          <CopyButton
            value={record.headSha}
            what="commit SHA"
            variant="ghost"
            className="-my-1 size-7"
          />
        </span>
      </Fact>
      {typeof durationMs === 'number' && <Fact label="Took">{formatDuration(durationMs)}</Fact>}
      <Fact label="Recorded">{formatDateTime(record.createdAt)}</Fact>
      <SpeaksFor record={record} report={report} />
    </dl>
  );
}

const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="min-w-0">
    <dt className="text-ink-muted">{label}</dt>
    <dd className="mt-0.5 text-ink-2 [overflow-wrap:anywhere]">{children}</dd>
  </div>
);

const RUNNER: Record<ValidationRunDTO['runner'], string> = {
  github_actions: 'Run on GitHub Actions',
  local: 'Run on the same computer as the API',
  static_only: 'Meant for a runner',
};

function howWords(
  { executor, status }: EvidenceRecordDTO,
  runner: ValidationRunDTO['runner'] | undefined,
): string {
  switch (executor) {
    case 'static':
      return 'Read from the code. Nothing was run.';
    case 'runner':
      // "Run on" next to a check that never started would contradict its result.
      return status === 'not_run'
        ? 'Meant for a runner. It did not run.'
        : runner
          ? RUNNER[runner]
          : 'Run on a runner';
    case 'preview':
      return isMissing(status) ? 'Requests to a preview deployment' : 'Requests to the preview';
    case 'manual':
      return 'Set by hand';
  }
}

/** What was removed can only be looked at before the change. */
function isOnlyInBase({ details }: EvidenceRecordDTO): boolean {
  const { change, changeKind } = (details ?? {}) as Record<string, unknown>;
  return change === 'removed' || changeKind === 'removed';
}

function SpeaksFor({ record, report }: { record: EvidenceRecordDTO; report: PullRequestReport }) {
  const [all, setAll] = useState(false);
  const nodes = new Map(report.impactGraph?.nodes.map((n) => [n.id, n]));
  const related = record.relatedNodeIds.flatMap((id) => nodes.get(id) ?? []);
  if (related.length === 0) return null;
  const isCut = !all && related.length > MAX_PARTS + 1;
  return (
    <Fact label="Speaks for">
      <ul className="space-y-1">
        {(isCut ? related.slice(0, MAX_PARTS) : related).map((node) => (
          <li key={node.id}>
            <JumpLink to={toNode(node.id)} jump={node.id}>
              {node.label}
            </JumpLink>
          </li>
        ))}
      </ul>
      {isCut && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="mt-1 rounded-sm text-ink-muted underline-offset-4 hover:text-ink hover:underline"
        >
          and {pluralize(related.length - MAX_PARTS, 'more part')}
        </button>
      )}
    </Fact>
  );
}
