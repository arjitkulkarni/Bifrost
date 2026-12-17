import type { ReactNode } from 'react';
import type { EvidenceRecordDTO, PlannedCheck } from '@bifrost/shared';
import { Code } from '@/components/ui';
import { leadSentence } from '@/components/domain/evidenceFacts';
import { readDetails } from '@/components/domain/evidence/readDetails';
import type { EvidenceReading } from '@/components/domain/evidence/readings';
import { useIsLive } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { Cited } from '../report/links';
import { About } from './About';
import { CodeSourceContext } from './CodePlace';
import { CommandView } from './CommandView';
import { ContractView } from './ContractView';
import { EnvironmentView } from './EnvironmentView';
import { GenericView } from './GenericView';
import { ImpactView } from './ImpactView';
import { MigrationView, SchemaView } from './MigrationView';
import { compilerErrors } from './output';
import { Disclosure } from './parts';
import { PreviewView } from './PreviewView';
import { Reproduce } from './Reproduce';
import { ScanView } from './ScanView';
import { WhatIf } from './WhatIf';

/** Everything behind one piece of evidence: what was found, where, and how to check it. */
export function EvidenceDetail({
  record,
  report,
}: {
  record: EvidenceRecordDTO;
  report: PullRequestReport;
}) {
  const live = useIsLive();
  // A result set by hand must not sit next to details that were reported for another one.
  const overridden = report.overriddenEvidenceIds.includes(record.evidenceId);
  const reading = overridden ? null : readDetails(record);
  const lead = overridden ? record.summary : leadOf(record, reading);
  return (
    <CodeSourceContext value={{ report, headSha: record.headSha, baseSha: record.source?.baseSha }}>
      <div className="grid gap-x-10 gap-y-7 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="min-w-0 space-y-6">
          {lead && (
            <p className="max-w-[72ch] text-ink-3 [overflow-wrap:anywhere]">
              <Cited evidence={report.evidence}>{lead}</Cited>
            </p>
          )}
          {reading
            ? viewOf(reading, record, report.plan?.checks)
            : !overridden && <GenericView details={record.details} />}
          <Reproduce record={record} report={report} />
          {/* Evidence of real checks cannot be typed in, so this only exists in the sample. */}
          {!live && report.pullRequest.githubState === 'open' && (
            <WhatIf record={record} report={report} />
          )}
          {!overridden && (
            <div className="space-y-2">
              {lead !== record.summary && (
                <Disclosure label="The whole finding in words">
                  <p className="max-w-[72ch] text-sm text-ink-3 [overflow-wrap:anywhere]">
                    <Cited evidence={report.evidence}>{record.summary}</Cited>
                  </p>
                </Disclosure>
              )}
              <Disclosure label="Raw data">
                <Code block copy="raw data" className="[&_pre]:max-h-96">
                  {JSON.stringify(record.details ?? {}, null, 2)}
                </Code>
              </Disclosure>
            </div>
          )}
        </div>
        <About record={record} report={report} />
      </div>
    </CodeSourceContext>
  );
}

/**
 * How much of the summary comes first. The API writes it as one paragraph for the comment on the
 * pull request. Where the view below shows the same findings one by one, reading both would be
 * reading twice, so the paragraph waits at the end.
 */
function leadOf({ summary }: EvidenceRecordDTO, reading: EvidenceReading | null): string | null {
  switch (reading?.kind) {
    case 'contract':
      if (reading.about === 'removed_endpoint' || reading.about === 'unserved_call') return summary;
      return reading.findings.length > 0 ? null : leadSentence(summary);
    case 'command':
      return compilerErrors(reading.log).length > 0 ? leadSentence(summary) : summary;
    case 'migration':
      return reading.findings.length > 0 ? null : summary;
    case 'schema':
      return reading.risks.length > 0 ? null : summary;
    case 'scan':
      // The first sentence lists the rules that the view lists too. What follows is the advice.
      return reading.about === 'rules' && reading.findings.length > 0
        ? summary.slice(leadSentence(summary).length).trim() || summary
        : summary;
    default:
      return summary;
  }
}

/**
 * Chosen by what the details contain, because the category does not tell: a runner reports
 * migrations and types, and the review of a schema is filed under migrations.
 */
function viewOf(
  reading: EvidenceReading,
  record: EvidenceRecordDTO,
  checks: readonly PlannedCheck[] = [],
): ReactNode {
  switch (reading.kind) {
    case 'contract':
      return <ContractView reading={reading} />;
    case 'command':
      return (
        <CommandView
          reading={reading}
          record={record}
          plan={checks.find((check) => check.checkId === record.key)}
        />
      );
    case 'migration':
      return <MigrationView reading={reading} />;
    case 'schema':
      return <SchemaView reading={reading} />;
    case 'environment':
      return <EnvironmentView reading={reading} />;
    case 'preview':
      return <PreviewView reading={reading} />;
    case 'scan':
      return <ScanView reading={reading} />;
    case 'impact':
      return <ImpactView reading={reading} />;
  }
}
